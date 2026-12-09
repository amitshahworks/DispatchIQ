/**
 * @file worker.js
 * @description Production entrypoint and process-level coordinator for the
 * DispatchIQ background worker.
 *
 * This module connects worker registration, job handlers, job processing,
 * heartbeat persistence, stale-worker recovery, operating-system signals, and
 * Prisma shutdown into one deterministic worker-process lifecycle.
 *
 * Runtime components remain dependency-injected so startup, fatal-runtime
 * handling, and graceful shutdown can be tested without real timers or
 * PostgreSQL connections.
 */

import os from 'node:os';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { prisma } from '@dispatchiq/database';
import { WORKER_HEALTH_DEFAULTS } from '@dispatchiq/shared';

import { jobHandlers } from './handlers/index.js';
import { createJobProcessor, redactSensitiveData } from './jobs/job-processor.js';
import { startRecoveryScheduler } from './recovery/recovery-scheduler.js';
import { createStaleWorkerRecoveryService } from './recovery/stale-worker.service.js';
import { createWorkerRuntime } from './runtime/worker-runtime.js';

const DEFAULT_POLL_INTERVAL_MS = 1_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = WORKER_HEALTH_DEFAULTS.HEARTBEAT_INTERVAL_MS;

const DEFAULT_RETRY_BASE_DELAY_MS = 1_000;
const DEFAULT_RETRY_MAX_DELAY_MS = 5 * 60 * 1_000;
const DEFAULT_EXECUTION_TIMEOUT_MS = WORKER_HEALTH_DEFAULTS.EXECUTION_TIMEOUT_MS;

const DEFAULT_RECOVERY_INTERVAL_MS = WORKER_HEALTH_DEFAULTS.RECOVERY_INTERVAL_MS;
const DEFAULT_STALE_AFTER_MS = WORKER_HEALTH_DEFAULTS.STALE_AFTER_MS;
const DEFAULT_RECOVERY_BATCH_LIMIT = 100;

/**
 * Writes an informational worker message to standard output.
 *
 * @param {string} message Log message.
 * @returns {void}
 */
function writeInfo(message) {
  process.stdout.write(`${message}\n`);
}

/**
 * Writes a worker error message to standard error.
 *
 * @param {string} message Error message.
 * @returns {void}
 */
function writeError(message) {
  process.stderr.write(`${message}\n`);
}

/**
 * Default process logger.
 */
const defaultLogger = Object.freeze({
  info: writeInfo,
  error: writeError,
});

/**
 * Parses a positive integer environment value.
 *
 * @param {string | undefined} rawValue Raw environment value.
 * @param {number} fallback Fallback value when configuration is omitted.
 * @param {string} variableName Environment variable name.
 * @returns {number} Validated positive integer.
 * @throws {Error} When the supplied value is invalid.
 */
function parsePositiveInteger(rawValue, fallback, variableName) {
  if (rawValue === undefined || rawValue.trim() === '') {
    return fallback;
  }

  const parsedValue = Number(rawValue);

  if (!Number.isInteger(parsedValue) || parsedValue <= 0) {
    throw new Error(`${variableName} must be a positive integer.`);
  }

  return parsedValue;
}

/**
 * Reads and validates DispatchIQ worker-process configuration.
 *
 * Recovery and heartbeat timings are validated together because the stale
 * threshold must exceed the normal heartbeat interval. Otherwise a healthy
 * worker could be incorrectly classified as stale between heartbeats.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [source=process.env]
 * Environment source.
 * @param {string} [defaultHostname=os.hostname()] Hostname fallback.
 * @returns {Readonly<{
 *   hostname: string,
 *   pollIntervalMs: number,
 *   heartbeatIntervalMs: number,
 *   retryBaseDelayMs: number,
 *   retryMaxDelayMs: number,
 *   executionTimeoutMs: number,
 *   recoveryIntervalMs: number,
 *   staleAfterMs: number,
 *   recoveryBatchLimit: number
 * }>} Immutable worker configuration.
 */
