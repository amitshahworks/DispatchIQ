/**
 * @file job.service.js
 * @description Business logic for DispatchIQ job management.
 *
 * This service coordinates job creation, idempotency checks, ownership-safe
 * retrieval, pagination, and cancellation rules. HTTP concerns belong to the
 * controller layer, while Prisma access remains in the repository layer.
 */

import { HTTP_STATUS } from '@dispatchiq/shared';

import { AppError } from '../utils/app-error.js';
import {
  cancelJob as cancelJobRecord,
  countDeadLetterJobsForUser,
  countJobsForUser,
  createJob as createJobRecord,
  findDeadLetterJobsForUser,
  findJobByIdempotencyKey,
  findJobByIdForUser,
  findJobDetailsByIdForUser,
  findJobsForUser,
  retryDeadLetterJob as retryDeadLetterJobRecord,
} from './job.repository.js';

const CANCELLABLE_JOB_STATUSES = Object.freeze(['SCHEDULED', 'QUEUED', 'RETRYING']);
const RETRYABLE_DEAD_LETTER_STATUSES = Object.freeze(['DEAD_LETTER']);

/**
 * Determines whether an error represents a Prisma P2002 unique-constraint
 * violation on the per-user job idempotency constraint `(userId, idempotencyKey)`.
 *
 * Unrelated unique constraints or database errors return false so they are
 * never silently swallowed.
 *
 * @param {unknown} error Caught persistence error.
 * @returns {boolean} True when the error matches the idempotency unique key.
 */
function isIdempotencyUniqueConstraintError(error) {
  if (!error || typeof error !== 'object' || error.code !== 'P2002') {
    return false;
  }

  const meta = error.meta;

  if (!meta || typeof meta !== 'object') {
    return true;
  }

  const target = meta.target;

  if (Array.isArray(target)) {
    return target.includes('idempotencyKey') || target.includes('idempotency_key');
  }

  if (typeof target === 'string') {
    return target.includes('idempotencyKey') || target.includes('idempotency_key');
  }

  const adapterFields = meta.driverAdapterError?.cause?.constraint?.fields;

  if (Array.isArray(adapterFields)) {
    return adapterFields.includes('idempotency_key') || adapterFields.includes('idempotencyKey');
  }

  if (meta.modelName && meta.modelName !== 'Job') {
    return false;
  }

  return true;
}

/**
 * Resolves the initial scheduling state for a newly submitted job.
 *
 * `scheduledAt` preserves the original future execution time requested by
 * the client. `availableAt` represents current worker eligibility and may be
 * changed later by retry processing.
 *
 * Immediate or past-dated submissions are queued immediately and therefore
 * do not receive a scheduledAt value.
 *
 * @param {Date | undefined} requestedAvailableAt Requested availability time.
 * @param {Date} now Current application time.
 * @returns {{
 *   status: 'SCHEDULED' | 'QUEUED',
 *   scheduledAt: Date | null,
 *   availableAt: Date
 * }} Initial scheduling state.
 */
function resolveInitialSchedulingState(requestedAvailableAt, now) {
  const availableAt = requestedAvailableAt ?? now;

  const isScheduled = availableAt.getTime() > now.getTime();

  return {
    status: isScheduled ? 'SCHEDULED' : 'QUEUED',

    scheduledAt: isScheduled ? availableAt : null,

    availableAt,
  };
}

/**
 * Creates a new user-owned job.
 *
 * When an idempotency key is supplied, an existing job created by the same
 * user with that key is returned instead of creating a duplicate record.
 *
 * @param {string} userId Authenticated user identifier.
 * @param {{
 *   type: string,
 *   priority: string,
 *   payload: Record<string, unknown>,
 *   idempotencyKey?: string,
 *   maxAttempts: number,
 *   availableAt?: Date
 * }} input Validated job submission input.
 * @param {Date} [now=new Date()] Current application time.
 * @returns {Promise<object>} Existing idempotent job or newly created job.
 */
export async function createJob(userId, input, now = new Date()) {
  if (input.idempotencyKey) {
    const existingJob = await findJobByIdempotencyKey({
      userId,
      idempotencyKey: input.idempotencyKey,
    });

    if (existingJob) {
      return existingJob;
    }
  }

  const { status, scheduledAt, availableAt } = resolveInitialSchedulingState(
    input.availableAt,
    now,
  );

  try {
    return await createJobRecord({
      userId,
      type: input.type,
      status,
      priority: input.priority,
      payload: input.payload,
      idempotencyKey: input.idempotencyKey,
      maxAttempts: input.maxAttempts,
      scheduledAt,
      availableAt,
    });
  } catch (error) {
    if (input.idempotencyKey && isIdempotencyUniqueConstraintError(error)) {
      const existingJob = await findJobByIdempotencyKey({
        userId,
        idempotencyKey: input.idempotencyKey,
      });

      if (existingJob) {
        return existingJob;
      }
    }

    throw error;
  }
}

/**
 * Returns one user-owned job with its execution history.
 *
 * @param {string} userId Authenticated user identifier.
 * @param {string} jobId Job identifier.
 * @returns {Promise<object>} Detailed job record.
 * @throws {AppError} When the job does not exist or belongs to another user.
 */
export async function getJob(userId, jobId) {
  const job = await findJobDetailsByIdForUser({
    userId,
    jobId,
  });

  if (!job) {
    throw new AppError('Job was not found.', HTTP_STATUS.NOT_FOUND, {
      code: 'JOB_NOT_FOUND',
    });
  }

  return job;
}

