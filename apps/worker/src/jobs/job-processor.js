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

import { WORKER_HEALTH_DEFAULTS } from '@dispatchiq/shared';

import {
  completeClaimedJob,
  moveJobToDeadLetter,
  releaseJobForRetry,
} from './worker.repository.js';

const DEFAULT_RETRY_BASE_DELAY_MS = 1_000;
const DEFAULT_RETRY_MAX_DELAY_MS = 5 * 60 * 1_000;
const DEFAULT_EXECUTION_TIMEOUT_MS = WORKER_HEALTH_DEFAULTS.EXECUTION_TIMEOUT_MS;

const MAX_ERROR_MESSAGE_LENGTH = 2_000;

const UNKNOWN_EXECUTION_ERROR_MESSAGE = 'Job execution failed with an unknown error.';

/**
 * Redacts credentials, tokens, API keys, passwords, and sensitive query
 * parameters from an error or log message while preserving non-sensitive
 * diagnostic text.
 *
 * @param {string} message Raw diagnostic message.
 * @returns {string} Redacted message safe for persistence and logging.
 */
export function redactSensitiveData(message) {
  if (typeof message !== 'string' || message.length === 0) {
    return '';
  }

  return message
    .replace(
      /(postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqps?|https?):\/\/([^:\s/@]+):([^@\s/@]+)@/gi,
      '$1://[REDACTED]:[REDACTED]@',
    )
    .replace(/\bdiq_(?:live|test)_[A-Za-z0-9_-]+\b/g, '[REDACTED_API_KEY]')
    .replace(/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g, '[REDACTED_JWT]')
    .replace(
      /(\bauthorization\s*[:=]\s*["']?(?:bearer|basic)\s+)(?!\[REDACTED)[^\s"',;]+/gi,
      '$1[REDACTED]',
    )
    .replace(/(\b(?:bearer|basic)\s+)(?!\[REDACTED)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]')
    .replace(
      /([?&](?:access_token|refresh_token|id_token|token|api_key|apikey|key|secret|client_secret|password|passwd|pwd|auth|signature|sig|x-amz-signature|x-amz-credential|x-amz-security-token)=)(?!\[REDACTED)([^&\s#"']+)/gi,
      '$1[REDACTED]',
    )
    .replace(
      /((?:["']?(?:x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|jwt(?:_access_secret)?|password|passwd|secret|client_secret|authorization)["']?\s*[:=]\s*["']))(?!\[REDACTED)([^"']+)(["'])/gi,
      '$1[REDACTED]$3',
    )
    .replace(
      /((?:x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|jwt(?:_access_secret)?|password|passwd|secret|client_secret|authorization)\s*[:=]\s*)(?!\[REDACTED)([^\s"',;}\]]+)/gi,
      '$1[REDACTED]',
    );
}

/**
 * Normalizes and redacts an unknown handler failure into a bounded persisted
 * message.
 *
 * This helper intentionally operates only on handler-execution failures.
 * Infrastructure and persistence failures must never be converted into job
 * failure metadata; those errors propagate to the runtime instead.
 *
 * @param {unknown} error Unknown handler failure.
 * @returns {string} Bounded, redacted execution-error message.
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

  const normalizedMessage = redactSensitiveData(message).trim();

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
 * Creates a bounded timeout error for a hung job handler.
 *
 * @param {number} executionTimeoutMs Configured execution timeout.
 * @returns {Error} Timeout error.
 */
function createExecutionTimeoutError(executionTimeoutMs) {
  const error = new Error(`Job execution timed out after ${executionTimeoutMs}ms.`);
  error.name = 'JobExecutionTimeoutError';
  return error;
}

/**
 * Runs a job handler with a bounded execution timeout and cooperative
 * AbortSignal cancellation.
 *
 * A timed-out invocation settles immediately once the timeout expires and
 * detaches late handler completion or rejection so an uncooperative handler
 * cannot mutate job state after timeout reconciliation or trigger unhandled
 * promise rejections.
 *
 * @param {(job: object, context: { signal: AbortSignal }) => Promise<unknown>} handler
 * Job handler function.
 * @param {object} job Claimed job record.
 * @param {{
 *   executionTimeoutMs: number,
 *   setTimeoutFn: typeof setTimeout,
 *   clearTimeoutFn: typeof clearTimeout
 * }} options Timeout controls.
 * @returns {Promise<{ error: unknown, timedOut: boolean }>} Execution outcome.
 */
function executeHandlerWithTimeout(
  handler,
  job,
  { executionTimeoutMs, setTimeoutFn, clearTimeoutFn },
) {
  const abortController = new AbortController();

  return new Promise((resolve) => {
    let settled = false;
    let timer = null;

    const cleanupTimer = () => {
      if (timer !== null) {
        clearTimeoutFn(timer);
        timer = null;
      }
    };

    const finish = (outcome) => {
      if (settled) {
        return;
      }

      settled = true;
      cleanupTimer();
      resolve(outcome);
    };

    timer = setTimeoutFn(() => {
      const timeoutError = createExecutionTimeoutError(executionTimeoutMs);
      abortController.abort(timeoutError);
      finish({
        error: timeoutError,
        timedOut: true,
      });
    }, executionTimeoutMs);

    const handlerPromise = Promise.resolve().then(() =>
      handler(job, {
        signal: abortController.signal,
      }),
    );

    handlerPromise.then(
      () => {
        finish({
          error: null,
          timedOut: false,
        });
      },
      (error) => {
        finish({
          error,
          timedOut: false,
        });
      },
    );
  });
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
 *   handlers: Record<string, (job: object, context?: { signal?: AbortSignal }) => Promise<unknown>>,
 *   retryBaseDelayMs?: number,
 *   retryMaxDelayMs?: number,
 *   executionTimeoutMs?: number,
 *   now?: () => Date,
 *   setTimeoutFn?: typeof setTimeout,
 *   clearTimeoutFn?: typeof clearTimeout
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
  executionTimeoutMs = DEFAULT_EXECUTION_TIMEOUT_MS,
  now = () => new Date(),
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
}) {
  if (typeof workerId !== 'string' || workerId.trim().length === 0) {
    throw new Error('Job processor requires a valid workerId.');
  }

  if (!handlers || typeof handlers !== 'object' || Array.isArray(handlers)) {
    throw new Error('Job processor requires a handlers object.');
  }

  if (!Number.isInteger(executionTimeoutMs) || executionTimeoutMs <= 0) {
    throw new Error('Job processor executionTimeoutMs must be a positive integer.');
  }

  if (typeof now !== 'function') {
    throw new Error('Job processor now must be a function.');
  }

  if (typeof setTimeoutFn !== 'function' || typeof clearTimeoutFn !== 'function') {
    throw new Error('Job processor requires setTimeout and clearTimeout functions.');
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
   * Handler failures and timeouts are captured separately from persistence
   * failures. Repository operations deliberately execute outside the handler
   * catch boundary so any database/ownership failure propagates to the runtime.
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

    /*
     * Only handler execution belongs inside the timeout/execution boundary.
     *
     * Repository failures must remain outside it. If an external side effect
     * succeeds but completion persistence fails, at-least-once semantics
     * require the uncertainty to propagate to the runtime rather than being
     * misclassified as another handler failure.
     */
    const { error: executionError, timedOut } = await executeHandlerWithTimeout(handler, job, {
      executionTimeoutMs,
      setTimeoutFn,
      clearTimeoutFn,
    });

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
    const attemptStatus = timedOut ? 'TIMED_OUT' : undefined;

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
        ...(attemptStatus ? { attemptStatus } : {}),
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
      ...(attemptStatus ? { attemptStatus } : {}),
    });
  };
}
