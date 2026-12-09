/**
 * @file job.repository.test.js
 * @description Unit tests for the DispatchIQ job repository's Prisma queries.
 *
 * Prisma is mocked so these tests verify query construction without requiring
 * a running PostgreSQL container.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const jobCreateMock = vi.fn();
const jobFindUniqueMock = vi.fn();
const jobFindFirstMock = vi.fn();
const jobFindManyMock = vi.fn();
const jobCountMock = vi.fn();
const jobUpdateManyMock = vi.fn();
const jobLogCreateMock = vi.fn();

const transactionMock = {
  job: {
    updateMany: jobUpdateManyMock,
    findFirst: jobFindFirstMock,
  },
  jobLog: {
    create: jobLogCreateMock,
  },
};

const prismaTransactionMock = vi.fn(async (callback) => callback(transactionMock));

vi.mock('@dispatchiq/database', () => ({
  prisma: {
    $transaction: prismaTransactionMock,
    job: {
      create: jobCreateMock,
      findUnique: jobFindUniqueMock,
      findFirst: jobFindFirstMock,
      findMany: jobFindManyMock,
      count: jobCountMock,
      updateMany: jobUpdateManyMock,
    },
  },
}));

const {
  cancelJob,
  countDeadLetterJobsForUser,
  countJobsForUser,
  createJob,
  findDeadLetterJobsForUser,
  findJobByIdempotencyKey,
  findJobByIdForUser,
  findJobDetailsByIdForUser,
  findJobsForUser,
  retryDeadLetterJob,
  transitionJobStatus,
} = await import('./job.repository.js');

describe('job repository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('createJob', () => {
    it('creates a job using service-prepared values', async () => {
      const availableAt = new Date('2026-08-10T09:00:00.000Z');
      const scheduledAt = availableAt;

      const data = {
        userId: 'user-123',
        type: 'EMAIL',
        status: 'SCHEDULED',
        priority: 'HIGH',
        payload: {
          to: 'amit@example.com',
          subject: 'Scheduled email',
        },
        idempotencyKey: 'email-job-001',
        maxAttempts: 5,
        scheduledAt,
        availableAt,
      };

      const createdJob = {
        id: 'job-123',
        ...data,
        logs: [
          {
            id: 'log-123',
            level: 'INFO',
            event: 'JOB_SCHEDULED',
            message: 'Job scheduled for future execution.',
            metadata: {
              status: 'SCHEDULED',
              scheduledAt: scheduledAt.toISOString(),
              availableAt: availableAt.toISOString(),
            },
          },
        ],
      };

      jobCreateMock.mockResolvedValue(createdJob);

      const result = await createJob(data);

      expect(jobCreateMock).toHaveBeenCalledWith({
        data: {
          ...data,
          logs: {
            create: [
              {
                level: 'INFO',
                event: 'JOB_SCHEDULED',
                message: 'Job scheduled for future execution.',
                metadata: {
                  status: 'SCHEDULED',
                  scheduledAt: scheduledAt.toISOString(),
                  availableAt: availableAt.toISOString(),
                },
              },
            ],
          },
        },
        include: {
          logs: true,
        },
      });

      expect(result).toEqual(createdJob);
    });

    it('rejects a scheduled job without original scheduling metadata', () => {
      const availableAt = new Date('2026-08-10T09:00:00.000Z');

      expect(() =>
        createJob({
          userId: 'user-123',
          type: 'EMAIL',
          status: 'SCHEDULED',
          priority: 'MEDIUM',
          payload: {
            to: 'amit@example.com',
          },
          maxAttempts: 3,
          scheduledAt: null,
          availableAt,
        }),
      ).toThrow('Scheduled job creation requires scheduledAt.');

      expect(jobCreateMock).not.toHaveBeenCalled();
    });

    it('rejects scheduledAt metadata for an immediately queued job', () => {
      const timestamp = new Date('2026-08-06T09:00:00.000Z');

      expect(() =>
        createJob({
          userId: 'user-123',
          type: 'EMAIL',
          status: 'QUEUED',
          priority: 'MEDIUM',
          payload: {
            to: 'amit@example.com',
          },
          maxAttempts: 3,
          scheduledAt: timestamp,
          availableAt: timestamp,
        }),
      ).toThrow('Immediate job creation cannot persist scheduledAt.');

      expect(jobCreateMock).not.toHaveBeenCalled();
    });

    it('creates a job without an idempotency key', async () => {
      const availableAt = new Date('2026-08-06T09:00:00.000Z');

      jobCreateMock.mockResolvedValue({
        id: 'job-123',
      });

      await createJob({
        userId: 'user-123',
        type: 'WEBHOOK',
        status: 'QUEUED',
        priority: 'MEDIUM',
        payload: {
          url: 'https://example.com/webhook',
        },
        maxAttempts: 3,
        scheduledAt: null,
        availableAt,
      });

      expect(jobCreateMock).toHaveBeenCalledWith({
        data: {
          userId: 'user-123',
          type: 'WEBHOOK',
          status: 'QUEUED',
          priority: 'MEDIUM',
          payload: {
            url: 'https://example.com/webhook',
          },
          idempotencyKey: undefined,
          maxAttempts: 3,
          scheduledAt: null,
          availableAt,
          logs: {
            create: [
              {
                level: 'INFO',
                event: 'JOB_QUEUED',
                message: 'Job queued for worker execution.',
                metadata: {
                  status: 'QUEUED',
                  availableAt: availableAt.toISOString(),
                },
              },
            ],
          },
        },
        include: {
          logs: true,
        },
      });
    });
  });

  describe('findJobByIdempotencyKey', () => {
    it('uses the compound user and idempotency-key constraint', async () => {
      jobFindUniqueMock.mockResolvedValue({
        id: 'job-123',
      });

      await findJobByIdempotencyKey({
        userId: 'user-123',
        idempotencyKey: 'job-key-001',
      });

      expect(jobFindUniqueMock).toHaveBeenCalledWith({
        where: {
          userId_idempotencyKey: {
            userId: 'user-123',
            idempotencyKey: 'job-key-001',
          },
        },
      });
    });
  });

  describe('findJobByIdForUser', () => {
    it('enforces job ownership in the lookup query', async () => {
      jobFindFirstMock.mockResolvedValue({
        id: 'job-123',
        userId: 'user-123',
      });

      await findJobByIdForUser({
        jobId: 'job-123',
        userId: 'user-123',
      });

      expect(jobFindFirstMock).toHaveBeenCalledWith({
        where: {
          id: 'job-123',
          userId: 'user-123',
        },
      });
    });
  });

  describe('findJobDetailsByIdForUser', () => {
    it('returns user-owned job details with ordered attempts and logs', async () => {
      jobFindFirstMock.mockResolvedValue({
        id: 'job-123',
        attempts: [],
        logs: [],
      });

      await findJobDetailsByIdForUser({
        jobId: 'job-123',
        userId: 'user-123',
      });

      expect(jobFindFirstMock).toHaveBeenCalledWith({
        where: {
          id: 'job-123',
          userId: 'user-123',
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
    });
  });

  describe('findJobsForUser', () => {
    it('returns filtered user jobs ordered newest first', async () => {
      jobFindManyMock.mockResolvedValue([]);

      await findJobsForUser({
        userId: 'user-123',
        skip: 20,
        take: 20,
        status: 'FAILED',
        type: 'WEBHOOK',
      });

      expect(jobFindManyMock).toHaveBeenCalledWith({
        where: {
          userId: 'user-123',
          status: 'FAILED',
          type: 'WEBHOOK',
        },
        orderBy: {
          createdAt: 'desc',
        },
        skip: 20,
        take: 20,
      });
    });

    it('omits unused optional filters', async () => {
      jobFindManyMock.mockResolvedValue([]);

      await findJobsForUser({
        userId: 'user-123',
        skip: 0,
        take: 20,
      });

      expect(jobFindManyMock).toHaveBeenCalledWith({
        where: {
          userId: 'user-123',
        },
        orderBy: {
          createdAt: 'desc',
        },
        skip: 0,
        take: 20,
      });
    });
  });

  describe('countJobsForUser', () => {
    it('counts jobs using the same user-scoped filters', async () => {
      jobCountMock.mockResolvedValue(4);

      const count = await countJobsForUser({
        userId: 'user-123',
        status: 'COMPLETED',
        type: 'REPORT_GENERATION',
      });

      expect(jobCountMock).toHaveBeenCalledWith({
        where: {
          userId: 'user-123',
          status: 'COMPLETED',
          type: 'REPORT_GENERATION',
        },
      });

      expect(count).toBe(4);
    });
  });

  describe('findDeadLetterJobsForUser', () => {
    it('returns only dead-letter jobs owned by the user', async () => {
      jobFindManyMock.mockResolvedValue([]);

      await findDeadLetterJobsForUser({
        userId: 'user-123',
        skip: 20,
        take: 20,
      });

      expect(jobFindManyMock).toHaveBeenCalledWith({
        where: {
          userId: 'user-123',
          status: 'DEAD_LETTER',
        },
        orderBy: {
          createdAt: 'desc',
        },
        skip: 20,
        take: 20,
      });
    });

    it('applies optional type filtering for user dead-letter jobs', async () => {
      jobFindManyMock.mockResolvedValue([]);

      await findDeadLetterJobsForUser({
        userId: 'user-123',
        skip: 0,
        take: 10,
        type: 'EMAIL',
      });

      expect(jobFindManyMock).toHaveBeenCalledWith({
        where: {
          userId: 'user-123',
          status: 'DEAD_LETTER',
          type: 'EMAIL',
        },
        orderBy: {
          createdAt: 'desc',
        },
        skip: 0,
        take: 10,
      });
    });
  });

  describe('countDeadLetterJobsForUser', () => {
    it('counts only dead-letter jobs owned by the user', async () => {
      jobCountMock.mockResolvedValue(4);

      const count = await countDeadLetterJobsForUser({
        userId: 'user-123',
      });

      expect(jobCountMock).toHaveBeenCalledWith({
        where: {
          userId: 'user-123',
          status: 'DEAD_LETTER',
        },
      });

      expect(count).toBe(4);
    });

    it('counts dead-letter jobs matching an optional type filter', async () => {
      jobCountMock.mockResolvedValue(2);

      const count = await countDeadLetterJobsForUser({
        userId: 'user-123',
        type: 'WEBHOOK',
      });

      expect(jobCountMock).toHaveBeenCalledWith({
        where: {
          userId: 'user-123',
          status: 'DEAD_LETTER',
          type: 'WEBHOOK',
        },
      });

      expect(count).toBe(2);
    });
  });

  describe('retryDeadLetterJob', () => {
    it('atomically requeues a user-owned dead-letter job and creates an audit log', async () => {
      const retriedAt = new Date('2026-08-09T10:00:00.000Z');
      const updatedJob = {
        id: 'job-123',
        userId: 'user-123',
        status: 'QUEUED',
        availableAt: retriedAt,
        lastError: null,
        maxAttempts: 4,
        attempts: [{ id: 'attempt-1', attemptNumber: 1, status: 'FAILED' }],
        logs: [{ id: 'log-2', event: 'JOB_QUEUED' }],
      };

      jobUpdateManyMock.mockResolvedValue({
        count: 1,
      });
      jobLogCreateMock.mockResolvedValue({
        id: 'log-2',
      });
      jobFindFirstMock.mockResolvedValue(updatedJob);

      const result = await retryDeadLetterJob({
        jobId: 'job-123',
        userId: 'user-123',
        retriedAt,
      });

      expect(prismaTransactionMock).toHaveBeenCalledOnce();

      expect(jobUpdateManyMock).toHaveBeenCalledWith({
        where: {
          id: 'job-123',
          userId: 'user-123',
          status: 'DEAD_LETTER',
        },
        data: {
          status: 'QUEUED',
          availableAt: retriedAt,
          lockedAt: null,
          lockedByWorkerId: null,
          lastError: null,
          completedAt: null,
          cancelledAt: null,
          maxAttempts: {
            increment: 1,
          },
        },
      });

      expect(jobLogCreateMock).toHaveBeenCalledWith({
        data: {
          jobId: 'job-123',
          level: 'INFO',
          event: 'JOB_QUEUED',
          message: 'Dead-letter job manually requeued for execution.',
          metadata: {
            status: 'QUEUED',
            previousStatus: 'DEAD_LETTER',
            availableAt: retriedAt.toISOString(),
            retriedAt: retriedAt.toISOString(),
            reason: 'MANUAL_DEAD_LETTER_RETRY',
          },
        },
      });

      expect(jobFindFirstMock).toHaveBeenCalledWith({
        where: {
          id: 'job-123',
          userId: 'user-123',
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

      expect(result).toEqual(updatedJob);
    });

    it('returns null without writing an audit log when the job cannot transition', async () => {
      const retriedAt = new Date('2026-08-09T10:00:00.000Z');

      jobUpdateManyMock.mockResolvedValue({
        count: 0,
      });

      const result = await retryDeadLetterJob({
        jobId: 'job-123',
        userId: 'user-123',
        retriedAt,
      });

      expect(prismaTransactionMock).toHaveBeenCalledOnce();
      expect(jobLogCreateMock).not.toHaveBeenCalled();
      expect(jobFindFirstMock).not.toHaveBeenCalled();
      expect(result).toBeNull();
    });

    it('propagates transaction failures', async () => {
      const retriedAt = new Date('2026-08-09T10:00:00.000Z');
      const dbError = new Error('Transaction rolled back.');

      jobUpdateManyMock.mockResolvedValue({
        count: 1,
      });
      jobLogCreateMock.mockRejectedValue(dbError);

      await expect(
        retryDeadLetterJob({
          jobId: 'job-123',
          userId: 'user-123',
          retriedAt,
        }),
      ).rejects.toThrow('Transaction rolled back.');

      expect(jobFindFirstMock).not.toHaveBeenCalled();
    });
  });

  describe('cancelJob', () => {
    it('atomically cancels a user-owned job and creates a JOB_CANCELLED audit log', async () => {
      const cancelledAt = new Date('2026-08-06T09:00:00.000Z');
      const cancelledJob = {
        id: 'job-123',
        userId: 'user-123',
        status: 'CANCELLED',
        cancelledAt,
        attempts: [],
        logs: [{ id: 'log-2', event: 'JOB_CANCELLED' }],
      };

      jobUpdateManyMock.mockResolvedValue({
        count: 1,
      });
      jobLogCreateMock.mockResolvedValue({
        id: 'log-2',
      });
      jobFindFirstMock.mockResolvedValue(cancelledJob);

      const result = await cancelJob({
        jobId: 'job-123',
        userId: 'user-123',
        expectedStatuses: ['SCHEDULED', 'QUEUED', 'RETRYING'],
        cancelledAt,
      });

      expect(prismaTransactionMock).toHaveBeenCalledOnce();

      expect(jobUpdateManyMock).toHaveBeenCalledWith({
        where: {
          id: 'job-123',
          userId: 'user-123',
          status: {
            in: ['SCHEDULED', 'QUEUED', 'RETRYING'],
          },
        },
        data: {
          status: 'CANCELLED',
          cancelledAt,
          lockedAt: null,
          lockedByWorkerId: null,
        },
      });

      expect(jobLogCreateMock).toHaveBeenCalledWith({
        data: {
          jobId: 'job-123',
          level: 'INFO',
          event: 'JOB_CANCELLED',
          message: 'Job cancelled by user.',
          metadata: {
            status: 'CANCELLED',
            cancelledAt: cancelledAt.toISOString(),
          },
        },
      });

      expect(result).toEqual(cancelledJob);
    });

    it('returns null without writing an audit log when cancellation conflicts', async () => {
      const cancelledAt = new Date('2026-08-06T09:00:00.000Z');

      jobUpdateManyMock.mockResolvedValue({
        count: 0,
      });

      const result = await cancelJob({
        jobId: 'job-123',
        userId: 'user-123',
        expectedStatuses: ['SCHEDULED', 'QUEUED', 'RETRYING'],
        cancelledAt,
      });

      expect(jobLogCreateMock).not.toHaveBeenCalled();
      expect(jobFindFirstMock).not.toHaveBeenCalled();
      expect(result).toBeNull();
    });

    it('propagates audit-log transaction failures during cancellation', async () => {
      const cancelledAt = new Date('2026-08-06T09:00:00.000Z');

      jobUpdateManyMock.mockResolvedValue({
        count: 1,
      });
      jobLogCreateMock.mockRejectedValue(new Error('Cancellation log failed.'));

      await expect(
        cancelJob({
          jobId: 'job-123',
          userId: 'user-123',
          expectedStatuses: ['SCHEDULED', 'QUEUED', 'RETRYING'],
          cancelledAt,
        }),
      ).rejects.toThrow('Cancellation log failed.');

      expect(jobFindFirstMock).not.toHaveBeenCalled();
    });
  });

  describe('transitionJobStatus', () => {
    it('updates only a user-owned job in an expected status', async () => {
      const cancelledAt = new Date('2026-08-06T09:00:00.000Z');

      jobUpdateManyMock.mockResolvedValue({
        count: 1,
      });

      const result = await transitionJobStatus({
        jobId: 'job-123',
        userId: 'user-123',
        expectedStatuses: ['SCHEDULED', 'QUEUED', 'RETRYING'],
        status: 'CANCELLED',
        data: {
          cancelledAt,
        },
      });

      expect(jobUpdateManyMock).toHaveBeenCalledWith({
        where: {
          id: 'job-123',
          userId: 'user-123',
          status: {
            in: ['SCHEDULED', 'QUEUED', 'RETRYING'],
          },
        },
        data: {
          cancelledAt,
          status: 'CANCELLED',
        },
      });

      expect(result).toEqual({
        count: 1,
      });
    });
  });
});
