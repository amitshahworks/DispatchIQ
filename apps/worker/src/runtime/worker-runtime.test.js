/**
 * @file worker-runtime.test.js
 * @description Unit tests for the DispatchIQ worker runtime coordinator.
 *
 * These tests verify worker startup, polling, claim ownership, lifecycle
 * transitions, overlapping-poll prevention, fail-safe behavior, heartbeat
 * failure handling, and graceful shutdown.
 *
 * Reliability invariant:
 *
 * Once a claim has been successfully acquired, the runtime must never silently
 * abandon it. Any failure that makes persistent ownership uncertain places the
 * runtime into fail-safe mode so no additional work is claimed and stale-worker
 * recovery can reconcile the worker and locked jobs.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const claimNextJobMock = vi.fn();

const startWorkerInstanceMock = vi.fn();
const setWorkerBusyMock = vi.fn();
const setWorkerAvailableMock = vi.fn();
const stopWorkerInstanceMock = vi.fn();

const startHeartbeatMock = vi.fn();
const heartbeatStopMock = vi.fn();

vi.mock('../jobs/worker.repository.js', () => ({
  claimNextJob: claimNextJobMock,
}));

vi.mock('../worker-instance/worker-instance.service.js', () => ({
  startWorkerInstance: startWorkerInstanceMock,
  setWorkerBusy: setWorkerBusyMock,
  setWorkerAvailable: setWorkerAvailableMock,
  stopWorkerInstance: stopWorkerInstanceMock,
}));

vi.mock('./heartbeat.js', () => ({
  startHeartbeat: startHeartbeatMock,
}));

const { createWorkerRuntime } = await import('./worker-runtime.js');

/**
 * Creates a representative claimed job.
 *
 * @returns {{
 *   job: {
 *     id: string,
 *     type: string
 *   },
 *   attempt: {
 *     id: string
 *   }
 * }} Claimed job fixture.
 */
function createClaim() {
  return {
    job: {
      id: 'job-123',
      type: 'EMAIL',
    },

    attempt: {
      id: 'attempt-123',
    },
  };
}

/**
 * Creates a runtime using deterministic timestamps and timer mocks.
 *
 * @param {Partial<Parameters<typeof createWorkerRuntime>[0]>} overrides
 * Runtime overrides.
 * @returns {{
 *   runtime: ReturnType<typeof createWorkerRuntime>,
 *   setIntervalMock: ReturnType<typeof vi.fn>,
 *   clearIntervalMock: ReturnType<typeof vi.fn>,
 *   now: ReturnType<typeof vi.fn>,
 *   processClaim: ReturnType<typeof vi.fn>,
 *   onError: ReturnType<typeof vi.fn>,
 *   onFatalError: ReturnType<typeof vi.fn>
 * }} Runtime test fixture.
 */
function createRuntime(overrides = {}) {
  const currentTime = new Date('2026-08-06T10:00:00.000Z');

  const now = vi.fn(() => currentTime);

  const setIntervalMock = vi.fn(() => 'timer-123');

  const clearIntervalMock = vi.fn();

  const processClaim = overrides.processClaim ?? vi.fn().mockResolvedValue(undefined);

  const onError = overrides.onError ?? vi.fn();

  const onFatalError = overrides.onFatalError ?? vi.fn();

  const runtime = createWorkerRuntime({
    hostname: 'dispatchiq-worker-01',
    pollIntervalMs: 1_000,
    heartbeatIntervalMs: 10_000,
    processClaim,
    onError,
    onFatalError,
    now,
    setIntervalFn: setIntervalMock,
    clearIntervalFn: clearIntervalMock,
    ...overrides,
  });

  return {
    runtime,
    setIntervalMock,
    clearIntervalMock,
    now,
    processClaim,
    onError,
    onFatalError,
  };
}