export function readWorkerConfig(source = process.env, defaultHostname = os.hostname()) {
  const hostname = source.WORKER_HOSTNAME?.trim() || defaultHostname.trim();

  if (!hostname) {
    throw new Error('Worker hostname cannot be empty.');
  }

  const pollIntervalMs = parsePositiveInteger(
    source.WORKER_POLL_INTERVAL_MS,
    DEFAULT_POLL_INTERVAL_MS,
    'WORKER_POLL_INTERVAL_MS',
  );

  const heartbeatIntervalMs = parsePositiveInteger(
    source.WORKER_HEARTBEAT_INTERVAL_MS,
    DEFAULT_HEARTBEAT_INTERVAL_MS,
    'WORKER_HEARTBEAT_INTERVAL_MS',
  );

  const retryBaseDelayMs = parsePositiveInteger(
    source.WORKER_RETRY_BASE_DELAY_MS,
    DEFAULT_RETRY_BASE_DELAY_MS,
    'WORKER_RETRY_BASE_DELAY_MS',
  );

  const retryMaxDelayMs = parsePositiveInteger(
    source.WORKER_RETRY_MAX_DELAY_MS,
    DEFAULT_RETRY_MAX_DELAY_MS,
    'WORKER_RETRY_MAX_DELAY_MS',
  );

  const executionTimeoutMs = parsePositiveInteger(
    source.WORKER_EXECUTION_TIMEOUT_MS,
    DEFAULT_EXECUTION_TIMEOUT_MS,
    'WORKER_EXECUTION_TIMEOUT_MS',
  );

  const recoveryIntervalMs = parsePositiveInteger(
    source.WORKER_RECOVERY_INTERVAL_MS,
    DEFAULT_RECOVERY_INTERVAL_MS,
    'WORKER_RECOVERY_INTERVAL_MS',
  );

  const staleAfterMs = parsePositiveInteger(
    source.WORKER_STALE_AFTER_MS,
    DEFAULT_STALE_AFTER_MS,
    'WORKER_STALE_AFTER_MS',
  );

  const recoveryBatchLimit = parsePositiveInteger(
    source.WORKER_RECOVERY_BATCH_LIMIT,
    DEFAULT_RECOVERY_BATCH_LIMIT,
    'WORKER_RECOVERY_BATCH_LIMIT',
  );

  if (retryMaxDelayMs < retryBaseDelayMs) {
    throw new Error('WORKER_RETRY_MAX_DELAY_MS cannot be lower than WORKER_RETRY_BASE_DELAY_MS.');
  }

  if (staleAfterMs <= heartbeatIntervalMs) {
    throw new Error('WORKER_STALE_AFTER_MS must be greater than WORKER_HEARTBEAT_INTERVAL_MS.');
  }

  return Object.freeze({
    hostname,
    pollIntervalMs,
    heartbeatIntervalMs,
    retryBaseDelayMs,
    retryMaxDelayMs,
    executionTimeoutMs,
    recoveryIntervalMs,
    staleAfterMs,
    recoveryBatchLimit,
  });
}

/**
 * Converts an unknown failure into a safe, redacted process-log message.
 *
 * @param {unknown} error Unknown failure.
 * @returns {string} Loggable redacted message.
 */
function getErrorMessage(error) {
  let rawMessage = '';

  if (error instanceof Error && error.message.trim().length > 0) {
    rawMessage = error.message;
  } else if (typeof error === 'string' && error.trim().length > 0) {
    rawMessage = error;
  }

  const redacted = redactSensitiveData(rawMessage).trim();

  return redacted.length > 0 ? redacted : 'Unknown worker error.';
}

