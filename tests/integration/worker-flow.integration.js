/**
 * @file worker-flow.integration.js
 * @description End-to-end integration tests for DispatchIQ authentication,
 * job submission, PostgreSQL persistence, scheduled execution, and distributed
 * worker processing.
 *
 * This suite verifies:
 *
 * 1. JWT-authenticated clients can create and execute jobs.
 * 2. Scheduled jobs are not claimed before their availability time.
 * 3. Scheduled jobs execute once they become eligible.
 * 4. Original scheduling intent remains immutable across execution.
 * 5. API-key-authenticated clients use the same worker execution pipeline.
 *
 * Integration records are uniquely identified and selectively removed during
 * cleanup. The suite does not reset or reseed the development database.
 */

import { randomUUID } from 'node:crypto';

import { prisma } from '@dispatchiq/database';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../apps/api/src/app.js';
import { generateAccessToken } from '../../apps/api/src/auth/auth.tokens.js';
import { createWorkerProcess } from '../../apps/worker/src/worker.js';

const TEST_AVAILABLE_AT = new Date('2000-01-01T00:00:00.000Z');

const silentLogger = Object.freeze({
  info() {},
  error() {},
});

/**
 * Creates a minimal process-event adapter for worker integration testing.
 *
 * @returns {{
 *   once: () => void,
 *   removeListener: () => void
 * }} Process-event adapter.
 */
function createProcessAdapter() {
  return {
    once() {},
    removeListener() {},
  };
}

