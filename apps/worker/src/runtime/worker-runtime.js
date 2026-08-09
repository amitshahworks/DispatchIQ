/**
 * @file worker-runtime.js
 * @description Coordinates the lifecycle of a DispatchIQ worker process.
 *
 * The runtime registers a worker instance, starts heartbeat persistence,
 * polls PostgreSQL for claimable jobs, tracks ONLINE/BUSY lifecycle state,
 * delegates claimed-job execution to a processor, and performs graceful
 * shutdown without accepting new work.
 *
 * Claim ownership is treated as a strict reliability boundary. Once a job has
 * been successfully claimed, the runtime must either allow the processor to
 * reconcile that claim or enter fail-safe mode. A claimed job is never
 * silently abandoned because shutdown begins or because a subsequent worker
 * lifecycle operation fails.
 */

import { claimNextJob } from '../jobs/worker.repository.js';
import {
  setWorkerAvailable,
  setWorkerBusy,
  startWorkerInstance,
  stopWorkerInstance,
} from '../worker-instance/worker-instance.service.js';
import { startHeartbeat } from './heartbeat.js';

/**
 * Creates a worker runtime coordinator.
 *
 * Error handling is intentionally divided into two categories:
 *
 * - `onError` receives failures that occur before job ownership is acquired,
 *   such as a polling query failure. The worker may continue operating.
 *
 * - `onFatalError` receives failures that occur after a claim has been
 *   acquired or when worker lifecycle integrity becomes uncertain. The runtime
 *   immediately enters fail-safe mode, stops polling and heartbeats, and
 *   refuses new work so stale-worker recovery can eventually reconcile the
 *   persistent worker and any locked jobs.
 *
 * @param {{
 *   hostname: string,
 *   pollIntervalMs: number,
 *   heartbeatIntervalMs: number,
 *   processClaim: (claim: { job: object, attempt: object }) => Promise<void>,
 *   onError?: (error: unknown) => void | Promise<void>,
 *   onFatalError?: (error: unknown) => void | Promise<void>,
 *   now?: () => Date,
 *   setIntervalFn?: typeof setInterval,
 *   clearIntervalFn?: typeof clearInterval
 * }} options Worker runtime configuration.
 * @returns {{
 *   start: () => Promise<object>,
 *   pollNow: () => Promise<void>,
 *   stop: () => Promise<void>,
 *   isRunning: () => boolean,
 *   isStopping: () => boolean,
 *   isFaulted: () => boolean,
 *   getWorkerId: () => string | null
 * }} Worker runtime controller.
 */