/**
 * Creates the DispatchIQ worker-process coordinator.
 *
 * Runtime failures are divided into two categories:
 *
 * - recoverable failures are logged while the runtime remains responsible for
 *   deciding whether work may continue;
 * - fatal failures indicate uncertain lifecycle or job ownership. They trigger
 *   one asynchronous controlled shutdown without blocking the runtime's own
 *   fail-safe transition.
 *
 * The job processor is initialized lazily but deterministically from the
 * persistent worker ID exposed by the runtime. Startup also initializes it
 * eagerly immediately after runtime registration. This removes any dependency
 * on timer scheduling between worker registration and processor creation.
 *
 * @param {{
 *   config?: ReturnType<typeof readWorkerConfig>,
 *   handlers?: Record<string, (job: object) => Promise<unknown>>,
 *   runtimeFactory?: typeof createWorkerRuntime,
 *   processorFactory?: typeof createJobProcessor,
 *   recoveryServiceFactory?: typeof createStaleWorkerRecoveryService,
 *   recoverySchedulerFactory?: typeof startRecoveryScheduler,
 *   databaseClient?: { $disconnect: () => Promise<void> },
 *   processRef?: Pick<NodeJS.Process, 'once' | 'removeListener'>,
 *   logger?: {
 *     info: (message: string) => void,
 *     error: (message: string) => void
 *   }
 * }} [options] Worker-process dependencies.
 * @returns {{
 *   start: () => Promise<object>,
 *   shutdown: (signal?: string) => Promise<void>,
 *   getRuntime: () => ReturnType<typeof createWorkerRuntime> | null,
 *   getRecoveryScheduler: () => ReturnType<typeof startRecoveryScheduler> | null,
 *   isStarted: () => boolean,
 *   isShuttingDown: () => boolean
 * }} Worker-process controller.
 */
