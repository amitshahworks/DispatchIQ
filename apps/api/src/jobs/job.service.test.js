/**
 * @file job.service.test.js
 * @description Unit tests for DispatchIQ job-management business logic.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const createJobRecordMock = vi.fn();
const findJobByIdempotencyKeyMock = vi.fn();
const findJobByIdForUserMock = vi.fn();
const findJobDetailsByIdForUserMock = vi.fn();
const findJobsForUserMock = vi.fn();
const countJobsForUserMock = vi.fn();
const cancelJobRecordMock = vi.fn();
const transitionJobStatusMock = vi.fn();
const findDeadLetterJobsForUserMock = vi.fn();
const countDeadLetterJobsForUserMock = vi.fn();
const retryDeadLetterJobMock = vi.fn();

vi.mock('./job.repository.js', () => ({
  cancelJob: cancelJobRecordMock,
  createJob: createJobRecordMock,
  findJobByIdempotencyKey: findJobByIdempotencyKeyMock,
  findJobByIdForUser: findJobByIdForUserMock,
  findJobDetailsByIdForUser: findJobDetailsByIdForUserMock,
  findJobsForUser: findJobsForUserMock,
  countJobsForUser: countJobsForUserMock,
  findDeadLetterJobsForUser: findDeadLetterJobsForUserMock,
  countDeadLetterJobsForUser: countDeadLetterJobsForUserMock,
  retryDeadLetterJob: retryDeadLetterJobMock,
  transitionJobStatus: transitionJobStatusMock,
}));

const { cancelJob, createJob, getJob, listDeadLetterJobs, listJobs, retryDeadLetterJob } =
  await import('./job.service.js');

describe('job service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('createJob', () => {
    const now = new Date('2026-08-06T10:00:00.000Z');

    it('creates an immediately available job with QUEUED status', async () => {
      const input = {
        type: 'EMAIL',
        priority: 'MEDIUM',
        payload: {
          to: 'amit@example.com',
        },
        maxAttempts: 3,
      };

      const createdJob = {
        id: 'job-123',
        userId: 'user-123',
        status: 'QUEUED',
        ...input,
        availableAt: now,
      };

      createJobRecordMock.mockResolvedValue(createdJob);

      const result = await createJob('user-123', input, now);

      expect(createJobRecordMock).toHaveBeenCalledWith({
        userId: 'user-123',
        type: 'EMAIL',
        status: 'QUEUED',
        priority: 'MEDIUM',
        payload: {
          to: 'amit@example.com',
        },
        idempotencyKey: undefined,
        maxAttempts: 3,
        scheduledAt: null,
        availableAt: now,
      });

      expect(result).toEqual(createdJob);
    });

    it('creates a future job with SCHEDULED status', async () => {
      const availableAt = new Date('2026-08-07T10:00:00.000Z');

      createJobRecordMock.mockResolvedValue({
        id: 'job-123',
        status: 'SCHEDULED',
      });

      await createJob(
        'user-123',
        {
          type: 'REPORT_GENERATION',
          priority: 'HIGH',
          payload: {
            report: 'monthly',
          },
          maxAttempts: 5,
          availableAt,
        },
        now,
      );

      expect(createJobRecordMock).toHaveBeenCalledWith({
        userId: 'user-123',
        type: 'REPORT_GENERATION',
        status: 'SCHEDULED',
        priority: 'HIGH',
        payload: {
          report: 'monthly',
        },
        idempotencyKey: undefined,
        maxAttempts: 5,
        scheduledAt: availableAt,
        availableAt,
      });
    });

    it('queues a job whose requested availability is exactly the current time', async () => {
      createJobRecordMock.mockResolvedValue({
        id: 'job-123',
        status: 'QUEUED',
      });

      await createJob(
        'user-123',
        {
          type: 'EMAIL',
          priority: 'MEDIUM',

          payload: {
            to: 'amit@example.com',
          },

          maxAttempts: 3,
          availableAt: now,
        },
        now,
      );

      expect(createJobRecordMock).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'QUEUED',
          scheduledAt: null,
          availableAt: now,
        }),
      );
    });

    it('queues a past-dated job without preserving it as scheduled execution', async () => {
      const pastAvailableAt = new Date('2026-08-06T09:00:00.000Z');

      createJobRecordMock.mockResolvedValue({
        id: 'job-123',
        status: 'QUEUED',
      });

      await createJob(
        'user-123',
        {
          type: 'WEBHOOK',
          priority: 'LOW',

          payload: {
            url: 'https://example.com/webhook',
          },

          maxAttempts: 3,
          availableAt: pastAvailableAt,
        },
        now,
      );

      expect(createJobRecordMock).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'QUEUED',
          scheduledAt: null,
          availableAt: pastAvailableAt,
        }),
      );
    });

    it('returns an existing job when the idempotency key was already used', async () => {
      const existingJob = {
        id: 'existing-job',
        userId: 'user-123',
        idempotencyKey: 'request-001',
      };

      findJobByIdempotencyKeyMock.mockResolvedValue(existingJob);

      const result = await createJob(
        'user-123',
        {
          type: 'WEBHOOK',
          priority: 'LOW',
          payload: {
            url: 'https://example.com/webhook',
          },
          idempotencyKey: 'request-001',
          maxAttempts: 3,
        },
        now,
      );

      expect(findJobByIdempotencyKeyMock).toHaveBeenCalledWith({
        userId: 'user-123',
        idempotencyKey: 'request-001',
      });

      expect(createJobRecordMock).not.toHaveBeenCalled();
      expect(result).toEqual(existingJob);
    });

    it('creates a job when the idempotency key has not been used', async () => {
      findJobByIdempotencyKeyMock.mockResolvedValue(null);
      createJobRecordMock.mockResolvedValue({
        id: 'new-job',
      });

      await createJob(
        'user-123',
        {
          type: 'WEBHOOK',
          priority: 'MEDIUM',
          payload: {
            url: 'https://example.com/webhook',
          },
          idempotencyKey: 'request-002',
          maxAttempts: 3,
        },
        now,
      );

      expect(createJobRecordMock).toHaveBeenCalledWith(
        expect.objectContaining({
          idempotencyKey: 'request-002',
        }),
      );
    });

    it('returns the existing job when concurrent requests hit a P2002 idempotency violation', async () => {
      const existingJob = {
        id: 'existing-concurrent-job',
        userId: 'user-123',
        idempotencyKey: 'concurrent-key-001',
      };

      const p2002Error = Object.assign(new Error('Unique constraint failed'), {
        code: 'P2002',
        meta: {
          target: ['user_id', 'idempotency_key'],
        },
      });

      findJobByIdempotencyKeyMock.mockResolvedValueOnce(null).mockResolvedValueOnce(existingJob);
      createJobRecordMock.mockRejectedValue(p2002Error);

      const result = await createJob(
        'user-123',
        {
          type: 'WEBHOOK',
          priority: 'MEDIUM',
          payload: {
            url: 'https://example.com/webhook',
          },
          idempotencyKey: 'concurrent-key-001',
          maxAttempts: 3,
        },
        now,
      );

      expect(findJobByIdempotencyKeyMock).toHaveBeenCalledTimes(2);
      expect(result).toEqual(existingJob);
    });

    it('handles P2002 adapter constraint errors for idempotency keys', async () => {
      const existingJob = {
        id: 'existing-adapter-job',
        userId: 'user-123',
        idempotencyKey: 'concurrent-key-002',
      };

      const adapterError = Object.assign(new Error('Unique constraint failed'), {
        code: 'P2002',
        meta: {
          driverAdapterError: {
            cause: {
              constraint: {
                fields: ['user_id', 'idempotency_key'],
              },
            },
          },
        },
      });

      findJobByIdempotencyKeyMock.mockResolvedValueOnce(null).mockResolvedValueOnce(existingJob);
      createJobRecordMock.mockRejectedValue(adapterError);

      const result = await createJob(
        'user-123',
        {
          type: 'WEBHOOK',
          priority: 'MEDIUM',
          payload: {
            url: 'https://example.com/webhook',
          },
          idempotencyKey: 'concurrent-key-002',
          maxAttempts: 3,
        },
        now,
      );

      expect(result).toEqual(existingJob);
    });

    it('rethrows unrelated unique-constraint violations and database errors', async () => {
      const unrelatedUniqueError = Object.assign(new Error('Unrelated constraint'), {
        code: 'P2002',
        meta: {
          target: ['other_column'],
        },
      });

      findJobByIdempotencyKeyMock.mockResolvedValue(null);
      createJobRecordMock.mockRejectedValueOnce(unrelatedUniqueError);

      await expect(
        createJob(
          'user-123',
          {
            type: 'WEBHOOK',
            priority: 'MEDIUM',
            payload: {
              url: 'https://example.com/webhook',
            },
            idempotencyKey: 'request-003',
            maxAttempts: 3,
          },
          now,
        ),
      ).rejects.toBe(unrelatedUniqueError);

      expect(findJobByIdempotencyKeyMock).toHaveBeenCalledTimes(1);

      const connectionError = new Error('Connection lost');
      createJobRecordMock.mockRejectedValueOnce(connectionError);

      await expect(
        createJob(
          'user-123',
          {
            type: 'WEBHOOK',
            priority: 'MEDIUM',
            payload: {
              url: 'https://example.com/webhook',
            },
            idempotencyKey: 'request-004',
            maxAttempts: 3,
          },
          now,
        ),
      ).rejects.toBe(connectionError);
    });

    it('rethrows P2002 when no idempotencyKey was supplied', async () => {
      const p2002Error = Object.assign(new Error('Unique constraint failed'), {
        code: 'P2002',
      });

      createJobRecordMock.mockRejectedValue(p2002Error);

      await expect(
        createJob(
          'user-123',
          {
            type: 'WEBHOOK',
            priority: 'MEDIUM',
            payload: {
              url: 'https://example.com/webhook',
            },
            maxAttempts: 3,
          },
          now,
        ),
      ).rejects.toBe(p2002Error);

      expect(findJobByIdempotencyKeyMock).not.toHaveBeenCalled();
    });
  });

  describe('getJob', () => {
    it('returns user-owned job details', async () => {
      const job = {
        id: 'job-123',
        userId: 'user-123',
        attempts: [],
        logs: [],
      };

      findJobDetailsByIdForUserMock.mockResolvedValue(job);

      const result = await getJob('user-123', 'job-123');

      expect(findJobDetailsByIdForUserMock).toHaveBeenCalledWith({
        userId: 'user-123',
        jobId: 'job-123',
      });

      expect(result).toEqual(job);
    });

    it('returns 404 when the job does not exist for the user', async () => {
      findJobDetailsByIdForUserMock.mockResolvedValue(null);

      await expect(getJob('user-123', 'unknown-job')).rejects.toMatchObject({
        statusCode: 404,
        code: 'JOB_NOT_FOUND',
      });
    });
  });

  describe('listJobs', () => {
    it('returns filtered jobs with pagination metadata', async () => {
      const items = [
        {
          id: 'job-1',
        },
        {
          id: 'job-2',
        },
      ];

      findJobsForUserMock.mockResolvedValue(items);
      countJobsForUserMock.mockResolvedValue(42);

      const result = await listJobs('user-123', {
        page: 2,
        limit: 20,
        status: 'FAILED',
        type: 'WEBHOOK',
      });

      expect(findJobsForUserMock).toHaveBeenCalledWith({
        userId: 'user-123',
        skip: 20,
        take: 20,
        status: 'FAILED',
        type: 'WEBHOOK',
      });

      expect(countJobsForUserMock).toHaveBeenCalledWith({
        userId: 'user-123',
        status: 'FAILED',
        type: 'WEBHOOK',
      });

      expect(result).toEqual({
        items,
        pagination: {
          page: 2,
          limit: 20,
          totalItems: 42,
          totalPages: 3,
        },
      });
    });

    it('returns zero total pages when no jobs match', async () => {
      findJobsForUserMock.mockResolvedValue([]);
      countJobsForUserMock.mockResolvedValue(0);

      const result = await listJobs('user-123', {
        page: 1,
        limit: 20,
      });

      expect(result.pagination).toEqual({
        page: 1,
        limit: 20,
        totalItems: 0,
        totalPages: 0,
      });
    });
  });

  describe('listDeadLetterJobs', () => {
    it('returns dead-letter jobs with pagination metadata', async () => {
      const items = [
        {
          id: 'job-1',
          status: 'DEAD_LETTER',
        },
        {
          id: 'job-2',
          status: 'DEAD_LETTER',
        },
      ];

      findDeadLetterJobsForUserMock.mockResolvedValue(items);
      countDeadLetterJobsForUserMock.mockResolvedValue(42);

      const result = await listDeadLetterJobs('user-123', {
        page: 2,
        limit: 20,
      });

      expect(findDeadLetterJobsForUserMock).toHaveBeenCalledWith({
        userId: 'user-123',
        skip: 20,
        take: 20,
      });

      expect(countDeadLetterJobsForUserMock).toHaveBeenCalledWith({
        userId: 'user-123',
      });

      expect(result).toEqual({
        items,
        pagination: {
          page: 2,
          limit: 20,
          totalItems: 42,
          totalPages: 3,
        },
      });
    });

    it('forwards optional job type filtering to dead-letter queries', async () => {
      findDeadLetterJobsForUserMock.mockResolvedValue([]);
      countDeadLetterJobsForUserMock.mockResolvedValue(0);

      await listDeadLetterJobs('user-123', {
        page: 1,
        limit: 10,
        type: 'EMAIL',
      });

      expect(findDeadLetterJobsForUserMock).toHaveBeenCalledWith({
        userId: 'user-123',
        skip: 0,
        take: 10,
        type: 'EMAIL',
      });

      expect(countDeadLetterJobsForUserMock).toHaveBeenCalledWith({
        userId: 'user-123',
        type: 'EMAIL',
      });
    });

    it('returns zero total pages when no dead-letter jobs match', async () => {
      findDeadLetterJobsForUserMock.mockResolvedValue([]);
      countDeadLetterJobsForUserMock.mockResolvedValue(0);

      const result = await listDeadLetterJobs('user-123', {
        page: 1,
        limit: 20,
      });

      expect(result.pagination).toEqual({
        page: 1,
        limit: 20,
        totalItems: 0,
        totalPages: 0,
      });
    });
  });

  describe('retryDeadLetterJob', () => {
    const retriedAt = new Date('2026-08-09T10:00:00.000Z');

    it('requeues a user-owned dead-letter job and returns the updated record', async () => {
      const updatedJob = {
        id: 'job-123',
        userId: 'user-123',
        status: 'QUEUED',
        availableAt: retriedAt,
        lastError: null,
        attemptCount: 3,
        maxAttempts: 4,
        attempts: [{ id: 'attempt-1', attemptNumber: 1, status: 'FAILED' }],
        logs: [{ id: 'log-2', event: 'JOB_QUEUED' }],
      };

      findJobByIdForUserMock.mockResolvedValue({
        id: 'job-123',
        userId: 'user-123',
        status: 'DEAD_LETTER',
      });

      retryDeadLetterJobMock.mockResolvedValue(updatedJob);

      const result = await retryDeadLetterJob('user-123', 'job-123', retriedAt);

      expect(findJobByIdForUserMock).toHaveBeenCalledWith({
        userId: 'user-123',
        jobId: 'job-123',
      });

      expect(retryDeadLetterJobMock).toHaveBeenCalledWith({
        userId: 'user-123',
        jobId: 'job-123',
        retriedAt,
      });

      expect(result).toEqual(updatedJob);
    });

    it('returns 404 when the dead-letter job does not exist for the user', async () => {
      findJobByIdForUserMock.mockResolvedValue(null);

      await expect(retryDeadLetterJob('user-123', 'unknown-job', retriedAt)).rejects.toMatchObject({
        statusCode: 404,
        code: 'JOB_NOT_FOUND',
      });

      expect(retryDeadLetterJobMock).not.toHaveBeenCalled();
    });

    it.each(['SCHEDULED', 'QUEUED', 'PROCESSING', 'RETRYING', 'COMPLETED', 'FAILED', 'CANCELLED'])(
      'returns 409 when the job is in %s status instead of DEAD_LETTER',
      async (status) => {
        findJobByIdForUserMock.mockResolvedValue({
          id: 'job-123',
          userId: 'user-123',
          status,
        });

        await expect(retryDeadLetterJob('user-123', 'job-123', retriedAt)).rejects.toMatchObject({
          statusCode: 409,
          code: 'JOB_NOT_RETRYABLE',
          details: {
            currentStatus: status,
            allowedStatuses: ['DEAD_LETTER'],
          },
        });

        expect(retryDeadLetterJobMock).not.toHaveBeenCalled();
      },
    );

    it('returns 409 when the dead-letter state changes concurrently', async () => {
      findJobByIdForUserMock.mockResolvedValue({
        id: 'job-123',
        userId: 'user-123',
        status: 'DEAD_LETTER',
      });

      retryDeadLetterJobMock.mockResolvedValue(null);

      await expect(retryDeadLetterJob('user-123', 'job-123', retriedAt)).rejects.toMatchObject({
        statusCode: 409,
        code: 'JOB_STATE_CONFLICT',
      });
    });

    it('propagates repository transaction failures', async () => {
      findJobByIdForUserMock.mockResolvedValue({
        id: 'job-123',
        userId: 'user-123',
        status: 'DEAD_LETTER',
      });

      retryDeadLetterJobMock.mockRejectedValue(new Error('Transaction failed.'));

      await expect(retryDeadLetterJob('user-123', 'job-123', retriedAt)).rejects.toThrow(
        'Transaction failed.',
      );
    });
  });

  describe('cancelJob', () => {
    const cancelledAt = new Date('2026-08-06T11:00:00.000Z');

    it.each(['SCHEDULED', 'QUEUED', 'RETRYING'])('cancels a job in %s status', async (status) => {
      const cancelledJob = {
        id: 'job-123',
        userId: 'user-123',
        status: 'CANCELLED',
        cancelledAt,
        logs: [{ id: 'log-2', event: 'JOB_CANCELLED' }],
      };

      findJobByIdForUserMock.mockResolvedValue({
        id: 'job-123',
        userId: 'user-123',
        status,
      });

      cancelJobRecordMock.mockResolvedValue(cancelledJob);

      const result = await cancelJob('user-123', 'job-123', cancelledAt);

      expect(cancelJobRecordMock).toHaveBeenCalledWith({
        userId: 'user-123',
        jobId: 'job-123',
        expectedStatuses: ['SCHEDULED', 'QUEUED', 'RETRYING'],
        cancelledAt,
      });

      expect(result).toEqual(cancelledJob);
    });

    it('returns 404 when the job does not exist for the user', async () => {
      findJobByIdForUserMock.mockResolvedValue(null);

      await expect(cancelJob('user-123', 'unknown-job', cancelledAt)).rejects.toMatchObject({
        statusCode: 404,
        code: 'JOB_NOT_FOUND',
      });

      expect(cancelJobRecordMock).not.toHaveBeenCalled();
    });

    it.each(['PROCESSING', 'COMPLETED', 'FAILED', 'DEAD_LETTER', 'CANCELLED'])(
      'rejects cancellation for a job in %s status',
      async (status) => {
        findJobByIdForUserMock.mockResolvedValue({
          id: 'job-123',
          userId: 'user-123',
          status,
        });

        await expect(cancelJob('user-123', 'job-123', cancelledAt)).rejects.toMatchObject({
          statusCode: 409,
          code: 'JOB_NOT_CANCELLABLE',
          details: {
            currentStatus: status,
          },
        });

        expect(cancelJobRecordMock).not.toHaveBeenCalled();
      },
    );

    it('returns a conflict when the job changes state concurrently', async () => {
      findJobByIdForUserMock.mockResolvedValue({
        id: 'job-123',
        userId: 'user-123',
        status: 'QUEUED',
      });

      cancelJobRecordMock.mockResolvedValue(null);

      await expect(cancelJob('user-123', 'job-123', cancelledAt)).rejects.toMatchObject({
        statusCode: 409,
        code: 'JOB_STATE_CONFLICT',
      });
    });

    it('propagates cancellation transaction failures', async () => {
      findJobByIdForUserMock.mockResolvedValue({
        id: 'job-123',
        userId: 'user-123',
        status: 'QUEUED',
      });

      cancelJobRecordMock.mockRejectedValue(new Error('Transaction rolled back.'));

      await expect(cancelJob('user-123', 'job-123', cancelledAt)).rejects.toThrow(
        'Transaction rolled back.',
      );
    });
  });
});
