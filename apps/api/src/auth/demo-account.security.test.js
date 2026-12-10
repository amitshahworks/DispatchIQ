/**
 * @file demo-account.security.test.js
 * @description End-to-end API security tests for the restricted public
 * DispatchIQ demo account (`demo@dispatchiq.dev`), verifying read-only guards,
 * admin-route isolation, cross-user job isolation, concurrent session rotation
 * & logout, normal-user preservation, and idempotent provisioning safety.
 */

import bcrypt from 'bcryptjs';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const demoId = '11111111-1111-4111-8111-111111111111';
const normalId = '22222222-2222-4222-8222-222222222222';
const adminId = '33333333-3333-4333-8333-333333333333';
const demoJobId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const demoDlqJobId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const otherJobId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const sampleApiKeyId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const state = {
  users: new Map(),
  refreshTokens: [],
  jobs: [],
  apiKeys: [],
};

const prismaMock = {
  user: {
    findUnique: vi.fn(async ({ where, select }) => {
      let found = null;
      if (where.email) {
        for (const u of state.users.values()) {
          if (u.email === where.email) found = u;
        }
      } else if (where.id) {
        found = state.users.get(where.id) ?? null;
      }
      if (!found) return null;
      if (!select) return { ...found };
      const out = {};
      for (const key of Object.keys(select)) {
        if (select[key]) out[key] = found[key];
      }
      return out;
    }),
    create: vi.fn(async ({ data }) => {
      const created = {
        id: 'created-user-id',
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      };
      state.users.set(created.id, created);
      return created;
    }),
    update: vi.fn(async ({ where, data }) => {
      const existing = state.users.get(where.id);
      const updated = { ...existing, ...data, updatedAt: new Date() };
      state.users.set(where.id, updated);
      return updated;
    }),
  },
  refreshToken: {
    create: vi.fn(async ({ data }) => {
      const row = {
        id: `rt-${state.refreshTokens.length + 1}`,
        revokedAt: null,
        createdAt: new Date(),
        ...data,
      };
      state.refreshTokens.push(row);
      return row;
    }),
    findUnique: vi.fn(async ({ where, include }) => {
      const row = state.refreshTokens.find((t) => t.tokenHash === where.tokenHash);
      if (!row) return null;
      if (include?.user) {
        return { ...row, user: state.users.get(row.userId) ?? null };
      }
      return { ...row };
    }),
    updateMany: vi.fn(async ({ where, data }) => {
      let count = 0;
      for (const row of state.refreshTokens) {
        const matchesId = !where.id || row.id === where.id;
        const matchesUser = !where.userId || row.userId === where.userId;
        const matchesHash = !where.tokenHash || row.tokenHash === where.tokenHash;
        const matchesRevoked = where.revokedAt === undefined || row.revokedAt === where.revokedAt;
        const matchesExpires =
          !where.expiresAt?.gt || row.expiresAt.getTime() > where.expiresAt.gt.getTime();
        if (matchesId && matchesUser && matchesHash && matchesRevoked && matchesExpires) {
          Object.assign(row, data);
          count += 1;
        }
      }
      return { count };
    }),
    deleteMany: vi.fn(async ({ where = {} } = {}) => {
      const cutoff = where.expiresAt?.lte;
      const before = state.refreshTokens.length;
      if (cutoff) {
        state.refreshTokens = state.refreshTokens.filter(
          (row) => row.expiresAt.getTime() > cutoff.getTime(),
        );
      }
      return { count: before - state.refreshTokens.length };
    }),
  },
  job: {
    count: vi.fn(async ({ where = {} } = {}) => {
      return state.jobs.filter((j) => {
        if (where.userId && j.userId !== where.userId) return false;
        if (where.status && j.status !== where.status) return false;
        if (where.idempotencyKey?.startsWith) {
          if (!j.idempotencyKey || !j.idempotencyKey.startsWith(where.idempotencyKey.startsWith)) {
            return false;
          }
        }
        if (where.OR) {
          const matchesOr = where.OR.some((clause) => {
            if (clause.idempotencyKey === null) return !j.idempotencyKey;
            if (clause.NOT?.idempotencyKey?.startsWith) {
              return (
                !j.idempotencyKey ||
                !j.idempotencyKey.startsWith(clause.NOT.idempotencyKey.startsWith)
              );
            }
            return false;
          });
          if (!matchesOr) return false;
        }
        return true;
      }).length;
    }),
    findMany: vi.fn(async ({ where = {} } = {}) => {
      return state.jobs.filter((j) => {
        if (where.userId && j.userId !== where.userId) return false;
        if (where.status && j.status !== where.status) return false;
        return true;
      });
    }),
    findFirst: vi.fn(async ({ where = {} } = {}) => {
      return (
        state.jobs.find(
          (j) => (!where.id || j.id === where.id) && (!where.userId || j.userId === where.userId),
        ) ?? null
      );
    }),
    create: vi.fn(async ({ data }) => {
      const created = {
        id: `job-${state.jobs.length + 1}`,
        attemptCount: 0,
        maxAttempts: 3,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      };
      state.jobs.push(created);
      return created;
    }),
  },
  jobAttempt: {
    createMany: vi.fn(async () => ({ count: 1 })),
  },
  jobLog: {
    createMany: vi.fn(async () => ({ count: 1 })),
  },
  apiKey: {
    findMany: vi.fn(async ({ where = {} } = {}) =>
      state.apiKeys.filter((k) => !where.userId || k.userId === where.userId),
    ),
    count: vi.fn(
      async ({ where = {} } = {}) =>
        state.apiKeys.filter((k) => !where.userId || k.userId === where.userId).length,
    ),
    findUnique: vi.fn(async ({ where }) => {
      const key = state.apiKeys.find((k) => k.keyHash === where.keyHash);
      if (!key) return null;
      return { ...key, user: state.users.get(key.userId) ?? null };
    }),
    create: vi.fn(async ({ data }) => {
      const row = {
        id: sampleApiKeyId,
        lastUsedAt: null,
        revokedAt: null,
        createdAt: new Date(),
        ...data,
      };
      state.apiKeys.push(row);
      return row;
    }),
    findFirst: vi.fn(async ({ where }) => {
      return (
        state.apiKeys.find(
          (k) => (!where.id || k.id === where.id) && (!where.userId || k.userId === where.userId),
        ) ?? null
      );
    }),
    updateMany: vi.fn(async ({ where, data }) => {
      let count = 0;
      for (const k of state.apiKeys) {
        if (
          (!where.id || k.id === where.id) &&
          (!where.userId || k.userId === where.userId) &&
          (where.revokedAt === undefined || k.revokedAt === where.revokedAt)
        ) {
          Object.assign(k, data);
          count += 1;
        }
      }
      return { count };
    }),
  },
  $transaction: vi.fn(async (fn) => fn(prismaMock)),
  $disconnect: vi.fn(),
};