export function createWorkerProcess({
  config = readWorkerConfig(),
  handlers = jobHandlers,
  runtimeFactory = createWorkerRuntime,
  processorFactory = createJobProcessor,
  recoveryServiceFactory = createStaleWorkerRecoveryService,
  recoverySchedulerFactory = startRecoveryScheduler,
  databaseClient = prisma,
  processRef = process,
  logger = defaultLogger,
} = {}) {
  let runtime = null;
  let recoveryScheduler = null;
  let processClaim = null;
  let worker = null;

  let started = false;
  let shuttingDown = false;
  let shutdownPromise = null;
  let signalHandlersRegistered = false;
  let fatalShutdownRequested = false;

  /**
   * Reports a recoverable runtime error.
   *
   * @param {unknown} error Runtime failure.
   * @returns {void}
   */
  function reportRuntimeError(error) {
    logger.error(`[DispatchIQ Worker] ${getErrorMessage(error)}`);
  }

  /**
   * Ensures that the worker-specific processor exists.
   *
   * Runtime registration occurs before the persistent worker ID is known.
   * Once registration succeeds, the ID is available through either the
   * process-level worker record or runtime.getWorkerId().
   *
   * This helper is idempotent so both eager startup initialization and the
   * delegated claim path may safely call it.
   *
   * @returns {(claim: { job: object, attempt: object }) => Promise<void>}
   * Initialized processor.
   * @throws {Error} When a persistent worker ID is unavailable or the factory
   * does not return a processor function.
   */
  function ensureProcessor() {
    if (processClaim) {
      return processClaim;
    }

    const workerId = worker?.id ?? runtime?.getWorkerId?.();

    if (typeof workerId !== 'string' || workerId.trim().length === 0) {
      throw new Error('Worker job processor cannot initialize before worker registration.');
    }

    const createdProcessor = processorFactory({
      workerId,
      handlers,
      retryBaseDelayMs: config.retryBaseDelayMs,
      retryMaxDelayMs: config.retryMaxDelayMs,
      executionTimeoutMs: config.executionTimeoutMs,
    });

    if (typeof createdProcessor !== 'function') {
      throw new Error('Worker job processor factory must return a function.');
    }

    processClaim = createdProcessor;

    return processClaim;
  }

  /**
   * Requests asynchronous process shutdown after a fatal runtime failure.
   *
   * The callback deliberately does not await `shutdown()`. The runtime invokes
   * fatal callbacks while it may still own an active poll/execution. Awaiting
   * shutdown from inside that callback would create a self-deadlock because
   * graceful shutdown waits for the same runtime activity to settle.
   *
   * @param {unknown} error Fatal runtime failure.
   * @returns {void}
   */
  function requestFatalShutdown(error) {
    logger.error(`[DispatchIQ Worker] Fatal runtime error: ${getErrorMessage(error)}`);

    if (fatalShutdownRequested || shuttingDown) {
      return;
    }

    fatalShutdownRequested = true;

    /*
     * Defer shutdown until the runtime's fatal callback has returned. This
     * lets fail-safe mode finish clearing active ownership bookkeeping before
     * shutdown waits for the runtime to settle.
     */
    queueMicrotask(() => {
      void shutdown('RUNTIME_FATAL').catch((shutdownError) => {
        logger.error(
          `[DispatchIQ Worker] Fatal shutdown failed: ${getErrorMessage(shutdownError)}`,
        );
      });
    });
  }

  /**
   * Reports meaningful stale-worker recovery activity.
   *
   * Empty recovery scans remain silent to avoid repetitive healthy-operation
   * logs.
   *
   * @param {{
   *   workersRecovered?: number,
   *   jobsRecovered?: number,
   *   failures?: Array<object>
   * }} summary Recovery summary.
   * @returns {void}
   */
  function reportRecoverySummary(summary) {
    const workersRecovered = summary?.workersRecovered ?? 0;

    const jobsRecovered = summary?.jobsRecovered ?? 0;

    const failures = summary?.failures?.length ?? 0;

    if (workersRecovered === 0 && jobsRecovered === 0 && failures === 0) {
      return;
    }

    logger.info(
      `[DispatchIQ Worker] Recovery cycle completed: ${workersRecovered} worker(s), ${jobsRecovered} job(s), ${failures} failure(s).`,
    );
  }

  /**
   * Handles operating-system termination through graceful shutdown.
   *
   * @param {string} signal Operating-system signal.
   * @returns {void}
   */
  function handleSignal(signal) {
    void shutdown(signal).catch((error) => {
      logger.error(`[DispatchIQ Worker] Graceful shutdown failed: ${getErrorMessage(error)}`);
    });
  }

  const sigintHandler = () => {
    handleSignal('SIGINT');
  };

  const sigtermHandler = () => {
    handleSignal('SIGTERM');
  };

  /**
   * Registers process signal handlers once.
   *
   * @returns {void}
   */
  function registerSignalHandlers() {
    if (signalHandlersRegistered) {
      return;
    }

    processRef.once('SIGINT', sigintHandler);

    processRef.once('SIGTERM', sigtermHandler);

    signalHandlersRegistered = true;
  }

  /**
   * Removes registered process signal handlers.
   *
   * @returns {void}
   */
  function removeSignalHandlers() {
    if (!signalHandlersRegistered) {
      return;
    }

    processRef.removeListener('SIGINT', sigintHandler);

    processRef.removeListener('SIGTERM', sigtermHandler);

    signalHandlersRegistered = false;
  }

  /**
   * Best-effort cleanup when startup fails after partially initializing
   * process resources.
   *
   * @returns {Promise<void>}
   */
  async function rollbackStartup() {
    if (recoveryScheduler) {
      try {
        await recoveryScheduler.stop();
      } catch {
        // Preserve the original startup failure.
      }
    }

    if (runtime) {
      try {
        await runtime.stop();
      } catch {
        // Preserve the original startup failure.
      }
    }

    removeSignalHandlers();

    recoveryScheduler = null;
    runtime = null;
    processClaim = null;
    worker = null;
    started = false;
  }

  /**
   * Starts the complete worker process.
   *
   * Startup sequence:
   *
   * 1. Construct the runtime with recoverable and fatal error callbacks.
   * 2. Register/start the persistent worker runtime.
   * 3. Initialize the worker-specific processor from the registered worker ID.
   * 4. Construct stale-worker recovery.
   * 5. Start automatic recovery scheduling.
   * 6. Register operating-system signal handlers.
   *
   * @returns {Promise<object>} Registered worker instance.
   */
  async function start() {
    if (started && worker) {
      return worker;
    }

    if (shuttingDown) {
      throw new Error('Worker process cannot start while shutting down.');
    }

    runtime = runtimeFactory({
      hostname: config.hostname,
      pollIntervalMs: config.pollIntervalMs,
      heartbeatIntervalMs: config.heartbeatIntervalMs,

      /*
       * The delegate can initialize the processor itself if a claim arrives
       * immediately after registration. runtime.getWorkerId() already exposes
       * the registered ID at that point, so claim processing never depends on
       * an external timer ordering assumption.
       */
      processClaim: async (claim) => {
        const processor = ensureProcessor();

        await processor(claim);
      },

      onError: reportRuntimeError,

      /*
       * Fatal runtime errors must quarantine the worker and trigger controlled
       * process shutdown rather than merely being logged.
       */
      onFatalError: requestFatalShutdown,
    });

    try {
      worker = await runtime.start();

      /*
       * Eager initialization catches processor configuration problems during
       * startup while `ensureProcessor()` in the delegate remains a defensive
       * race-free fallback.
       */
      ensureProcessor();

      const recoveryService = recoveryServiceFactory({
        staleAfterMs: config.staleAfterMs,

        retryBaseDelayMs: config.retryBaseDelayMs,

        retryMaxDelayMs: config.retryMaxDelayMs,

        staleWorkerLimit: config.recoveryBatchLimit,
      });

      recoveryScheduler = recoverySchedulerFactory({
        intervalMs: config.recoveryIntervalMs,

        recoverAllWorkers: recoveryService.recoverAllWorkers,

        onError: reportRuntimeError,

        onRecovery: reportRecoverySummary,
      });

      registerSignalHandlers();

      started = true;

      logger.info(`[DispatchIQ Worker] Online as ${worker.id} on ${config.hostname}.`);

      return worker;
    } catch (error) {
      await rollbackStartup();

      throw error;
    }
  }

  /**
   * Gracefully shuts down the worker process.
   *
   * Shutdown ordering matters:
   *
   * 1. Stop stale-worker recovery.
   * 2. Stop worker polling/heartbeat activity and settle runtime-owned work.
   * 3. Disconnect Prisma after all database-using components have stopped.
   *
   * The runtime is stopped whenever it exists, even if process startup did not
   * reach the final `started` flag. This allows partially initialized worker
   * state and fatal-runtime startup paths to be cleaned up correctly.
   *
   * Concurrent shutdown requests share one promise.
   *
   * @param {string} [signal='MANUAL'] Shutdown source.
   * @returns {Promise<void>}
   */
  function shutdown(signal = 'MANUAL') {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    shutdownPromise = (async () => {
      shuttingDown = true;

      removeSignalHandlers();

      logger.info(`[DispatchIQ Worker] Shutdown requested by ${signal}.`);

      let shutdownError = null;

      if (recoveryScheduler) {
        try {
          await recoveryScheduler.stop();
        } catch (error) {
          shutdownError ??= error;
        }
      }

      if (runtime) {
        try {
          await runtime.stop();
        } catch (error) {
          shutdownError ??= error;
        }
      }

      try {
        await databaseClient.$disconnect();
      } catch (error) {
        shutdownError ??= error;
      }

      started = false;

      if (shutdownError) {
        throw shutdownError;
      }

      logger.info('[DispatchIQ Worker] Shutdown complete.');
    })();

    return shutdownPromise;
  }

  return {
    start,
    shutdown,

    getRuntime: () => runtime,

    getRecoveryScheduler: () => recoveryScheduler,

    isStarted: () => started,

    isShuttingDown: () => shuttingDown,
  };
}

/**
 * Starts the production worker process.
 *
 * Fatal startup failures set the process exit code after attempting to
 * disconnect Prisma.
 *
 * @returns {Promise<void>}
 */
export async function main() {
  const workerProcess = createWorkerProcess();

  try {
    await workerProcess.start();
  } catch (error) {
    defaultLogger.error(`[DispatchIQ Worker] Startup failed: ${getErrorMessage(error)}`);

    try {
      await prisma.$disconnect();
    } catch {
      // Preserve the original startup failure.
    }

    process.exitCode = 1;
  }
}

const isDirectExecution =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectExecution) {
  await main();
}