describe('worker runtime', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    startWorkerInstanceMock.mockResolvedValue({
      id: 'worker-123',
      hostname: 'dispatchiq-worker-01',
      status: 'ONLINE',
    });

    startHeartbeatMock.mockReturnValue({
      stop: heartbeatStopMock,
      runNow: vi.fn(),
      isRunning: vi.fn(() => true),
    });

    heartbeatStopMock.mockResolvedValue(undefined);

    setWorkerBusyMock.mockResolvedValue(undefined);

    setWorkerAvailableMock.mockResolvedValue(undefined);

    stopWorkerInstanceMock.mockResolvedValue(undefined);
  });

  describe('start', () => {
    it('registers a worker and starts heartbeat and polling', async () => {
      const { runtime, setIntervalMock, now } = createRuntime();

      const worker = await runtime.start();

      expect(startWorkerInstanceMock).toHaveBeenCalledWith({
        hostname: 'dispatchiq-worker-01',
        startedAt: now.mock.results[0].value,
        onlineAt: now.mock.results[0].value,
      });

      expect(startHeartbeatMock).toHaveBeenCalledWith({
        workerId: 'worker-123',
        intervalMs: 10_000,
        now,
        setIntervalFn: setIntervalMock,
        clearIntervalFn: expect.any(Function),
        onError: expect.any(Function),
      });

      expect(setIntervalMock).toHaveBeenCalledTimes(1);

      expect(setIntervalMock).toHaveBeenCalledWith(expect.any(Function), 1_000);

      expect(worker).toMatchObject({
        id: 'worker-123',
        status: 'ONLINE',
      });

      expect(runtime.getWorkerId()).toBe('worker-123');

      expect(runtime.isRunning()).toBe(true);

      expect(runtime.isFaulted()).toBe(false);
    });

    it('does not register the same runtime more than once', async () => {
      const { runtime } = createRuntime();

      const firstWorker = await runtime.start();

      const secondWorker = await runtime.start();

      expect(startWorkerInstanceMock).toHaveBeenCalledOnce();

      expect(secondWorker).toBe(firstWorker);
    });
  });

  describe('pollNow', () => {
    it('does nothing before the runtime starts', async () => {
      const processClaim = vi.fn();

      const { runtime } = createRuntime({
        processClaim,
      });

      await runtime.pollNow();

      expect(claimNextJobMock).not.toHaveBeenCalled();

      expect(processClaim).not.toHaveBeenCalled();
    });

    it('does nothing when no claimable job exists', async () => {
      claimNextJobMock.mockResolvedValue(null);

      const processClaim = vi.fn();

      const { runtime } = createRuntime({
        processClaim,
      });

      await runtime.start();
      await runtime.pollNow();

      expect(claimNextJobMock).toHaveBeenCalledWith({
        workerId: 'worker-123',
        claimedAt: expect.any(Date),
      });

      expect(setWorkerBusyMock).not.toHaveBeenCalled();

      expect(processClaim).not.toHaveBeenCalled();
    });

    it('processes a reconciled claim through BUSY and ONLINE states', async () => {
      const claim = createClaim();

      claimNextJobMock.mockResolvedValue(claim);

      const processClaim = vi.fn().mockResolvedValue(undefined);

      const { runtime } = createRuntime({
        processClaim,
      });

      await runtime.start();
      await runtime.pollNow();

      expect(setWorkerBusyMock).toHaveBeenCalledWith({
        workerId: 'worker-123',
        busyAt: expect.any(Date),
      });

      expect(processClaim).toHaveBeenCalledOnce();

      expect(processClaim).toHaveBeenCalledWith(claim);

      expect(setWorkerAvailableMock).toHaveBeenCalledWith({
        workerId: 'worker-123',
        onlineAt: expect.any(Date),
      });

      expect(runtime.isRunning()).toBe(true);

      expect(runtime.isFaulted()).toBe(false);
    });

    it('prevents overlapping polling cycles', async () => {
      let resolveClaim;

      claimNextJobMock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveClaim = resolve;
          }),
      );

      const { runtime } = createRuntime();

      await runtime.start();

      const firstPoll = runtime.pollNow();

      await runtime.pollNow();

      expect(claimNextJobMock).toHaveBeenCalledOnce();

      resolveClaim(null);

      await firstPoll;
    });

    it('reports claim failures as recoverable and keeps the runtime healthy', async () => {
      const error = new Error('Database unavailable.');

      claimNextJobMock.mockRejectedValue(error);

      const onError = vi.fn();

      const { runtime } = createRuntime({
        onError,
      });

      await runtime.start();

      await expect(runtime.pollNow()).resolves.toBeUndefined();

      expect(onError).toHaveBeenCalledWith(error);

      expect(runtime.isRunning()).toBe(true);

      expect(runtime.isFaulted()).toBe(false);

      expect(setWorkerBusyMock).not.toHaveBeenCalled();
    });

    it('enters fail-safe mode when BUSY transition fails after a claim', async () => {
      const claim = createClaim();

      const error = new Error('Worker could not transition to BUSY.');

      claimNextJobMock.mockResolvedValue(claim);

      setWorkerBusyMock.mockRejectedValue(error);

      const processClaim = vi.fn();
      const onFatalError = vi.fn();

      const { runtime, clearIntervalMock } = createRuntime({
        processClaim,
        onFatalError,
      });

      await runtime.start();
      await runtime.pollNow();

      expect(processClaim).not.toHaveBeenCalled();

      expect(onFatalError).toHaveBeenCalledWith(error);

      expect(setWorkerAvailableMock).not.toHaveBeenCalled();

      expect(heartbeatStopMock).toHaveBeenCalledOnce();

      expect(clearIntervalMock).toHaveBeenCalledWith('timer-123');

      expect(runtime.isFaulted()).toBe(true);

      expect(runtime.isRunning()).toBe(false);
    });

    it('enters fail-safe mode when claim processing rejects', async () => {
      const claim = createClaim();

      const error = new Error('Claim outcome could not be persisted.');

      claimNextJobMock.mockResolvedValue(claim);

      const processClaim = vi.fn().mockRejectedValue(error);

      const onFatalError = vi.fn();

      const { runtime } = createRuntime({
        processClaim,
        onFatalError,
      });

      await runtime.start();
      await runtime.pollNow();

      expect(processClaim).toHaveBeenCalledWith(claim);

      expect(onFatalError).toHaveBeenCalledWith(error);

      expect(setWorkerAvailableMock).not.toHaveBeenCalled();

      expect(heartbeatStopMock).toHaveBeenCalledOnce();

      expect(runtime.isFaulted()).toBe(true);

      expect(runtime.isRunning()).toBe(false);
    });

    it('enters fail-safe mode when ONLINE restoration fails after a reconciled claim', async () => {
      const claim = createClaim();

      const error = new Error('Worker could not return ONLINE.');

      claimNextJobMock.mockResolvedValue(claim);

      setWorkerAvailableMock.mockRejectedValue(error);

      const onFatalError = vi.fn();

      const { runtime } = createRuntime({
        onFatalError,
      });

      await runtime.start();
      await runtime.pollNow();

      expect(onFatalError).toHaveBeenCalledWith(error);

      expect(runtime.isFaulted()).toBe(true);

      expect(runtime.isRunning()).toBe(false);

      expect(heartbeatStopMock).toHaveBeenCalledOnce();
    });

    it('does not accept additional work after entering fail-safe mode', async () => {
      claimNextJobMock.mockResolvedValue(createClaim());

      setWorkerBusyMock.mockRejectedValue(new Error('BUSY transition failed.'));

      const { runtime } = createRuntime();

      await runtime.start();
      await runtime.pollNow();

      claimNextJobMock.mockClear();

      await runtime.pollNow();

      expect(claimNextJobMock).not.toHaveBeenCalled();
    });

    it('enters fail-safe mode when heartbeat persistence fails', async () => {
      const onFatalError = vi.fn();

      const { runtime } = createRuntime({
        onFatalError,
      });

      await runtime.start();

      const heartbeatOptions = startHeartbeatMock.mock.calls[0][0];

      const heartbeatError = new Error('Heartbeat failed.');

      await heartbeatOptions.onError(heartbeatError);

      expect(onFatalError).toHaveBeenCalledWith(heartbeatError);

      expect(runtime.isFaulted()).toBe(true);

      expect(runtime.isRunning()).toBe(false);

      expect(heartbeatStopMock).toHaveBeenCalledOnce();
    });
  });

  describe('stop', () => {
    it('stops polling and heartbeat before marking a healthy worker offline', async () => {
      const { runtime, clearIntervalMock } = createRuntime();

      await runtime.start();
      await runtime.stop();

      expect(clearIntervalMock).toHaveBeenCalledWith('timer-123');

      expect(heartbeatStopMock).toHaveBeenCalledOnce();

      expect(stopWorkerInstanceMock).toHaveBeenCalledWith({
        workerId: 'worker-123',
        stoppingAt: expect.any(Date),
        stoppedAt: expect.any(Date),
      });

      expect(runtime.isRunning()).toBe(false);

      expect(runtime.isStopping()).toBe(false);
    });

    it('waits for active job processing before completing shutdown', async () => {
      let resolveProcessing;
      let shutdownResolved = false;

      claimNextJobMock.mockResolvedValue(createClaim());

      const processClaim = vi.fn(
        () =>
          new Promise((resolve) => {
            resolveProcessing = resolve;
          }),
      );

      const { runtime } = createRuntime({
        processClaim,
      });

      await runtime.start();

      const polling = runtime.pollNow();

      await vi.waitFor(() => {
        expect(processClaim).toHaveBeenCalledOnce();
      });

      const shutdown = runtime.stop().then(() => {
        shutdownResolved = true;
      });

      await Promise.resolve();

      expect(runtime.isStopping()).toBe(true);

      expect(shutdownResolved).toBe(false);

      resolveProcessing();

      await polling;
      await shutdown;

      expect(setWorkerAvailableMock).not.toHaveBeenCalled();

      expect(stopWorkerInstanceMock).toHaveBeenCalledOnce();

      expect(shutdownResolved).toBe(true);
    });

    it('processes a claim that completes while shutdown begins during the claim transaction', async () => {
      let resolveClaim;

      const claim = createClaim();

      claimNextJobMock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveClaim = resolve;
          }),
      );

      const processClaim = vi.fn().mockResolvedValue(undefined);

      const { runtime } = createRuntime({
        processClaim,
      });

      await runtime.start();

      const polling = runtime.pollNow();

      await vi.waitFor(() => {
        expect(claimNextJobMock).toHaveBeenCalledOnce();
      });

      const shutdown = runtime.stop();

      expect(runtime.isStopping()).toBe(true);

      /*
       * The claim transaction finishes after shutdown begins. Persistent
       * ownership now exists and must still be reconciled.
       */
      resolveClaim(claim);

      await polling;
      await shutdown;

      expect(setWorkerBusyMock).toHaveBeenCalledOnce();

      expect(processClaim).toHaveBeenCalledWith(claim);

      expect(setWorkerAvailableMock).not.toHaveBeenCalled();

      expect(stopWorkerInstanceMock).toHaveBeenCalledOnce();
    });

    it('does not finalize a faulted worker as OFFLINE so stale recovery can reconcile ownership', async () => {
      claimNextJobMock.mockResolvedValue(createClaim());

      setWorkerBusyMock.mockRejectedValue(new Error('Worker lifecycle unavailable.'));

      const { runtime } = createRuntime();

      await runtime.start();
      await runtime.pollNow();

      expect(runtime.isFaulted()).toBe(true);

      await runtime.stop();

      expect(stopWorkerInstanceMock).not.toHaveBeenCalled();

      expect(runtime.isRunning()).toBe(false);

      expect(runtime.isStopping()).toBe(false);
    });

    it('supports idempotent shutdown', async () => {
      const { runtime } = createRuntime();

      await runtime.start();
      await runtime.stop();
      await runtime.stop();

      expect(heartbeatStopMock).toHaveBeenCalledOnce();

      expect(stopWorkerInstanceMock).toHaveBeenCalledOnce();
    });

    it('can stop safely before startup', async () => {
      const { runtime } = createRuntime();

      await expect(runtime.stop()).resolves.toBeUndefined();

      expect(stopWorkerInstanceMock).not.toHaveBeenCalled();

      expect(runtime.isRunning()).toBe(false);
    });

    it('does not allow restart after shutdown', async () => {
      const { runtime } = createRuntime();

      await runtime.start();
      await runtime.stop();

      await expect(runtime.start()).rejects.toThrow(
        'A stopped worker runtime cannot be started again.',
      );
    });
  });

  describe('configuration validation', () => {
    it('rejects an empty hostname', () => {
      expect(() =>
        createWorkerRuntime({
          hostname: '   ',
          pollIntervalMs: 1_000,
          heartbeatIntervalMs: 10_000,
          processClaim: vi.fn(),
        }),
      ).toThrow('Worker runtime requires a valid hostname.');
    });

    it.each([0, -1, 1.5, Number.NaN])('rejects invalid polling interval %s', (pollIntervalMs) => {
      expect(() =>
        createWorkerRuntime({
          hostname: 'worker-01',
          pollIntervalMs,
          heartbeatIntervalMs: 10_000,
          processClaim: vi.fn(),
        }),
      ).toThrow('Worker pollIntervalMs must be a positive integer.');
    });

    it.each([0, -1, 1.5, Number.NaN])(
      'rejects invalid heartbeat interval %s',
      (heartbeatIntervalMs) => {
        expect(() =>
          createWorkerRuntime({
            hostname: 'worker-01',
            pollIntervalMs: 1_000,
            heartbeatIntervalMs,
            processClaim: vi.fn(),
          }),
        ).toThrow('Worker heartbeatIntervalMs must be a positive integer.');
      },
    );

    it('rejects a missing claim processor', () => {
      expect(() =>
        createWorkerRuntime({
          hostname: 'worker-01',
          pollIntervalMs: 1_000,
          heartbeatIntervalMs: 10_000,
        }),
      ).toThrow('Worker runtime requires a processClaim function.');
    });

    it('rejects a non-function recoverable error callback', () => {
      expect(() =>
        createWorkerRuntime({
          hostname: 'worker-01',
          pollIntervalMs: 1_000,
          heartbeatIntervalMs: 10_000,
          processClaim: vi.fn(),
          onError: 'invalid',
        }),
      ).toThrow('Worker runtime onError must be a function.');
    });

    it('rejects a non-function fatal error callback', () => {
      expect(() =>
        createWorkerRuntime({
          hostname: 'worker-01',
          pollIntervalMs: 1_000,
          heartbeatIntervalMs: 10_000,
          processClaim: vi.fn(),
          onFatalError: 'invalid',
        }),
      ).toThrow('Worker runtime onFatalError must be a function.');
    });
  });
});