/**
 * Returns a filtered and paginated list of jobs owned by one user.
 *
 * @param {string} userId Authenticated user identifier.
 * @param {{
 *   page: number,
 *   limit: number,
 *   status?: string,
 *   type?: string
 * }} query Validated listing query.
 * @returns {Promise<{
 *   items: object[],
 *   pagination: {
 *     page: number,
 *     limit: number,
 *     totalItems: number,
 *     totalPages: number
 *   }
 * }>} Paginated job collection.
 */
export async function listJobs(userId, query) {
  const skip = (query.page - 1) * query.limit;

  const [items, totalItems] = await Promise.all([
    findJobsForUser({
      userId,
      skip,
      take: query.limit,
      status: query.status,
      type: query.type,
    }),
    countJobsForUser({
      userId,
      status: query.status,
      type: query.type,
    }),
  ]);

  return {
    items,
    pagination: {
      page: query.page,
      limit: query.limit,
      totalItems,
      totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / query.limit),
    },
  };
}

/**
 * Returns a paginated list of dead-letter jobs owned by one user.
 *
 * @param {string} userId Authenticated user identifier.
 * @param {{
 *   page: number,
 *   limit: number,
 *   type?: string
 * }} query Validated dead-letter listing query.
 * @returns {Promise<{
 *   items: object[],
 *   pagination: {
 *     page: number,
 *     limit: number,
 *     totalItems: number,
 *     totalPages: number
 *   }
 * }>} Paginated dead-letter job collection.
 */
export async function listDeadLetterJobs(userId, query) {
  const skip = (query.page - 1) * query.limit;

  const [items, totalItems] = await Promise.all([
    findDeadLetterJobsForUser({
      userId,
      skip,
      take: query.limit,
      ...(query.type !== undefined ? { type: query.type } : {}),
    }),
    countDeadLetterJobsForUser({
      userId,
      ...(query.type !== undefined ? { type: query.type } : {}),
    }),
  ]);

  return {
    items,
    pagination: {
      page: query.page,
      limit: query.limit,
      totalItems,
      totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / query.limit),
    },
  };
}

/**
 * Requeues a user-owned job from the dead-letter state for another execution
 * attempt.
 *
 * Only jobs currently in DEAD_LETTER status may be retried through this
 * endpoint. The repository increments maxAttempts, clears stale lock and
 * error fields, and creates the JOB_QUEUED audit log atomically while
 * preserving all historical attempts and logs.
 *
 * @param {string} userId Authenticated user identifier.
 * @param {string} jobId Job identifier.
 * @param {Date} [retriedAt=new Date()] Retry timestamp.
 * @returns {Promise<object>} Updated queued job with execution history.
 * @throws {AppError} When the job does not exist, is not dead-lettered, or
 * changed state concurrently.
 */
export async function retryDeadLetterJob(userId, jobId, retriedAt = new Date()) {
  const existingJob = await findJobByIdForUser({
    userId,
    jobId,
  });

  if (!existingJob) {
    throw new AppError('Job was not found.', HTTP_STATUS.NOT_FOUND, {
      code: 'JOB_NOT_FOUND',
    });
  }

  if (!RETRYABLE_DEAD_LETTER_STATUSES.includes(existingJob.status)) {
    throw new AppError(
      `Job cannot be retried while in ${existingJob.status} status.`,
      HTTP_STATUS.CONFLICT,
      {
        code: 'JOB_NOT_RETRYABLE',
        details: {
          currentStatus: existingJob.status,
          allowedStatuses: RETRYABLE_DEAD_LETTER_STATUSES,
        },
      },
    );
  }

  const retriedJob = await retryDeadLetterJobRecord({
    jobId,
    userId,
    retriedAt,
  });

  if (!retriedJob) {
    throw new AppError(
      'Job status changed before dead-letter retry could be completed.',
      HTTP_STATUS.CONFLICT,
      {
        code: 'JOB_STATE_CONFLICT',
      },
    );
  }

  return retriedJob;
}

/**
 * Cancels a user-owned job when its current lifecycle state permits it.
 *
 * Cancellation is allowed only for jobs that have not completed terminal
 * processing and are not currently being executed by a worker.
 *
 * @param {string} userId Authenticated user identifier.
 * @param {string} jobId Job identifier.
 * @param {Date} [cancelledAt=new Date()] Cancellation timestamp.
 * @returns {Promise<object>} Updated cancelled job.
 * @throws {AppError} When the job does not exist or cannot be cancelled.
 */
export async function cancelJob(userId, jobId, cancelledAt = new Date()) {
  const existingJob = await findJobByIdForUser({
    userId,
    jobId,
  });

  if (!existingJob) {
    throw new AppError('Job was not found.', HTTP_STATUS.NOT_FOUND, {
      code: 'JOB_NOT_FOUND',
    });
  }

  if (!CANCELLABLE_JOB_STATUSES.includes(existingJob.status)) {
    throw new AppError(
      `Job cannot be cancelled while in ${existingJob.status} status.`,
      HTTP_STATUS.CONFLICT,
      {
        code: 'JOB_NOT_CANCELLABLE',
        details: {
          currentStatus: existingJob.status,
          allowedStatuses: CANCELLABLE_JOB_STATUSES,
        },
      },
    );
  }

  const cancelledJob = await cancelJobRecord({
    userId,
    jobId,
    expectedStatuses: CANCELLABLE_JOB_STATUSES,
    cancelledAt,
  });

  if (!cancelledJob) {
    throw new AppError(
      'Job status changed before cancellation could be completed.',
      HTTP_STATUS.CONFLICT,
      {
        code: 'JOB_STATE_CONFLICT',
      },
    );
  }

  return cancelledJob;
}