export function createWorkerRuntime({
  hostname,
  pollIntervalMs,
  heartbeatIntervalMs,
  processClaim,
  onError = () => {},
  onFatalError = () => {},
  now = () => new Date(),
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
}) {
  if (typeof hostname !== 'string' || hostname.trim().length === 0) {
    throw new Error('Worker runtime requires a valid hostname.');
  }

  if (!Number.isInteger(pollIntervalMs) || pollIntervalMs <= 0) {
    throw new Error('Worker pollIntervalMs must be a positive integer.');
  }

  if (!Number.isInteger(heartbeatIntervalMs) || heartbeatIntervalMs <= 0) {
    throw new Error('Worker heartbeatIntervalMs must be a positive integer.');
  }

  if (typeof processClaim !== 'function') {
    throw new Error('Worker runtime requires a processClaim function.');
  }

  if (typeof onError !== 'function') {
    throw new Error('Worker runtime onError must be a function.');
  }

  if (typeof onFatalError !== 'function') {
    throw new Error('Worker runtime onFatalError must be a function.');
  }

  let worker = null;
  let pollingTimer = null;
  let heartbeat = null;

  let started = false;
  let stopping = false;
  let stopped = false;
  let faulted = false;

  let activePoll = null;
  let activeExecution = null;

  /**
   * Reports a recoverable runtime error.
   *
   * Error-reporting failures are intentionally swallowed so a telemetry or
   * logging failure cannot destabilize the polling loop.
   *
   * @param {unknown} error Runtime error.
   * @returns {Promise<void>}
   */
  async function reportError(error) {
    try {
      await onError(error);
    } catch {
      // Recoverable error reporting must never destabilize the runtime.
    }
  }

  /**
   * Reports a fatal runtime error.
   *
   * Fatal reporting is best-effort for the same reason as normal error
   * reporting: failure to emit telemetry must not alter ownership semantics.
   *
   * @param {unknown} error Fatal runtime error.
   * @returns {Promise<void>}
   */
  async function reportFatalError(error) {
    try {
      await onFatalError(error);
    } catch {
      // Fatal error reporting must never replace the original failure.
    }
  }

  /**
   * Stops future polling immediately.
   *
   * @returns {void}
   */
  function stopPolling() {
    if (pollingTimer === null) {
      return;
    }

    clearIntervalFn(pollingTimer);
    pollingTimer = null;
  }

  /**
   * Stops heartbeat persistence without finalizing the persistent worker row.
   *
   * Once runtime integrity is uncertain, heartbeat activity must stop so the
   * worker eventually becomes stale and the recovery subsystem can reconcile
   * both the worker row and any jobs still locked to it.
   *
   * @returns {Promise<void>}
   */
  async function stopHeartbeatForFailSafe() {
    if (!heartbeat) {
      return;
    }

    const currentHeartbeat = heartbeat;
    heartbeat = null;

    try {
      await currentHeartbeat.stop();
    } catch (error) {
      await reportError(error);
    }
  }

  /**
   * Quarantines the runtime after ownership or lifecycle integrity becomes
   * uncertain.
   *
   * Fail-safe mode:
   *
   * - prevents additional polling;
   * - stops heartbeats;
   * - prevents the worker from returning to ONLINE;
   * - leaves the persistent worker state untouched so stale-worker recovery
   *   can detect and reconcile it later.
   *
   * @param {unknown} error Failure that caused integrity uncertainty.
   * @returns {Promise<void>}
   */
  async function enterFailSafe(error) {
    if (faulted || stopped) {
      return;
    }

    faulted = true;

    stopPolling();

    await stopHeartbeatForFailSafe();
    await reportFatalError(error);
  }

  /**
   * Executes one polling cycle.
   *
   * Poll failures before a claim is acquired are recoverable. Once
   * `claimNextJob()` returns a claim, however, persistent ownership already
   * exists and the claim must never be silently discarded.
   *
   * @returns {Promise<void>}
   */
  async function pollNow() {
    if (!started || stopping || stopped || faulted || !worker || activePoll) {
      return;
    }

    activePoll = (async () => {
      let claim;

      try {
        claim = await claimNextJob({
          workerId: worker.id,
          claimedAt: now(),
        });
      } catch (error) {
        /*
         * No claim was acquired, so no persistent ownership needs
         * reconciliation. This failure is safe to report and retry during a
         * later polling cycle.
         */
        await reportError(error);
        return;
      }

      if (!claim) {
        return;
      }

      /*
       * Do not check `stopping` here.
       *
       * A successful claim has already moved the job to PROCESSING and bound
       * it to this worker. If shutdown began while the claim transaction was
       * in flight, the runtime still owns responsibility for reconciling the
       * returned claim before shutdown may complete.
       */

      try {
        await setWorkerBusy({
          workerId: worker.id,
          busyAt: now(),
        });
      } catch (error) {
        /*
         * The job is already persistently claimed, but the worker lifecycle
         * could not move to BUSY. Executing the job under uncertain lifecycle
         * state would make ownership harder to reason about, so quarantine the
         * worker and allow stale recovery to reconcile the claim.
         */
        await enterFailSafe(error);
        return;
      }

      activeExecution = (async () => {
        let claimReconciled = false;

        try {
          /*
           * A resolved processor call means it successfully persisted one of
           * the supported job outcomes: COMPLETED, RETRYING, or DEAD_LETTER.
           *
           * Normal handler failures are therefore not runtime failures; they
           * are already represented in job state by the processor.
           */
          await processClaim(claim);

          claimReconciled = true;
        } catch (error) {
          /*
           * Processor rejection means the runtime cannot prove that the claim
           * reached a safe persisted outcome. This includes persistence,
           * ownership, invariant, and worker-configuration failures.
           */
          await enterFailSafe(error);
        } finally {
          activeExecution = null;

          /*
           * Returning BUSY → ONLINE is safe only after the processor confirms
           * that the claim was reconciled and while normal operation remains
           * active.
           */
          if (claimReconciled && !stopping && !stopped && !faulted) {
            try {
              await setWorkerAvailable({
                workerId: worker.id,
                onlineAt: now(),
              });
            } catch (error) {
              /*
               * The job itself is already reconciled, but worker lifecycle
               * state is now uncertain. Stop further work and allow stale
               * recovery to normalize the worker record.
               */
              await enterFailSafe(error);
            }
          }
        }
      })();

      await activeExecution;
    })();

    try {
      await activePoll;
    } finally {
      activePoll = null;
    }
  }

  /**
   * Starts worker registration, heartbeat persistence, and polling.
   *
   * Calling start more than once returns the existing worker record without
   * registering a duplicate process.
   *
   * @returns {Promise<object>} Registered ONLINE worker instance.
   */
  async function start() {
    if (started && worker) {
      return worker;
    }

    if (stopping || stopped) {
      throw new Error('A stopped worker runtime cannot be started again.');
    }

    const startedAt = now();

    worker = await startWorkerInstance({
      hostname: hostname.trim(),
      startedAt,
      onlineAt: startedAt,
    });

    heartbeat = startHeartbeat({
      workerId: worker.id,
      intervalMs: heartbeatIntervalMs,
      now,
      setIntervalFn,
      clearIntervalFn,

      /*
       * A heartbeat failure means persistent worker lifecycle integrity can no
       * longer be trusted. Quarantine rather than continuing to claim jobs.
       */
      onError: enterFailSafe,
    });

    pollingTimer = setIntervalFn(() => {
      void pollNow();
    }, pollIntervalMs);

    started = true;

    return worker;
  }

  /**
   * Gracefully stops the worker runtime.
   *
   * Healthy shutdown:
   *
   * - stops new polling;
   * - stops heartbeat activity;
   * - waits for in-flight ownership to settle;
   * - persists STOPPING → OFFLINE.
   *
   * Faulted shutdown intentionally does not mark the persistent worker
   * OFFLINE. Fail-safe mode has already stopped heartbeats, and leaving the
   * row in its last active state allows stale-worker recovery to identify and
   * reconcile uncertain ownership.
   *
   * Calling stop repeatedly is safe.
   *
   * @returns {Promise<void>}
   */
  async function stop() {
    if (stopped) {
      return;
    }

    if (!started || !worker) {
      stopped = true;
      return;
    }

    stopping = true;

    stopPolling();

    if (heartbeat) {
      const currentHeartbeat = heartbeat;
      heartbeat = null;

      await currentHeartbeat.stop();
    }

    if (activePoll) {
      await activePoll;
    } else if (activeExecution) {
      await activeExecution;
    }

    /*
     * Never finalize a faulted worker as OFFLINE here. Its stale active row is
     * intentionally preserved for recovery because job ownership may still be
     * uncertain.
     */
    if (!faulted) {
      const stoppedAt = now();

      await stopWorkerInstance({
        workerId: worker.id,
        stoppingAt: stoppedAt,
        stoppedAt,
      });
    }

    stopped = true;
    started = false;
  }

  /**
   * Reports whether the runtime is healthy and accepting polling work.
   *
   * @returns {boolean}
   */
  function isRunning() {
    return started && !stopping && !stopped && !faulted;
  }

  /**
   * Reports whether graceful shutdown has started.
   *
   * @returns {boolean}
   */
  function isStopping() {
    return stopping && !stopped;
  }

  /**
   * Reports whether the runtime has entered fail-safe mode.
   *
   * @returns {boolean}
   */
  function isFaulted() {
    return faulted;
  }

  /**
   * Returns the persistent worker identifier after startup.
   *
   * @returns {string | null}
   */
  function getWorkerId() {
    return worker?.id ?? null;
  }

  return {
    start,
    pollNow,
    stop,
    isRunning,
    isStopping,
    isFaulted,
    getWorkerId,
  };
}
