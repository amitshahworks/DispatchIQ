/**
 * @file job-processor.js
 * @description Executes claimed DispatchIQ jobs and persists their lifecycle
 * outcome.
 *
 * The processor separates job-execution failures from persistence and
 * ownership failures.
 *
 * Normal handler failures are part of the job lifecycle and are persisted as
 * RETRYING or DEAD_LETTER outcomes. Persistence, ownership, configuration,
 * and invariant failures are infrastructure failures and are allowed to
 * propagate to the worker runtime so it can enter fail-safe mode.
 *
 * Job-specific side effects remain isolated in handler functions. Database
 * lifecycle transitions remain isolated in the worker repository.
 */

import {
  completeClaimedJob,
  moveJobToDeadLetter,
  releaseJobForRetry,
} from './worker.repository.js';

const DEFAULT_RETRY_BASE_DELAY_MS = 1_000;
const DEFAULT_RETRY_MAX_DELAY_MS = 5 * 60 * 1_000;

const MAX_ERROR_MESSAGE_LENGTH = 2_000;

const UNKNOWN_EXECUTION_ERROR_MESSAGE = 'Job execution failed with an unknown error.';

/**
 * Normalizes an unknown handler failure into a bounded persisted message.
 *
 * This helper intentionally operates only on handler-execution failures.
 * Infrastructure and persistence failures must never be converted into job
 * failure metadata; those errors propagate to the runtime instead.
 *
 * The current implementation bounds message size and normalizes unusual
 * thrown values. Secret redaction will be handled as a separate reliability
 * hardening task because arbitrary Error.message values may still contain
 * sensitive information.
 *
 * @param {unknown} error Unknown handler failure.
 * @returns {string} Bounded execution-error message.
 */
export function normalizeExecutionError(error) {
  let message;

  if (error instanceof Error) {
    message = error.message;
  } else if (typeof error === 'string') {
    message = error;
  } else {
    return UNKNOWN_EXECUTION_ERROR_MESSAGE;
  }

  const normalizedMessage = message.trim();

  if (normalizedMessage.length === 0) {
    return UNKNOWN_EXECUTION_ERROR_MESSAGE;
  }

  return normalizedMessage.slice(0, MAX_ERROR_MESSAGE_LENGTH);
}

/**
 * Calculates exponential retry backoff for a failed execution attempt.
 *
 * `attemptCount` is one-based because the claim transaction increments the
 * value before execution begins:
 *
 * - attempt 1 failure -> base delay
 * - attempt 2 failure -> base delay * 2
 * - attempt 3 failure -> base delay * 4
 *
 * The result is capped by `maxDelayMs`.
 *
 * @param {{
 *   attemptCount: number,
 *   baseDelayMs?: number,
 *   maxDelayMs?: number
 * }} input Retry calculation data.
 * @returns {number} Retry delay in milliseconds.
 */
export function calculateRetryDelayMs({
  attemptCount,
  baseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS,
  maxDelayMs = DEFAULT_RETRY_MAX_DELAY_MS,
}) {
  if (!Number.isInteger(attemptCount) || attemptCount < 1) {
    throw new Error('Retry calculation requires a positive attemptCount.');
  }

  if (!Number.isInteger(baseDelayMs) || baseDelayMs <= 0) {
    throw new Error('Retry baseDelayMs must be a positive integer.');
  }

  if (!Number.isInteger(maxDelayMs) || maxDelayMs <= 0) {
    throw new Error('Retry maxDelayMs must be a positive integer.');
  }

  if (maxDelayMs < baseDelayMs) {
    throw new Error('Retry maxDelayMs cannot be lower than baseDelayMs.');
  }

  const exponentialDelay = baseDelayMs * 2 ** (attemptCount - 1);

  return Math.min(exponentialDelay, maxDelayMs);
}

/**
 * Calculates a non-negative execution duration.
 *
 * Wall-clock time may theoretically move backwards because of clock
 * adjustment. Persisted execution durations therefore clamp at zero.
 *
 * @param {Date} startedAt Execution start timestamp.
 * @param {Date} finishedAt Execution finish timestamp.
 * @returns {number} Non-negative duration in milliseconds.
 */
function calculateDurationMs(startedAt, finishedAt) {
  return Math.max(0, finishedAt.getTime() - startedAt.getTime());
}

/**
 * Validates the persistent claim contract before executing any handler.
 *
 * Invalid claim metadata represents an internal invariant violation rather
 * than a normal job failure. The processor therefore throws and allows the
 * runtime to enter fail-safe mode.
 *
 * @param {{
 *   job?: {
 *     id?: string,
 *     type?: string,
 *     attemptCount?: number,
 *     maxAttempts?: number
 *   },
 *   attempt?: {
 *     id?: string
 *   }
 * }} claim Claimed-job data.
 * @returns {void}
 */
function validateClaim(claim) {
  if (!claim?.job || !claim?.attempt) {
    throw new Error('Job processor requires a claimed job and attempt.');
  }

  const { job, attempt } = claim;

  if (typeof job.id !== 'string' || job.id.trim().length === 0) {
    throw new Error('Claimed job contains an invalid job identifier.');
  }

  if (typeof attempt.id !== 'string' || attempt.id.trim().length === 0) {
    throw new Error('Claimed job contains an invalid attempt identifier.');
  }

  if (typeof job.type !== 'string' || job.type.trim().length === 0) {
    throw new Error('Claimed job contains an invalid job type.');
  }

  if (!Number.isInteger(job.attemptCount) || job.attemptCount < 1) {
    throw new Error('Claimed job contains an invalid attemptCount.');
  }

  if (!Number.isInteger(job.maxAttempts) || job.maxAttempts < 1) {
    throw new Error('Claimed job contains an invalid maxAttempts.');
  }

  if (job.attemptCount > job.maxAttempts) {
    throw new Error('Claimed job attemptCount cannot exceed maxAttempts.');
  }
}

