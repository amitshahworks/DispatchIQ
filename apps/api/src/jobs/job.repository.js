/**
 * @file job.repository.js
 * @description Prisma data-access layer for DispatchIQ job management.
 *
 * This repository contains database operations only. It does not validate HTTP
 * requests, enforce business rules, authorize users, calculate pagination
 * metadata, or decide whether a job lifecycle transition is permitted.
 *
 * User-scoped queries always include `userId` to prevent one user from reading
 * or modifying another user's jobs.
 */

import { prisma } from '@dispatchiq/database';

/**
 * Creates a new job and its initial lifecycle log atomically.
 *
 * The nested JobLog creation ensures every persisted job begins with an
 * auditable lifecycle event. Scheduled jobs receive JOB_SCHEDULED, while jobs
 * available immediately receive JOB_QUEUED.
 *
 * @param {{
 *   userId: string,
 *   type: string,
 *   status: string,
 *   priority: string,
 *   payload: Record<string, unknown>,
 *   idempotencyKey?: string,
 *   maxAttempts: number,
 *   scheduledAt: Date | null,
 *   availableAt: Date
 * }} data Persisted job values.
 * @returns {Promise<object>} Created job with its initial lifecycle log.
 */
export function createJob({
  userId,
  type,
  status,
  priority,
  payload,
  idempotencyKey,
  maxAttempts,
  scheduledAt,
  availableAt,
}) {
  const isScheduled = status === 'SCHEDULED';

  if (isScheduled && !(scheduledAt instanceof Date)) {
    throw new Error('Scheduled job creation requires scheduledAt.');
  }

  if (!isScheduled && scheduledAt !== null) {
    throw new Error('Immediate job creation cannot persist scheduledAt.');
  }

  return prisma.job.create({
    data: {
      userId,
      type,
      status,
      priority,
      payload,
      idempotencyKey,
      maxAttempts,
      scheduledAt,
      availableAt,
      logs: {
        create: [
          {
            level: 'INFO',
            event: isScheduled ? 'JOB_SCHEDULED' : 'JOB_QUEUED',
            message: isScheduled
              ? 'Job scheduled for future execution.'
              : 'Job queued for worker execution.',
            metadata: isScheduled
              ? {
                  status,
                  scheduledAt: scheduledAt.toISOString(),
                  availableAt: availableAt.toISOString(),
                }
              : {
                  status,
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
}

/**
 * Finds a job by its per-user idempotency key.
 *
 * The database has a compound unique constraint on `userId` and
 * `idempotencyKey`, so the same key may safely be reused by different users
 * while remaining unique for one user's submissions.
 *
 * @param {{ userId: string, idempotencyKey: string }} criteria Lookup values.
 * @returns {Promise<object | null>} Matching job or null.
 */
export function findJobByIdempotencyKey({ userId, idempotencyKey }) {
  return prisma.job.findUnique({
    where: {
      userId_idempotencyKey: {
        userId,
        idempotencyKey,
      },
    },
  });
}

/**
 * Finds one user-owned job by ID.
 *
 * Both the job ID and user ID are applied in the query to enforce ownership at
 * the database-access boundary and prevent insecure direct object references.
 *
 * @param {{ jobId: string, userId: string }} criteria Lookup values.
 * @returns {Promise<object | null>} Matching user-owned job or null.
 */
export function findJobByIdForUser({ jobId, userId }) {
  return prisma.job.findFirst({
    where: {
      id: jobId,
      userId,
    },
  });
}

/**
 * Finds one user-owned job with its execution attempts and lifecycle logs.
 *
 * Attempts and logs are returned in chronological order for a deterministic
 * job-detail timeline.
 *
 * @param {{ jobId: string, userId: string }} criteria Lookup values.
 * @returns {Promise<object | null>} Detailed job record or null.
 */
export function findJobDetailsByIdForUser({ jobId, userId }) {
  return prisma.job.findFirst({
    where: {
      id: jobId,
      userId,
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
}

/**
 * Returns a paginated collection of jobs owned by one user.
 *
 * Filtering values are expected to have already been validated and normalized
 * by the route-validation layer.
 *
 * @param {{
 *   userId: string,
 *   skip: number,
 *   take: number,
 *   status?: string,
 *   type?: string
 * }} query User-scoped listing query.
 * @returns {Promise<object[]>} Matching jobs ordered newest first.
 */
export function findJobsForUser({ userId, skip, take, status, type }) {
  return prisma.job.findMany({
    where: {
      userId,
      ...(status ? { status } : {}),
      ...(type ? { type } : {}),
    },
    orderBy: {
      createdAt: 'desc',
    },
    skip,
    take,
  });
}

/**
 * Counts jobs matching a user-scoped filter.
 *
 * Used with `findJobsForUser` to generate pagination metadata in the service
 * layer.
 *
 * @param {{
 *   userId: string,
 *   status?: string,
 *   type?: string
 * }} query User-scoped count query.
 * @returns {Promise<number>} Number of matching jobs.
 */
export function countJobsForUser({ userId, status, type }) {
  return prisma.job.count({
    where: {
      userId,
      ...(status ? { status } : {}),
      ...(type ? { type } : {}),
    },
  });
}

/**
 * Returns dead-letter jobs owned by a specific user.
 *
 * Dead-letter inspection is intentionally user-scoped so one account cannot
 * inspect another account's failed jobs. Pagination and newest-first ordering
 * match the standard job listing contract.
 *
 * @param {{
 *   userId: string,
 *   skip: number,
 *   take: number,
 *   type?: string
 * }} input Pagination, optional type filter, and ownership context.
 * @returns {Promise<object[]>} User-owned dead-letter jobs.
 */
export function findDeadLetterJobsForUser({ userId, skip, take, type }) {
  return prisma.job.findMany({
    where: {
      userId,
      status: 'DEAD_LETTER',
      ...(type ? { type } : {}),
    },
    orderBy: {
      createdAt: 'desc',
    },
    skip,
    take,
  });
}

/**
 * Counts dead-letter jobs owned by a specific user.
 *
 * @param {{ userId: string, type?: string }} input Job ownership context and optional type filter.
 * @returns {Promise<number>} Number of user-owned dead-letter jobs.
 */
export function countDeadLetterJobsForUser({ userId, type }) {
  return prisma.job.count({
    where: {
      userId,
      status: 'DEAD_LETTER',
      ...(type ? { type } : {}),
    },
  });
}

/**
 * Requeues a user-owned dead-letter job for manual execution atomically with
 * its lifecycle audit log.
 *
 * Manual retry grants the job one additional execution attempt by increasing
 * maxAttempts rather than resetting attemptCount. This preserves the complete
 * JobAttempt history and keeps attemptNumber globally unique per job.
 *
 * The transition is restricted to DEAD_LETTER jobs, clears any stale worker
 * lock and obsolete execution error before returning the job to the queue,
 * and emits a JOB_QUEUED audit log inside the same transaction.
 *
 * @param {{
 *   jobId: string,
 *   userId: string,
 *   retriedAt: Date
 * }} input Manual retry context.
 * @returns {Promise<object | null>} Updated job with attempts and logs, or null
 * when the job no longer exists in DEAD_LETTER status for the user.
 */
export function retryDeadLetterJob({ jobId, userId, retriedAt }) {
  return prisma.$transaction(async (transaction) => {
    const transition = await transaction.job.updateMany({
      where: {
        id: jobId,
        userId,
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

    if (transition.count !== 1) {
      return null;
    }

    await transaction.jobLog.create({
      data: {
        jobId,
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

    return transaction.job.findFirst({
      where: {
        id: jobId,
        userId,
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
}

/**
 * Atomically cancels a user-owned job and records the JOB_CANCELLED audit log
 * in a single transaction.
 *
 * `updateMany` checks both ownership and cancellable lifecycle states so
 * concurrent cancellation or worker claiming cannot produce duplicate audit
 * logs or overwrite an incompatible state.
 *
 * @param {{
 *   jobId: string,
 *   userId: string,
 *   expectedStatuses: string[],
 *   cancelledAt: Date
 * }} input Cancellation context.
 * @returns {Promise<object | null>} Cancelled job with attempts and logs, or
 * null when the job no longer exists in an expected cancellable state.
 */
export function cancelJob({ jobId, userId, expectedStatuses, cancelledAt }) {
  return prisma.$transaction(async (transaction) => {
    const transition = await transaction.job.updateMany({
      where: {
        id: jobId,
        userId,
        status: {
          in: expectedStatuses,
        },
      },
      data: {
        status: 'CANCELLED',
        cancelledAt,
        lockedAt: null,
        lockedByWorkerId: null,
      },
    });

    if (transition.count !== 1) {
      return null;
    }

    await transaction.jobLog.create({
      data: {
        jobId,
        level: 'INFO',
        event: 'JOB_CANCELLED',
        message: 'Job cancelled by user.',
        metadata: {
          status: 'CANCELLED',
          cancelledAt: cancelledAt.toISOString(),
        },
      },
    });

    return transaction.job.findFirst({
      where: {
        id: jobId,
        userId,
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
}

/**
 * Atomically changes a user-owned job from one of the expected statuses to a
 * new status.
 *
 * `updateMany` is intentionally used so the current status can be checked in
 * the same database statement. A count of zero means the job did not exist,
 * did not belong to the user, or was no longer in an expected lifecycle state.
 *
 * @param {{
 *   jobId: string,
 *   userId: string,
 *   expectedStatuses: string[],
 *   status: string,
 *   data?: Record<string, unknown>
 * }} transition Lifecycle transition data.
 * @returns {Promise<{ count: number }>} Number of transitioned jobs.
 */
export function transitionJobStatus({ jobId, userId, expectedStatuses, status, data = {} }) {
  return prisma.job.updateMany({
    where: {
      id: jobId,
      userId,
      status: {
        in: expectedStatuses,
      },
    },
    data: {
      ...data,
      status,
    },
  });
}
