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

  const jwtIdempotencyKey = `worker-flow-jwt-${testRunId}`;

  const scheduledJobIdempotencyKey = `worker-flow-scheduled-${testRunId}`;

  const apiKeyIdempotencyKey = `worker-flow-api-key-${testRunId}`;

  const app = createApp();

  const jobIds = [];

  let userId;
  let workerId;
  let accessToken;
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
});