vi.mock('@dispatchiq/database', () => ({
  checkDatabaseHealth: vi.fn(async () => true),
  prisma: prismaMock,
}));

const { createApp } = await import('../app.js');
const { hashApiKey } = await import('../api-keys/api-key.crypto.js');
const { generateAccessToken } = await import('./auth.tokens.js');
const { provisionDemoUser } =
  await import('../../../../packages/database/prisma/setup-demo-user.js');

const demoPassword = 'PublicDemo!Dispatch2026';
const normalPassword = 'NormalUser!Dispatch2026';

describe('DispatchIQ public demo account security & isolation', () => {
  beforeEach(async () => {
    state.users.clear();
    state.refreshTokens = [];
    state.jobs = [];
    state.apiKeys = [];
    vi.clearAllMocks();

    const demoHash = await bcrypt.hash(demoPassword, 4);
    const normalHash = await bcrypt.hash(normalPassword, 4);

    state.users.set(demoId, {
      id: demoId,
      email: 'demo@dispatchiq.dev',
      passwordHash: demoHash,
      role: 'USER',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    state.users.set(normalId, {
      id: normalId,
      email: 'developer@dispatchiq.dev',
      passwordHash: normalHash,
      role: 'USER',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    state.users.set(adminId, {
      id: adminId,
      email: 'admin@dispatchiq.dev',
      passwordHash: normalHash,
      role: 'ADMIN',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    state.jobs.push(
      {
        id: demoJobId,
        userId: demoId,
        type: 'EMAIL',
        status: 'COMPLETED',
        priority: 'HIGH',
        payload: { recipient: 'onboarding@demo.dispatchiq.invalid' },
        attemptCount: 1,
        maxAttempts: 3,
        availableAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
        attempts: [],
        logs: [],
      },
      {
        id: demoDlqJobId,
        userId: demoId,
        type: 'WEBHOOK',
        status: 'DEAD_LETTER',
        priority: 'HIGH',
        payload: { url: 'https://hooks.example.invalid/orders' },
        attemptCount: 3,
        maxAttempts: 3,
        availableAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
        attempts: [],
        logs: [],
      },
      {
        id: otherJobId,
        userId: normalId,
        type: 'REPORT_GENERATION',
        status: 'QUEUED',
        priority: 'LOW',
        payload: { reportType: 'private-user-report' },
        attemptCount: 0,
        maxAttempts: 3,
        availableAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
        attempts: [],
        logs: [],
      },
    );
  });

  it('blocks all state-changing job and API-key endpoints as well as ADMIN endpoints for demo@dispatchiq.dev while allowing read exploration', async () => {
    const app = createApp();
    const demoToken = generateAccessToken({ userId: demoId, role: 'USER' });

    // Read-only endpoints allowed
    const meRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${demoToken}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.user.email).toBe('demo@dispatchiq.dev');

    const listJobsRes = await request(app)
      .get('/api/v1/jobs')
      .set('Authorization', `Bearer ${demoToken}`);
    expect(listJobsRes.status).toBe(200);
    expect(listJobsRes.body.data.items.every((j) => j.userId === demoId)).toBe(true);

    const jobDetailRes = await request(app)
      .get(`/api/v1/jobs/${demoJobId}`)
      .set('Authorization', `Bearer ${demoToken}`);
    expect(jobDetailRes.status).toBe(200);

    const dlqRes = await request(app)
      .get('/api/v1/jobs/dead-letter')
      .set('Authorization', `Bearer ${demoToken}`);
    expect(dlqRes.status).toBe(200);

    const listKeysRes = await request(app)
      .get('/api/v1/api-keys')
      .set('Authorization', `Bearer ${demoToken}`);
    expect(listKeysRes.status).toBe(200);

    // Cross-user isolation: demo cannot view normal user's job
    const crossUserJobRes = await request(app)
      .get(`/api/v1/jobs/${otherJobId}`)
      .set('Authorization', `Bearer ${demoToken}`);
    expect(crossUserJobRes.status).toBe(404);

    // State-changing endpoints blocked (403 DEMO_ACCOUNT_READ_ONLY)
    const createJobRes = await request(app)
      .post('/api/v1/jobs')
      .set('Authorization', `Bearer ${demoToken}`)
      .send({
        type: 'EMAIL',
        priority: 'LOW',
        payload: { to: 'x@example.invalid', subject: 'Demo test' },
      });
    expect(createJobRes.status).toBe(403);
    expect(createJobRes.body.error.code).toBe('DEMO_ACCOUNT_READ_ONLY');

    // Even programmatic X-API-Key submission for demo user is blocked
    const rawKey = 'diq_live_demo_key_should_be_blocked_0123456789abcdef';
    state.apiKeys.push({
      id: sampleApiKeyId,
      userId: demoId,
      keyHash: hashApiKey(rawKey),
      name: 'blocked-demo-key',
      lastUsedAt: null,
      revokedAt: null,
      createdAt: new Date(),
    });
    const apiKeyCreateJobRes = await request(app)
      .post('/api/v1/jobs')
      .set('X-API-Key', rawKey)
      .send({
        type: 'EMAIL',
        priority: 'LOW',
        payload: { to: 'x@example.invalid', subject: 'Demo API key test' },
      });
    expect(apiKeyCreateJobRes.status).toBe(403);
    expect(apiKeyCreateJobRes.body.error.code).toBe('DEMO_ACCOUNT_READ_ONLY');

    const retryRes = await request(app)
      .post(`/api/v1/jobs/${demoDlqJobId}/retry`)
      .set('Authorization', `Bearer ${demoToken}`);
    expect(retryRes.status).toBe(403);
    expect(retryRes.body.error.code).toBe('DEMO_ACCOUNT_READ_ONLY');

    const cancelRes = await request(app)
      .post(`/api/v1/jobs/${demoJobId}/cancel`)
      .set('Authorization', `Bearer ${demoToken}`);
    expect(cancelRes.status).toBe(403);
    expect(cancelRes.body.error.code).toBe('DEMO_ACCOUNT_READ_ONLY');

    const createKeyRes = await request(app)
      .post('/api/v1/api-keys')
      .set('Authorization', `Bearer ${demoToken}`)
      .send({ name: 'Should Not Be Created' });
    expect(createKeyRes.status).toBe(403);
    expect(createKeyRes.body.error.code).toBe('DEMO_ACCOUNT_READ_ONLY');

    const revokeKeyRes = await request(app)
      .post(`/api/v1/api-keys/${sampleApiKeyId}/revoke`)
      .set('Authorization', `Bearer ${demoToken}`);
    expect(revokeKeyRes.status).toBe(403);
    expect(revokeKeyRes.body.error.code).toBe('DEMO_ACCOUNT_READ_ONLY');

    // ADMIN endpoints blocked (403 FORBIDDEN)
    for (const adminPath of [
      '/api/v1/metrics',
      '/api/v1/metrics/prometheus',
      '/api/v1/workers',
      '/api/v1/workers/health',
      '/api/v1/dashboard/overview',
      '/api/v1/dashboard/system-health',
    ]) {
      const adminRes = await request(app)
        .get(adminPath)
        .set('Authorization', `Bearer ${demoToken}`);
      expect(adminRes.status).toBe(403);
    }

    // Zero new jobs created by demo requests
    expect(state.jobs.filter((j) => j.userId === demoId)).toHaveLength(2);
  });

  it('preserves full write permissions for normal USER accounts', async () => {
    const app = createApp();
    const normalToken = generateAccessToken({ userId: normalId, role: 'USER' });

    const createJobRes = await request(app)
      .post('/api/v1/jobs')
      .set('Authorization', `Bearer ${normalToken}`)
      .send({
        type: 'EMAIL',
        priority: 'MEDIUM',
        payload: { to: 'user@example.com', subject: 'Welcome' },
      });
    expect(createJobRes.status).toBe(201);

    const createKeyRes = await request(app)
      .post('/api/v1/api-keys')
      .set('Authorization', `Bearer ${normalToken}`)
      .send({ name: 'Normal CI Key' });
    expect(createKeyRes.status).toBe(201);

    const revokeKeyRes = await request(app)
      .post(`/api/v1/api-keys/${createKeyRes.body.data.apiKey.id}/revoke`)
      .set('Authorization', `Bearer ${normalToken}`);
    expect(revokeKeyRes.status).toBe(200);
  });

  it('supports concurrent demo logins, independent refresh rotation, per-session logout, and cleans expired refresh tokens', async () => {
    const app = createApp();

    // Seed an expired refresh token to confirm cleanup on demo login
    state.refreshTokens.push({
      id: 'rt-expired-1',
      userId: demoId,
      tokenHash: 'expired-hash-value',
      expiresAt: new Date(Date.now() - 60_000),
      revokedAt: null,
      createdAt: new Date(Date.now() - 120_000),
    });

    const loginA = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'demo@dispatchiq.dev', password: demoPassword });
    expect(loginA.status).toBe(200);
    expect(state.refreshTokens.some((t) => t.id === 'rt-expired-1')).toBe(false);

    const loginB = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'demo@dispatchiq.dev', password: demoPassword });
    expect(loginB.status).toBe(200);

    const refreshA1 = loginA.body.data.refreshToken;
    const refreshB1 = loginB.body.data.refreshToken;
    expect(refreshA1).not.toBe(refreshB1);

    // Session A refreshes; old token fails while Session B stays valid
    const rotatedA = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: refreshA1 });
    expect(rotatedA.status).toBe(200);
    const refreshA2 = rotatedA.body.data.refreshToken;

    const replayA1 = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: refreshA1 });
    expect(replayA1.status).toBe(401);

    const refreshB = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: refreshB1 });
    expect(refreshB.status).toBe(200);
    const refreshB2 = refreshB.body.data.refreshToken;

    // Session A logs out; A is revoked while Session B continues working
    const logoutA = await request(app)
      .post('/api/v1/auth/logout')
      .send({ refreshToken: refreshA2 });
    expect(logoutA.status).toBe(200);

    const refreshAAfterLogout = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: refreshA2 });
    expect(refreshAAfterLogout.status).toBe(401);

    const refreshBAfterLogout = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: refreshB2 });
    expect(refreshBAfterLogout.status).toBe(200);
  });

  it('refuses to repurpose existing ADMIN or non-demo USER accounts during provisioning and populates synthetic jobs idempotently', async () => {
    await expect(
      provisionDemoUser(prismaMock, {
        demoEmail: 'admin@dispatchiq.dev',
        demoPassword: 'PublicDemo!Dispatch2026',
      }),
    ).rejects.toThrow(/non-USER account/i);

    await expect(
      provisionDemoUser(prismaMock, {
        demoEmail: 'developer@dispatchiq.dev',
        demoPassword: 'PublicDemo!Dispatch2026',
      }),
    ).rejects.toThrow(/non-demo account/i);

    // Remove existing demo user & jobs to verify fresh idempotent creation
    state.users.delete(demoId);
    state.jobs = [];

    const provisioned = await provisionDemoUser(prismaMock, {
      demoEmail: 'demo@dispatchiq.dev',
      demoPassword: 'PublicDemo!Dispatch2026',
    });
    expect(provisioned.email).toBe('demo@dispatchiq.dev');
    expect(provisioned.role).toBe('USER');
    expect(state.jobs.length).toBeGreaterThanOrEqual(6);
    expect(state.jobs.every((j) => String(j.idempotencyKey || '').startsWith('demo-'))).toBe(true);
    expect(state.jobs.some((j) => j.status === 'COMPLETED')).toBe(true);
    expect(state.jobs.some((j) => j.status === 'FAILED')).toBe(true);
    expect(state.jobs.some((j) => j.status === 'DEAD_LETTER')).toBe(true);

    // Re-running is idempotent and does not duplicate jobs
    const countAfterFirstRun = state.jobs.length;
    await provisionDemoUser(prismaMock, {
      demoEmail: 'demo@dispatchiq.dev',
      demoPassword: 'PublicDemo!Dispatch2026',
    });
    expect(state.jobs.length).toBe(countAfterFirstRun);
  });
});