/**
 * Creates a processor for worker-owned claimed jobs.
 *
 * A resolved processor invocation means the claim reached a safe persisted
 * lifecycle state:
 *
 * - COMPLETED
 * - RETRYING
 * - DEAD_LETTER
 *
 * A rejected invocation means the runtime cannot prove that the claim was
 * safely reconciled. The worker runtime must treat that rejection as an
 * infrastructure/invariant failure and enter fail-safe mode.
 *
 * @param {{
 *   workerId: string,
 *   handlers: Record<string, (job: object) => Promise<unknown>>,
 *   retryBaseDelayMs?: number,
 *   retryMaxDelayMs?: number,
 *   now?: () => Date
 * }} options Processor configuration.
 * @returns {(claim: {
 *   job: {
 *     id: string,
 *     type: string,
 *     attemptCount: number,
 *     maxAttempts: number
 *   },
 *   attempt: {
 *     id: string
 *   }
 * }) => Promise<void>} Claimed-job processor.
 */
export function createJobProcessor({
  workerId,
  handlers,
  retryBaseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS,
  retryMaxDelayMs = DEFAULT_RETRY_MAX_DELAY_MS,
  now = () => new Date(),
}) {
  if (typeof workerId !== 'string' || workerId.trim().length === 0) {
    throw new Error('Job processor requires a valid workerId.');
  }

  if (!handlers || typeof handlers !== 'object' || Array.isArray(handlers)) {
    throw new Error('Job processor requires a handlers object.');
  }

  if (typeof now !== 'function') {
    throw new Error('Job processor now must be a function.');
  }

  /*
   * Validate retry configuration once during processor construction rather
   * than discovering invalid configuration after a job has already been
   * claimed.
   */
  calculateRetryDelayMs({
    attemptCount: 1,
    baseDelayMs: retryBaseDelayMs,
    maxDelayMs: retryMaxDelayMs,
  });

  /**
   * Executes and reconciles one claimed job.
   *
   * Handler failures are captured separately from persistence failures.
   * Repository operations deliberately execute outside the handler catch
   * boundary so any database/ownership failure propagates to the runtime.
   *
   * @param {{
   *   job: {
   *     id: string,
   *     type: string,
   *     attemptCount: number,
   *     maxAttempts: number
   *   },
   *   attempt: {
   *     id: string
   *   }
   * }} claim Claimed job and active attempt.
   * @returns {Promise<void>}
   */
  return async function processClaim(claim) {
    validateClaim(claim);

    const { job, attempt } = claim;

    const handler = handlers[job.type];

    /*
     * A missing handler indicates deployment/configuration inconsistency.
     * It is not a normal execution failure and must propagate to the runtime
     * so this worker stops claiming work rather than retrying indefinitely.
     */
    if (typeof handler !== 'function') {
      throw new Error(`No worker handler is registered for job type "${job.type}".`);
    }

    const startedAt = now();

    if (!(startedAt instanceof Date)) {
      throw new Error('Job processor clock returned an invalid start timestamp.');
    }

    let executionError = null;

    /*
     * Only handler execution belongs inside this catch boundary.
     *
     * Repository failures must remain outside it. If an external side effect
     * succeeds but completion persistence fails, at-least-once semantics
     * require the uncertainty to propagate to the runtime rather than being
     * misclassified as another handler failure.
     */
    try {
      await handler(job);
    } catch (error) {
      executionError = error;
    }

    const finishedAt = now();

    if (!(finishedAt instanceof Date)) {
      throw new Error('Job processor clock returned an invalid finish timestamp.');
    }

    const durationMs = calculateDurationMs(startedAt, finishedAt);

    if (executionError === null) {
      /*
       * Do not catch persistence failures here.
       *
       * A rejection means the handler may already have completed its external
       * side effect while DispatchIQ failed to persist COMPLETED. The runtime
       * must enter fail-safe mode and allow stale recovery to reconcile the
       * uncertain claim.
       */
      await completeClaimedJob({
        jobId: job.id,
        workerId,
        attemptId: attempt.id,
        completedAt: finishedAt,
        durationMs,
      });

      return;
    }

    const errorMessage = normalizeExecutionError(executionError);

    const attemptsRemain = job.attemptCount < job.maxAttempts;

    if (!attemptsRemain) {
      /*
       * Failure to persist DEAD_LETTER is an infrastructure failure, not an
       * additional handler failure. Allow it to reject to the runtime.
       */
      await moveJobToDeadLetter({
        jobId: job.id,
        workerId,
        attemptId: attempt.id,
        errorMessage,
        failedAt: finishedAt,
        durationMs,
      });

      return;
    }

    const retryDelayMs = calculateRetryDelayMs({
      attemptCount: job.attemptCount,
      baseDelayMs: retryBaseDelayMs,
      maxDelayMs: retryMaxDelayMs,
    });

    const retryAt = new Date(finishedAt.getTime() + retryDelayMs);

    /*
     * Failure to persist RETRYING leaves claim state uncertain. Propagate it
     * to the runtime rather than treating it as another execution failure.
     */
    await releaseJobForRetry({
      jobId: job.id,
      workerId,
      attemptId: attempt.id,
      errorMessage,
      retryAt,
      failedAt: finishedAt,
      durationMs,
    });
  };
}