describe('API to PostgreSQL to worker integration', () => {
  const testRunId = randomUUID();

  const testEmail = `worker-flow-${testRunId}@dispatchiq.test`;
  const otherUserEmail = `worker-flow-other-${testRunId}@dispatchiq.test`;

  const jwtIdempotencyKey = `worker-flow-jwt-${testRunId}`;

  const scheduledJobIdempotencyKey = `worker-flow-scheduled-${testRunId}`;

  const apiKeyIdempotencyKey = `worker-flow-api-key-${testRunId}`;

  const deadLetterIdempotencyKey = `worker-flow-dlq-${testRunId}`;

  const app = createApp();

  const jobIds = [];

  let userId;
  let otherUserId;
  let workerId;
  let accessToken;
  let otherUserAccessToken;
  let workerProcess;
  let rawApiKey;
  let persistedApiKeyId;

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: {
        email: testEmail,

        /*
         * Authentication is performed with a directly generated JWT in
         * this suite, so this non-login password hash is never verified.
         */
        passwordHash: `integration-only-${testRunId}`,

        role: 'USER',
      },
    });

    userId = user.id;

    accessToken = generateAccessToken({
      userId: user.id,
      role: user.role,
    });

    const otherUser = await prisma.user.create({
      data: {
        email: otherUserEmail,
        passwordHash: `integration-only-other-${testRunId}`,
        role: 'USER',
      },
    });

    otherUserId = otherUser.id;

    otherUserAccessToken = generateAccessToken({
      userId: otherUser.id,
      role: otherUser.role,
    });

    workerProcess = createWorkerProcess({
      config: {
        hostname: `integration-worker-${testRunId}`,

        pollIntervalMs: 60_000,
        heartbeatIntervalMs: 60_000,

        retryBaseDelayMs: 10,
        retryMaxDelayMs: 100,

        recoveryIntervalMs: 120_000,
        staleAfterMs: 180_000,
        recoveryBatchLimit: 100,
      },

      processRef: createProcessAdapter(),

      logger: silentLogger,

      databaseClient: {
        async $disconnect() {},
      },
    });

    const worker = await workerProcess.start();

    workerId = worker.id;

    expect(worker).toMatchObject({
      hostname: `integration-worker-${testRunId}`,
      status: 'ONLINE',
    });
  });

  afterAll(async () => {
    if (workerProcess?.isStarted()) {
      await workerProcess.shutdown('INTEGRATION_TEST');
    }

    if (jobIds.length > 0) {
      await prisma.jobLog.deleteMany({
        where: {
          jobId: {
            in: jobIds,
          },
        },
      });

      await prisma.jobAttempt.deleteMany({
        where: {
          jobId: {
            in: jobIds,
          },
        },
      });

      await prisma.job.deleteMany({
        where: {
          id: {
            in: jobIds,
          },
        },
      });
    }

    if (workerId) {
      await prisma.workerInstance.deleteMany({
        where: {
          id: workerId,
        },
      });
    }

    if (userId) {
      await prisma.refreshToken.deleteMany({
        where: {
          userId,
        },
      });

      await prisma.apiKey.deleteMany({
        where: {
          userId,
        },
      });

      await prisma.user.deleteMany({
        where: {
          id: userId,
        },
      });
    }

    if (otherUserId) {
      await prisma.user.deleteMany({
        where: {
          id: otherUserId,
        },
      });
    }

    await prisma.$disconnect();
  });

  it('creates, claims, executes, and completes an EMAIL job using JWT authentication', async () => {
    const createResponse = await request(app)
      .post('/api/v1/jobs')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        type: 'EMAIL',
        priority: 'HIGH',

        payload: {
          to: 'integration-recipient@example.com',
          subject: 'DispatchIQ JWT integration test',
          body: 'This job verifies the JWT worker execution flow.',
        },

        idempotencyKey: jwtIdempotencyKey,

        maxAttempts: 3,

        availableAt: TEST_AVAILABLE_AT.toISOString(),
      });

    expect(createResponse.status).toBe(201);

    expect(createResponse.body).toMatchObject({
      success: true,

      data: {
        userId,
        type: 'EMAIL',
        status: 'QUEUED',
        priority: 'HIGH',

        idempotencyKey: jwtIdempotencyKey,

        attemptCount: 0,
        maxAttempts: 3,
        scheduledAt: null,
      },
    });

    const jobId = createResponse.body.data.id;

    expect(jobId).toEqual(expect.any(String));

    jobIds.push(jobId);

    await workerProcess.getRuntime().pollNow();

    const persistedJob = await prisma.job.findUnique({
      where: {
        id: jobId,
      },

      include: {
        attempts: {
          orderBy: {
            attemptNumber: 'asc',
          },
        },

        logs: {
          orderBy: {
            createdAt: 'asc',
          },
        },
      },
    });

    expect(persistedJob).not.toBeNull();

    expect(persistedJob).toMatchObject({
      id: jobId,
      userId,
      status: 'COMPLETED',
      attemptCount: 1,
      scheduledAt: null,
      lockedAt: null,
      lockedByWorkerId: null,
      lastError: null,
    });

    expect(persistedJob.completedAt).toBeInstanceOf(Date);

    expect(persistedJob.attempts).toHaveLength(1);

    expect(persistedJob.attempts[0]).toMatchObject({
      jobId,
      attemptNumber: 1,
      status: 'COMPLETED',
      workerInstanceId: workerId,
      error: null,
    });

    expect(persistedJob.attempts[0].finishedAt).toBeInstanceOf(Date);

    expect(persistedJob.attempts[0].durationMs).toEqual(expect.any(Number));

    expect(persistedJob.logs.map((log) => log.event)).toEqual(
      expect.arrayContaining(['JOB_QUEUED', 'JOB_PROCESSING', 'JOB_COMPLETED']),
    );

    const detailResponse = await request(app)
      .get(`/api/v1/jobs/${jobId}`)
      .set('Authorization', `Bearer ${accessToken}`);

    expect(detailResponse.status).toBe(200);

    expect(detailResponse.body).toMatchObject({
      success: true,

      data: {
        id: jobId,
        userId,
        status: 'COMPLETED',
        attemptCount: 1,
        scheduledAt: null,
      },
    });

    expect(detailResponse.body.data.attempts).toHaveLength(1);
  });

  it('does not claim a scheduled job before eligibility and executes it once due', async () => {
    const scheduledAt = new Date(Date.now() + 60_000);

    const createResponse = await request(app)
      .post('/api/v1/jobs')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        type: 'EMAIL',
        priority: 'HIGH',

        payload: {
          to: 'scheduled-integration@example.com',
          subject: 'DispatchIQ scheduled integration test',
          body: 'This job verifies delayed execution.',
        },

        idempotencyKey: scheduledJobIdempotencyKey,

        maxAttempts: 3,

        availableAt: scheduledAt.toISOString(),
      });

    expect(createResponse.status).toBe(201);

    expect(createResponse.body).toMatchObject({
      success: true,

      data: {
        userId,
        type: 'EMAIL',
        status: 'SCHEDULED',
        priority: 'HIGH',

        idempotencyKey: scheduledJobIdempotencyKey,

        attemptCount: 0,
        maxAttempts: 3,
      },
    });

    const jobId = createResponse.body.data.id;

    expect(jobId).toEqual(expect.any(String));

    jobIds.push(jobId);

    const initiallyScheduledJob = await prisma.job.findUnique({
      where: {
        id: jobId,
      },

      include: {
        attempts: true,

        logs: {
          orderBy: {
            createdAt: 'asc',
          },
        },
      },
    });

    expect(initiallyScheduledJob).not.toBeNull();

    expect(initiallyScheduledJob.status).toBe('SCHEDULED');

    expect(initiallyScheduledJob.scheduledAt).toEqual(scheduledAt);

    expect(initiallyScheduledJob.availableAt).toEqual(scheduledAt);

    expect(initiallyScheduledJob.attemptCount).toBe(0);

    expect(initiallyScheduledJob.attempts).toHaveLength(0);

    expect(initiallyScheduledJob.logs.map((log) => log.event)).toContain('JOB_SCHEDULED');

    /*
     * Poll while the job remains in the future. The real PostgreSQL claim
     * predicate must leave the job untouched.
     */
    await workerProcess.getRuntime().pollNow();

    const beforeEligibility = await prisma.job.findUnique({
      where: {
        id: jobId,
      },

      include: {
        attempts: true,
      },
    });

    expect(beforeEligibility).toMatchObject({
      status: 'SCHEDULED',
      attemptCount: 0,
      lockedAt: null,
      lockedByWorkerId: null,
    });

    expect(beforeEligibility.scheduledAt).toEqual(scheduledAt);

    expect(beforeEligibility.attempts).toHaveLength(0);

    /*
     * Simulate passage of time deterministically. Only mutable eligibility
     * changes; original scheduling intent remains untouched.
     */
    await prisma.job.update({
      where: {
        id: jobId,
      },

      data: {
        availableAt: TEST_AVAILABLE_AT,
      },
    });

    await workerProcess.getRuntime().pollNow();

    const completedJob = await prisma.job.findUnique({
      where: {
        id: jobId,
      },

      include: {
        attempts: {
          orderBy: {
            attemptNumber: 'asc',
          },
        },

        logs: {
          orderBy: {
            createdAt: 'asc',
          },
        },
      },
    });

    expect(completedJob).not.toBeNull();

    expect(completedJob).toMatchObject({
      id: jobId,
      userId,
      status: 'COMPLETED',
      attemptCount: 1,
      lockedAt: null,
      lockedByWorkerId: null,
      lastError: null,
    });

    expect(completedJob.scheduledAt).toEqual(scheduledAt);

    expect(completedJob.attempts).toHaveLength(1);

    expect(completedJob.attempts[0]).toMatchObject({
      attemptNumber: 1,
      status: 'COMPLETED',
      workerInstanceId: workerId,
      availableAt: TEST_AVAILABLE_AT,
    });

    expect(completedJob.logs.map((log) => log.event)).toEqual(
      expect.arrayContaining(['JOB_SCHEDULED', 'JOB_PROCESSING', 'JOB_COMPLETED']),
    );
  });

  it('creates an API key and uses it to submit, execute, and complete an EMAIL job', async () => {
    const apiKeyResponse = await request(app)
      .post('/api/v1/api-keys')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        name: `Integration API Key ${testRunId}`,
      });

    expect(apiKeyResponse.status).toBe(201);

    expect(apiKeyResponse.body).toMatchObject({
      success: true,

      data: {
        apiKey: {
          userId,
          name: `Integration API Key ${testRunId}`,
          lastUsedAt: null,
          revokedAt: null,
        },

        key: expect.stringMatching(/^diq_live_[A-Za-z0-9_-]{43}$/),
      },
    });

    rawApiKey = apiKeyResponse.body.data.key;

    persistedApiKeyId = apiKeyResponse.body.data.apiKey.id;

    const createResponse = await request(app)
      .post('/api/v1/jobs')
      .set('X-API-Key', rawApiKey)
      .send({
        type: 'EMAIL',
        priority: 'HIGH',

        payload: {
          to: 'api-key-integration@example.com',
          subject: 'DispatchIQ API key integration test',
          body: 'This job verifies machine-to-machine job submission.',
        },

        idempotencyKey: apiKeyIdempotencyKey,

        maxAttempts: 3,

        availableAt: TEST_AVAILABLE_AT.toISOString(),
      });

    expect(createResponse.status).toBe(201);

    expect(createResponse.body).toMatchObject({
      success: true,

      data: {
        userId,
        type: 'EMAIL',
        status: 'QUEUED',
        priority: 'HIGH',

        idempotencyKey: apiKeyIdempotencyKey,

        attemptCount: 0,
        maxAttempts: 3,
        scheduledAt: null,
      },
    });

    const jobId = createResponse.body.data.id;

    jobIds.push(jobId);

    const persistedApiKey = await prisma.apiKey.findUnique({
      where: {
        id: persistedApiKeyId,
      },
    });

    expect(persistedApiKey).not.toBeNull();

    expect(persistedApiKey.lastUsedAt).toBeInstanceOf(Date);

    expect(persistedApiKey.revokedAt).toBeNull();

    await workerProcess.getRuntime().pollNow();

    const persistedJob = await prisma.job.findUnique({
      where: {
        id: jobId,
      },

      include: {
        attempts: {
          orderBy: {
            attemptNumber: 'asc',
          },
        },

        logs: {
          orderBy: {
            createdAt: 'asc',
          },
        },
      },
    });

    expect(persistedJob).not.toBeNull();

    expect(persistedJob).toMatchObject({
      id: jobId,
      userId,
      status: 'COMPLETED',
      attemptCount: 1,
      scheduledAt: null,
      lockedAt: null,
      lockedByWorkerId: null,
      lastError: null,
    });

    expect(persistedJob.completedAt).toBeInstanceOf(Date);

    expect(persistedJob.attempts).toHaveLength(1);

    expect(persistedJob.attempts[0]).toMatchObject({
      jobId,
      attemptNumber: 1,
      status: 'COMPLETED',
      workerInstanceId: workerId,
      availableAt: TEST_AVAILABLE_AT,
      error: null,
    });

    expect(persistedJob.attempts[0].finishedAt).toBeInstanceOf(Date);

    expect(persistedJob.attempts[0].durationMs).toEqual(expect.any(Number));

    expect(persistedJob.logs.map((log) => log.event)).toEqual(
      expect.arrayContaining(['JOB_QUEUED', 'JOB_PROCESSING', 'JOB_COMPLETED']),
    );

    const detailResponse = await request(app)
      .get(`/api/v1/jobs/${jobId}`)
      .set('Authorization', `Bearer ${accessToken}`);

    expect(detailResponse.status).toBe(200);

    expect(detailResponse.body).toMatchObject({
      success: true,

      data: {
        id: jobId,
        userId,
        status: 'COMPLETED',
        attemptCount: 1,
        scheduledAt: null,
      },
    });

    expect(detailResponse.body.data.attempts).toHaveLength(1);
  });

  it('moves exhausted jobs to dead-letter, redacts leaked secrets, enforces ownership, and atomically retries them without duplicate transitions', async () => {
    const createResponse = await request(app)
      .post('/api/v1/jobs')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        type: 'EMAIL',
        priority: 'MEDIUM',

        payload: {
          to: 'dlq-integration@example.com',
          subject: 'Dead-letter integration test',
        },

        idempotencyKey: deadLetterIdempotencyKey,
        maxAttempts: 1,
        availableAt: TEST_AVAILABLE_AT.toISOString(),
      });

    expect(createResponse.status).toBe(201);

    const jobId = createResponse.body.data.id;
    jobIds.push(jobId);

    const failingWorker = createWorkerProcess({
      config: {
        hostname: `failing-integration-worker-${testRunId}`,
        pollIntervalMs: 60_000,
        heartbeatIntervalMs: 60_000,
        retryBaseDelayMs: 10,
        retryMaxDelayMs: 100,
        executionTimeoutMs: 5_000,
        recoveryIntervalMs: 120_000,
        staleAfterMs: 180_000,
        recoveryBatchLimit: 100,
      },
      handlers: {
        EMAIL: async () => {
          throw new Error(
            'Provider failed with Authorization: Bearer topsecret_dlq_token and db=postgresql://user:secretpw@db:5432/app',
          );
        },
      },
      processRef: createProcessAdapter(),
      logger: silentLogger,
      databaseClient: {
        async $disconnect() {},
      },
    });

    const failingWorkerInstance = await failingWorker.start();

    try {
      await failingWorker.getRuntime().pollNow();
    } finally {
      await failingWorker.shutdown('INTEGRATION_TEST');
    }

    const deadLetteredJob = await prisma.job.findUnique({
      where: {
        id: jobId,
      },
      include: {
        attempts: true,
      },
    });

    expect(deadLetteredJob).toMatchObject({
      id: jobId,
      status: 'DEAD_LETTER',
      attemptCount: 1,
      maxAttempts: 1,
    });
    expect(deadLetteredJob.lastError).toBeTruthy();
    expect(deadLetteredJob.lastError).not.toContain('topsecret_dlq_token');
    expect(deadLetteredJob.lastError).not.toContain('secretpw');
    expect(deadLetteredJob.attempts[0].error).not.toContain('topsecret_dlq_token');

    /*
     * A different account must neither list nor retry another user's dead-letter job.
     */
    const otherListResponse = await request(app)
      .get('/api/v1/jobs/dead-letter')
      .set('Authorization', `Bearer ${otherUserAccessToken}`);

    expect(otherListResponse.status).toBe(200);
    expect(otherListResponse.body.data.items).toEqual([]);

    const otherRetryResponse = await request(app)
      .post(`/api/v1/jobs/${jobId}/retry`)
      .set('Authorization', `Bearer ${otherUserAccessToken}`);

    expect(otherRetryResponse.status).toBe(404);
    expect(otherRetryResponse.body).toMatchObject({
      success: false,
      error: {
        code: 'JOB_NOT_FOUND',
      },
    });

    /*
     * The owning user can inspect the dead-letter queue.
     */
    const ownerListResponse = await request(app)
      .get('/api/v1/jobs/dead-letter')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(ownerListResponse.status).toBe(200);
    expect(ownerListResponse.body.data.items.map((item) => item.id)).toContain(jobId);

    /*
     * Concurrent retry requests must allow exactly one transition while rejecting duplicates.
     */
    const [retryA, retryB] = await Promise.all([
      request(app)
        .post(`/api/v1/jobs/${jobId}/retry`)
        .set('Authorization', `Bearer ${accessToken}`),
      request(app)
        .post(`/api/v1/jobs/${jobId}/retry`)
        .set('Authorization', `Bearer ${accessToken}`),
    ]);

    const statuses = [retryA.status, retryB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const winningResponse = retryA.status === 200 ? retryA : retryB;
    const conflictingResponse = retryA.status === 409 ? retryA : retryB;

    expect(winningResponse.body).toMatchObject({
      success: true,
      data: {
        id: jobId,
        userId,
        status: 'QUEUED',
        attemptCount: 1,
        maxAttempts: 2,
        lastError: null,
      },
    });

    expect(conflictingResponse.body).toMatchObject({
      success: false,
      error: {
        code: 'JOB_STATE_CONFLICT',
      },
    });

    /*
     * Retrying a job that is no longer in DEAD_LETTER must be rejected cleanly.
     */
    const repeatRetryResponse = await request(app)
      .post(`/api/v1/jobs/${jobId}/retry`)
      .set('Authorization', `Bearer ${accessToken}`);

    expect(repeatRetryResponse.status).toBe(409);
    expect(repeatRetryResponse.body).toMatchObject({
      success: false,
      error: {
        code: 'JOB_NOT_RETRYABLE',
      },
    });

    const persistedAfterRetry = await prisma.job.findUnique({
      where: {
        id: jobId,
      },
      include: {
        attempts: {
          orderBy: {
            attemptNumber: 'asc',
          },
        },
        logs: {
          orderBy: {
            createdAt: 'asc',
          },
        },
      },
    });

    expect(persistedAfterRetry).toMatchObject({
      id: jobId,
      status: 'QUEUED',
      attemptCount: 1,
      maxAttempts: 2,
      lastError: null,
      lockedAt: null,
      lockedByWorkerId: null,
    });

    expect(persistedAfterRetry.attempts).toHaveLength(1);
    expect(persistedAfterRetry.attempts[0].status).toBe('FAILED');

    const queuedLogs = persistedAfterRetry.logs.filter((log) => log.event === 'JOB_QUEUED');
    expect(queuedLogs).toHaveLength(2);
    expect(persistedAfterRetry.logs.map((log) => log.event)).toEqual(
      expect.arrayContaining(['JOB_QUEUED', 'JOB_PROCESSING', 'JOB_DEAD_LETTERED']),
    );

    /*
     * Healthy worker can claim and complete the retried job while preserving attempt #1 history.
     * Prioritize deterministic test eligibility ahead of any seeded dev records.
     */
    await prisma.job.update({
      where: {
        id: jobId,
      },
      data: {
        priority: 'HIGH',
        availableAt: TEST_AVAILABLE_AT,
      },
    });

    await workerProcess.getRuntime().pollNow();

    const completedAfterRetry = await prisma.job.findUnique({
      where: {
        id: jobId,
      },
      include: {
        attempts: {
          orderBy: {
            attemptNumber: 'asc',
          },
        },
      },
    });

    expect(completedAfterRetry).toMatchObject({
      id: jobId,
      status: 'COMPLETED',
      attemptCount: 2,
      maxAttempts: 2,
      lastError: null,
    });
    expect(completedAfterRetry.attempts.map((a) => a.status)).toEqual(['FAILED', 'COMPLETED']);

    await prisma.jobAttempt.deleteMany({
      where: {
        workerInstanceId: failingWorkerInstance.id,
      },
    });
    await prisma.workerInstance.deleteMany({
      where: {
        id: failingWorkerInstance.id,
      },
    });
  });

  it('handles concurrent idempotent job submissions safely across PostgreSQL and preserves per-user isolation', async () => {
    const sharedKey = `concurrent-idemp-${testRunId}`;

    const payload = {
      type: 'WEBHOOK',
      priority: 'HIGH',
      payload: {
        url: 'https://example.com/webhooks/concurrent',
        method: 'POST',
      },
      idempotencyKey: sharedKey,
      availableAt: new Date(Date.now() + 300_000).toISOString(),
    };

    const [respA, respB, respC] = await Promise.all([
      request(app).post('/api/v1/jobs').set('Authorization', `Bearer ${accessToken}`).send(payload),
      request(app).post('/api/v1/jobs').set('Authorization', `Bearer ${accessToken}`).send(payload),
      request(app).post('/api/v1/jobs').set('Authorization', `Bearer ${accessToken}`).send(payload),
    ]);

    expect(respA.status).toBe(201);
    expect(respB.status).toBe(201);
    expect(respC.status).toBe(201);

    const returnedIds = new Set([respA.body.data.id, respB.body.data.id, respC.body.data.id]);
    expect(returnedIds.size).toBe(1);

    const ownerJobId = respA.body.data.id;
    jobIds.push(ownerJobId);

    const ownerCount = await prisma.job.count({
      where: {
        userId,
        idempotencyKey: sharedKey,
      },
    });
    expect(ownerCount).toBe(1);

    /*
     * Another user reusing the same idempotencyKey must receive their own distinct job.
     */
    const otherUserResp = await request(app)
      .post('/api/v1/jobs')
      .set('Authorization', `Bearer ${otherUserAccessToken}`)
      .send(payload);

    expect(otherUserResp.status).toBe(201);
    expect(otherUserResp.body.data.id).not.toBe(ownerJobId);
    jobIds.push(otherUserResp.body.data.id);
  });

  it('atomically cancels a job with a single JOB_CANCELLED audit log under concurrent cancellation requests', async () => {
    const createResponse = await request(app)
      .post('/api/v1/jobs')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        type: 'REPORT_GENERATION',
        payload: {
          report: 'audit-cancel-report',
          format: 'PDF',
        },
        availableAt: new Date(Date.now() + 300_000).toISOString(),
      });

    expect(createResponse.status).toBe(201);
    const jobId = createResponse.body.data.id;
    jobIds.push(jobId);

    const [cancelA, cancelB] = await Promise.all([
      request(app)
        .post(`/api/v1/jobs/${jobId}/cancel`)
        .set('Authorization', `Bearer ${accessToken}`),
      request(app)
        .post(`/api/v1/jobs/${jobId}/cancel`)
        .set('Authorization', `Bearer ${accessToken}`),
    ]);

    expect([cancelA.status, cancelB.status].sort((a, b) => a - b)).toEqual([200, 409]);

    const persisted = await prisma.job.findUnique({
      where: { id: jobId },
      include: {
        logs: {
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    expect(persisted.status).toBe('CANCELLED');
    expect(persisted.cancelledAt).toBeInstanceOf(Date);
    expect(persisted.logs.filter((log) => log.event === 'JOB_CANCELLED')).toHaveLength(1);
  });

  it('rejects malformed job payloads at ingestion before persisting to PostgreSQL', async () => {
    const invalidKey = `invalid-payload-${testRunId}`;

    const badEmail = await request(app)
      .post('/api/v1/jobs')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        type: 'EMAIL',
        idempotencyKey: invalidKey,
        payload: {
          to: 'not-an-email',
        },
      });

    expect(badEmail.status).toBe(422);
    expect(badEmail.body.error.code).toBe('VALIDATION_ERROR');

    const persistedCount = await prisma.job.count({
      where: {
        userId,
        idempotencyKey: invalidKey,
      },
    });
    expect(persistedCount).toBe(0);
  });
});
