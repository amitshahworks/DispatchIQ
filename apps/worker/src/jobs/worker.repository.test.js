/**
 * @file worker.repository.test.js
 * @description Unit tests for transaction-safe DispatchIQ worker database
 * operations.
 *
 * These tests verify concurrency-safe job claiming, time-aware scheduling,
 * attempt-budget enforcement, immutable scheduling intent, completion,
 * retries, and dead-letter transitions without requiring PostgreSQL.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const transactionMock = vi.fn();

const queryRawMock = vi.fn();
const jobUpdateMock = vi.fn();
const jobUpdateManyMock = vi.fn();
const jobFindUniqueMock = vi.fn();
const attemptCreateMock = vi.fn();
const attemptUpdateManyMock = vi.fn();
const logCreateMock = vi.fn();

const transactionClient = {
  $queryRaw: queryRawMock,

  job: {
    update: jobUpdateMock,
    updateMany: jobUpdateManyMock,
    findUnique: jobFindUniqueMock,
  },

  jobAttempt: {
    create: attemptCreateMock,
    updateMany: attemptUpdateManyMock,
  },

  jobLog: {
    create: logCreateMock,
  },
};

vi.mock('@dispatchiq/database', () => ({
  prisma: {
    $transaction: transactionMock,
  },
}));

const { claimNextJob, completeClaimedJob, moveJobToDeadLetter, releaseJobForRetry } =
  await import('./worker.repository.js');

describe('worker repository', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    transactionMock.mockImplementation((callback) => callback(transactionClient));
  });

  describe('claimNextJob', () => {
    it('returns null when no job is currently available', async () => {
      queryRawMock.mockResolvedValue([]);

      const result = await claimNextJob({
        workerId: 'worker-123',
        claimedAt: new Date('2026-08-06T10:00:00.000Z'),
      });

      expect(result).toBeNull();
      expect(jobUpdateMock).not.toHaveBeenCalled();
      expect(attemptCreateMock).not.toHaveBeenCalled();
      expect(logCreateMock).not.toHaveBeenCalled();
    });

    it('excludes jobs that have exhausted their configured execution attempts', async () => {
      queryRawMock.mockResolvedValue([]);

      await claimNextJob({
        workerId: 'worker-123',
        claimedAt: new Date('2026-08-06T10:00:00.000Z'),
      });

      expect(queryRawMock).toHaveBeenCalledOnce();

      const [queryFragments] = queryRawMock.mock.calls[0];

      const queryText = queryFragments.join(' ');

      expect(queryText).toContain('"attempt_count" < "max_attempts"');

      expect(jobUpdateMock).not.toHaveBeenCalled();
      expect(attemptCreateMock).not.toHaveBeenCalled();
      expect(logCreateMock).not.toHaveBeenCalled();
    });

    it('uses time-aware eligibility when selecting scheduled jobs', async () => {
      const claimedAt = new Date('2026-08-06T10:00:00.000Z');

      queryRawMock.mockResolvedValue([]);

      await claimNextJob({
        workerId: 'worker-123',
        claimedAt,
      });

      expect(queryRawMock).toHaveBeenCalledOnce();

      const [queryFragments, queryClaimedAt] = queryRawMock.mock.calls[0];

      const queryText = queryFragments.join(' ');

      expect(queryText).toContain(`"status" IN ('SCHEDULED', 'QUEUED', 'RETRYING')`);

      expect(queryText).toContain('"available_at" <=');

      expect(queryText).toContain('"locked_by_worker_id" IS NULL');
      expect(queryText).toContain(`NOT LIKE 'demo-%'`);
      expect(queryText).toContain('LOWER(u."email") =');

      expect(queryClaimedAt).toBe(claimedAt);

      expect(jobUpdateMock).not.toHaveBeenCalled();
      expect(attemptCreateMock).not.toHaveBeenCalled();
      expect(logCreateMock).not.toHaveBeenCalled();
    });

    it('claims a job and creates an execution attempt atomically', async () => {
      const claimedAt = new Date('2026-08-06T10:00:00.000Z');

      queryRawMock.mockResolvedValue([
        {
          id: 'job-123',
        },
      ]);

      const job = {
        id: 'job-123',
        status: 'PROCESSING',
        attemptCount: 2,
        lockedByWorkerId: 'worker-123',
      };

      const attempt = {
        id: 'attempt-123',
        jobId: job.id,
        attemptNumber: 2,
        status: 'PROCESSING',
      };

      jobUpdateMock.mockResolvedValue(job);
      attemptCreateMock.mockResolvedValue(attempt);

      logCreateMock.mockResolvedValue({
        id: 'log-123',
      });

      const result = await claimNextJob({
        workerId: 'worker-123',
        claimedAt,
      });

      expect(jobUpdateMock).toHaveBeenCalledWith({
        where: {
          id: 'job-123',
        },

        data: {
          status: 'PROCESSING',
          lockedAt: claimedAt,
          lockedByWorkerId: 'worker-123',

          attemptCount: {
            increment: 1,
          },
        },
      });

      expect(attemptCreateMock).toHaveBeenCalledWith({
        data: {
          jobId: job.id,
          attemptNumber: 2,
          status: 'PROCESSING',
          workerInstanceId: 'worker-123',
          availableAt: job.availableAt,
          startedAt: claimedAt,
        },
      });

      expect(logCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({
          jobId: job.id,
          level: 'INFO',
          event: 'JOB_PROCESSING',
        }),
      });

      expect(result).toEqual({
        job,
        attempt,
      });
    });

    it('claims a due scheduled job without modifying its original scheduledAt value', async () => {
      const scheduledAt = new Date('2026-08-06T09:55:00.000Z');

      const claimedAt = new Date('2026-08-06T10:00:00.000Z');

      queryRawMock.mockResolvedValue([
        {
          id: 'scheduled-job-123',
        },
      ]);

      const job = {
        id: 'scheduled-job-123',
        status: 'PROCESSING',
        scheduledAt,
        availableAt: scheduledAt,
        attemptCount: 1,
        maxAttempts: 3,
        lockedByWorkerId: 'worker-123',
      };

      const attempt = {
        id: 'attempt-scheduled-123',
        jobId: job.id,
        attemptNumber: 1,
        status: 'PROCESSING',
      };

      jobUpdateMock.mockResolvedValue(job);
      attemptCreateMock.mockResolvedValue(attempt);

      logCreateMock.mockResolvedValue({
        id: 'log-scheduled-123',
      });

      const result = await claimNextJob({
        workerId: 'worker-123',
        claimedAt,
      });

      expect(jobUpdateMock).toHaveBeenCalledWith({
        where: {
          id: 'scheduled-job-123',
        },

        data: {
          status: 'PROCESSING',
          lockedAt: claimedAt,
          lockedByWorkerId: 'worker-123',

          attemptCount: {
            increment: 1,
          },
        },
      });

      const persistedUpdate = jobUpdateMock.mock.calls[0][0].data;

      expect(persistedUpdate).not.toHaveProperty('scheduledAt');

      expect(result.job.scheduledAt).toBe(scheduledAt);
    });

    it('persists the retry eligibility timestamp on the next execution attempt', async () => {
      const retryAvailableAt = new Date('2026-08-06T10:05:00.000Z');

      const claimedAt = new Date('2026-08-06T10:05:03.000Z');

      queryRawMock.mockResolvedValue([
        {
          id: 'retry-job-123',
        },
      ]);

      const job = {
        id: 'retry-job-123',
        status: 'PROCESSING',
        availableAt: retryAvailableAt,
        scheduledAt: new Date('2026-08-06T09:00:00.000Z'),
        attemptCount: 2,
        maxAttempts: 3,
        lockedByWorkerId: 'worker-123',
      };

      const attempt = {
        id: 'attempt-retry-2',
        jobId: job.id,
        attemptNumber: 2,
        status: 'PROCESSING',
        availableAt: retryAvailableAt,
      };

      jobUpdateMock.mockResolvedValue(job);
      attemptCreateMock.mockResolvedValue(attempt);

      logCreateMock.mockResolvedValue({
        id: 'log-retry-claim',
      });

      await claimNextJob({
        workerId: 'worker-123',
        claimedAt,
      });

      expect(attemptCreateMock).toHaveBeenCalledWith({
        data: {
          jobId: job.id,
          attemptNumber: 2,
          status: 'PROCESSING',
          workerInstanceId: 'worker-123',
          availableAt: retryAvailableAt,
          startedAt: claimedAt,
        },
      });
    });
  });

  describe('completeClaimedJob', () => {
    it('completes a worker-owned job and its attempt', async () => {
      const completedAt = new Date('2026-08-06T10:01:00.000Z');

      jobUpdateManyMock.mockResolvedValue({
        count: 1,
      });

      attemptUpdateManyMock.mockResolvedValue({
        count: 1,
      });

      jobFindUniqueMock.mockResolvedValue({
        id: 'job-123',
        status: 'COMPLETED',
      });

      const result = await completeClaimedJob({
        jobId: 'job-123',
        workerId: 'worker-123',
        attemptId: 'attempt-123',
        completedAt,
        durationMs: 60_000,
      });

      expect(jobUpdateManyMock).toHaveBeenCalledWith({
        where: {
          id: 'job-123',
          status: 'PROCESSING',
          lockedByWorkerId: 'worker-123',
        },

        data: {
          status: 'COMPLETED',
          completedAt,
          lockedAt: null,
          lockedByWorkerId: null,
          lastError: null,
        },
      });

      expect(attemptUpdateManyMock).toHaveBeenCalledWith({
        where: {
          id: 'attempt-123',
          jobId: 'job-123',
          workerInstanceId: 'worker-123',
          status: 'PROCESSING',
        },

        data: {
          status: 'COMPLETED',
          finishedAt: completedAt,
          durationMs: 60_000,
          error: null,
        },
      });

      expect(logCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({
          event: 'JOB_COMPLETED',
          level: 'INFO',
        }),
      });

      expect(result).toMatchObject({
        status: 'COMPLETED',
      });
    });

    it('rejects completion when the worker no longer owns the job', async () => {
      jobUpdateManyMock.mockResolvedValue({
        count: 0,
      });

      await expect(
        completeClaimedJob({
          jobId: 'job-123',
          workerId: 'stale-worker',
          attemptId: 'attempt-123',
          durationMs: 100,
        }),
      ).rejects.toThrow('Job completion failed because the worker no longer owns the active job.');

      expect(attemptUpdateManyMock).not.toHaveBeenCalled();
      expect(logCreateMock).not.toHaveBeenCalled();
    });

    it('rejects completion when the active attempt is missing', async () => {
      jobUpdateManyMock.mockResolvedValue({
        count: 1,
      });

      attemptUpdateManyMock.mockResolvedValue({
        count: 0,
      });

      await expect(
        completeClaimedJob({
          jobId: 'job-123',
          workerId: 'worker-123',
          attemptId: 'missing-attempt',
          durationMs: 100,
        }),
      ).rejects.toThrow('Job attempt completion failed because the active attempt was not found.');

      expect(logCreateMock).not.toHaveBeenCalled();
    });
  });

  describe('releaseJobForRetry', () => {
    it('releases a failed job for a future retry', async () => {
      const failedAt = new Date('2026-08-06T10:01:00.000Z');

      const retryAt = new Date('2026-08-06T10:02:00.000Z');

      jobUpdateManyMock.mockResolvedValue({
        count: 1,
      });

      attemptUpdateManyMock.mockResolvedValue({
        count: 1,
      });

      jobFindUniqueMock.mockResolvedValue({
        id: 'job-123',
        status: 'RETRYING',
      });

      const result = await releaseJobForRetry({
        jobId: 'job-123',
        workerId: 'worker-123',
        attemptId: 'attempt-123',
        errorMessage: 'Temporary webhook failure.',
        retryAt,
        failedAt,
        durationMs: 60_000,
      });

      expect(jobUpdateManyMock).toHaveBeenCalledWith({
        where: {
          id: 'job-123',
          status: 'PROCESSING',
          lockedByWorkerId: 'worker-123',
        },

        data: {
          status: 'RETRYING',
          availableAt: retryAt,
          lastError: 'Temporary webhook failure.',
          lockedAt: null,
          lockedByWorkerId: null,
        },
      });

      const retryUpdate = jobUpdateManyMock.mock.calls[0][0].data;

      expect(retryUpdate).not.toHaveProperty('scheduledAt');

      expect(attemptUpdateManyMock).toHaveBeenCalledWith({
        where: {
          id: 'attempt-123',
          jobId: 'job-123',
          workerInstanceId: 'worker-123',
          status: 'PROCESSING',
        },

        data: {
          status: 'FAILED',
          finishedAt: failedAt,
          durationMs: 60_000,
          error: 'Temporary webhook failure.',
        },
      });

      expect(logCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({
          event: 'JOB_RETRYING',
          level: 'WARN',
        }),
      });

      expect(result).toMatchObject({
        status: 'RETRYING',
      });
    });

    it('rejects retry scheduling when the worker lock is stale', async () => {
      jobUpdateManyMock.mockResolvedValue({
        count: 0,
      });

      await expect(
        releaseJobForRetry({
          jobId: 'job-123',
          workerId: 'stale-worker',
          attemptId: 'attempt-123',
          errorMessage: 'Failure',
          retryAt: new Date(),
          durationMs: 100,
        }),
      ).rejects.toThrow(
        'Job retry scheduling failed because the worker no longer owns the active job.',
      );

      expect(attemptUpdateManyMock).not.toHaveBeenCalled();
    });
  });

  describe('moveJobToDeadLetter', () => {
    it('moves an exhausted job to the dead-letter queue', async () => {
      const failedAt = new Date('2026-08-06T10:01:00.000Z');

      jobUpdateManyMock.mockResolvedValue({
        count: 1,
      });

      attemptUpdateManyMock.mockResolvedValue({
        count: 1,
      });

      jobFindUniqueMock.mockResolvedValue({
        id: 'job-123',
        status: 'DEAD_LETTER',
      });

      const result = await moveJobToDeadLetter({
        jobId: 'job-123',
        workerId: 'worker-123',
        attemptId: 'attempt-123',
        errorMessage: 'Maximum attempts exhausted.',
        failedAt,
        durationMs: 60_000,
      });

      expect(jobUpdateManyMock).toHaveBeenCalledWith({
        where: {
          id: 'job-123',
          status: 'PROCESSING',
          lockedByWorkerId: 'worker-123',
        },

        data: {
          status: 'DEAD_LETTER',
          lastError: 'Maximum attempts exhausted.',
          lockedAt: null,
          lockedByWorkerId: null,
        },
      });

      expect(attemptUpdateManyMock).toHaveBeenCalledWith({
        where: {
          id: 'attempt-123',
          jobId: 'job-123',
          workerInstanceId: 'worker-123',
          status: 'PROCESSING',
        },

        data: {
          status: 'FAILED',
          finishedAt: failedAt,
          durationMs: 60_000,
          error: 'Maximum attempts exhausted.',
        },
      });

      expect(logCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({
          event: 'JOB_DEAD_LETTERED',
          level: 'ERROR',
        }),
      });

      expect(result).toMatchObject({
        status: 'DEAD_LETTER',
      });
    });

    it('rejects dead-lettering when the worker no longer owns the job', async () => {
      jobUpdateManyMock.mockResolvedValue({
        count: 0,
      });

      await expect(
        moveJobToDeadLetter({
          jobId: 'job-123',
          workerId: 'stale-worker',
          attemptId: 'attempt-123',
          errorMessage: 'Failure',
          durationMs: 100,
        }),
      ).rejects.toThrow(
        'Dead-letter transition failed because the worker no longer owns the active job.',
      );

      expect(attemptUpdateManyMock).not.toHaveBeenCalled();
    });

    it('records TIMED_OUT attempt status and timeout metadata when execution times out', async () => {
      const failedAt = new Date('2026-08-06T10:02:00.000Z');
      const retryAt = new Date('2026-08-06T10:03:00.000Z');

      jobUpdateManyMock.mockResolvedValue({ count: 1 });
      attemptUpdateManyMock.mockResolvedValue({ count: 1 });
      jobFindUniqueMock.mockResolvedValue({ id: 'job-123', status: 'RETRYING' });

      await releaseJobForRetry({
        jobId: 'job-123',
        workerId: 'worker-123',
        attemptId: 'attempt-123',
        errorMessage: 'Job execution timed out after 30000ms.',
        retryAt,
        failedAt,
        durationMs: 30_000,
        attemptStatus: 'TIMED_OUT',
      });

      expect(attemptUpdateManyMock).toHaveBeenCalledWith({
        where: {
          id: 'attempt-123',
          jobId: 'job-123',
          workerInstanceId: 'worker-123',
          status: 'PROCESSING',
        },
        data: {
          status: 'TIMED_OUT',
          finishedAt: failedAt,
          durationMs: 30_000,
          error: 'Job execution timed out after 30000ms.',
        },
      });

      expect(logCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({
          event: 'JOB_RETRYING',
          metadata: expect.objectContaining({
            reason: 'EXECUTION_TIMEOUT',
          }),
        }),
      });
    });

    it('records TIMED_OUT attempt status when timeout exhausts max attempts', async () => {
      const failedAt = new Date('2026-08-06T10:02:00.000Z');

      jobUpdateManyMock.mockResolvedValue({ count: 1 });
      attemptUpdateManyMock.mockResolvedValue({ count: 1 });
      jobFindUniqueMock.mockResolvedValue({ id: 'job-123', status: 'DEAD_LETTER' });

      await moveJobToDeadLetter({
        jobId: 'job-123',
        workerId: 'worker-123',
        attemptId: 'attempt-123',
        errorMessage: 'Job execution timed out after 30000ms.',
        failedAt,
        durationMs: 30_000,
        attemptStatus: 'TIMED_OUT',
      });

      expect(attemptUpdateManyMock).toHaveBeenCalledWith({
        where: {
          id: 'attempt-123',
          jobId: 'job-123',
          workerInstanceId: 'worker-123',
          status: 'PROCESSING',
        },
        data: {
          status: 'TIMED_OUT',
          finishedAt: failedAt,
          durationMs: 30_000,
          error: 'Job execution timed out after 30000ms.',
        },
      });

      expect(logCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({
          event: 'JOB_DEAD_LETTERED',
          metadata: expect.objectContaining({
            reason: 'EXECUTION_TIMEOUT',
          }),
        }),
      });
    });

    it('rejects unsupported failure attempt statuses', () => {
      expect(() =>
        releaseJobForRetry({
          jobId: 'job-123',
          workerId: 'worker-123',
          attemptId: 'attempt-123',
          errorMessage: 'Failure',
          retryAt: new Date(),
          durationMs: 100,
          attemptStatus: 'COMPLETED',
        }),
      ).toThrow('Unsupported failure attempt status "COMPLETED".');
    });
  });
});
