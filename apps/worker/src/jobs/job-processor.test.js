/**
 * @file job-processor.test.js
 * @description Unit tests for DispatchIQ claimed-job execution and lifecycle
 * reconciliation.
 *
 * The suite verifies the critical distinction between:
 *
 * - normal job-handler failures, which are persisted as RETRYING or
 *   DEAD_LETTER outcomes; and
 * - persistence, ownership, configuration, or invariant failures, which must
 *   reject so the worker runtime can enter fail-safe mode.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const completeClaimedJobMock = vi.fn();
const releaseJobForRetryMock = vi.fn();
const moveJobToDeadLetterMock = vi.fn();

vi.mock('./worker.repository.js', () => ({
  completeClaimedJob: completeClaimedJobMock,

  releaseJobForRetry: releaseJobForRetryMock,

  moveJobToDeadLetter: moveJobToDeadLetterMock,
}));

const { calculateRetryDelayMs, createJobProcessor, normalizeExecutionError, redactSensitiveData } =
  await import('./job-processor.js');

/**
 * Creates a valid claimed-job fixture.
 *
 * @param {Partial<{
 *   job: object,
 *   attempt: object
 * }>} overrides Claim overrides.
 * @returns {{ job: object, attempt: object }} Claim fixture.
 */
function createClaim(overrides = {}) {
  return {
    job: {
      id: 'job-123',
      type: 'EMAIL',

      payload: {
        to: 'amit@example.com',
      },

      attemptCount: 1,
      maxAttempts: 3,

      ...overrides.job,
    },

    attempt: {
      id: 'attempt-123',

      ...overrides.attempt,
    },
  };
}

/**
 * Creates a deterministic sequence-based clock.
 *
 * @param {...Date} dates Dates returned in invocation order.
 * @returns {ReturnType<typeof vi.fn>} Clock function.
 */
function createClock(...dates) {
  return vi.fn(() => dates.shift());
}

describe('job processor', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    completeClaimedJobMock.mockResolvedValue({
      id: 'job-123',
      status: 'COMPLETED',
    });

    releaseJobForRetryMock.mockResolvedValue({
      id: 'job-123',
      status: 'RETRYING',
    });

    moveJobToDeadLetterMock.mockResolvedValue({
      id: 'job-123',
      status: 'DEAD_LETTER',
    });
  });

  describe('successful execution', () => {
    it('runs the matching handler and persists completion', async () => {
      const startedAt = new Date('2026-08-06T10:00:00.000Z');

      const completedAt = new Date('2026-08-06T10:00:02.500Z');

      const emailHandler = vi.fn().mockResolvedValue(undefined);

      const processClaim = createJobProcessor({
        workerId: 'worker-123',

        handlers: {
          EMAIL: emailHandler,
        },

        now: createClock(startedAt, completedAt),
      });

      const claim = createClaim();

      await expect(processClaim(claim)).resolves.toBeUndefined();

      expect(emailHandler).toHaveBeenCalledOnce();

      expect(emailHandler).toHaveBeenCalledWith(claim.job, {
        signal: expect.any(AbortSignal),
      });

      expect(completeClaimedJobMock).toHaveBeenCalledWith({
        jobId: claim.job.id,
        workerId: 'worker-123',
        attemptId: claim.attempt.id,
        completedAt,
        durationMs: 2_500,
      });

      expect(releaseJobForRetryMock).not.toHaveBeenCalled();

      expect(moveJobToDeadLetterMock).not.toHaveBeenCalled();
    });

    it('never persists a negative execution duration', async () => {
      const startedAt = new Date('2026-08-06T10:00:02.000Z');

      const completedAt = new Date('2026-08-06T10:00:01.000Z');

      const processClaim = createJobProcessor({
        workerId: 'worker-123',

        handlers: {
          EMAIL: vi.fn().mockResolvedValue(undefined),
        },

        now: createClock(startedAt, completedAt),
      });

      await processClaim(createClaim());

      expect(completeClaimedJobMock).toHaveBeenCalledWith(
        expect.objectContaining({
          durationMs: 0,
        }),
      );
    });

    it('rejects when completion persistence fails after successful handler execution', async () => {
      const persistenceError = new Error('Completion persistence unavailable.');

      const emailHandler = vi.fn().mockResolvedValue(undefined);

      completeClaimedJobMock.mockRejectedValue(persistenceError);

      const processClaim = createJobProcessor({
        workerId: 'worker-123',

        handlers: {
          EMAIL: emailHandler,
        },
      });

      await expect(processClaim(createClaim())).rejects.toBe(persistenceError);

      expect(emailHandler).toHaveBeenCalledOnce();

      expect(completeClaimedJobMock).toHaveBeenCalledOnce();

      /*
       * Persistence failure must never be reclassified as a handler failure.
       */
      expect(releaseJobForRetryMock).not.toHaveBeenCalled();

      expect(moveJobToDeadLetterMock).not.toHaveBeenCalled();
    });
  });

  describe('retryable execution failure', () => {
    it('schedules a retry when attempts remain', async () => {
      const startedAt = new Date('2026-08-06T10:00:00.000Z');

      const failedAt = new Date('2026-08-06T10:00:03.000Z');

      const processClaim = createJobProcessor({
        workerId: 'worker-123',

        handlers: {
          EMAIL: vi.fn().mockRejectedValue(new Error('Temporary email failure.')),
        },

        retryBaseDelayMs: 2_000,
        retryMaxDelayMs: 60_000,

        now: createClock(startedAt, failedAt),
      });

      const claim = createClaim({
        job: {
          attemptCount: 2,
          maxAttempts: 3,
        },
      });

      await expect(processClaim(claim)).resolves.toBeUndefined();

      expect(releaseJobForRetryMock).toHaveBeenCalledWith({
        jobId: claim.job.id,
        workerId: 'worker-123',
        attemptId: claim.attempt.id,

        errorMessage: 'Temporary email failure.',

        retryAt: new Date('2026-08-06T10:00:07.000Z'),

        failedAt,
        durationMs: 3_000,
      });

      expect(completeClaimedJobMock).not.toHaveBeenCalled();

      expect(moveJobToDeadLetterMock).not.toHaveBeenCalled();
    });

    it('uses the configured maximum retry-delay cap', async () => {
      const startedAt = new Date('2026-08-06T10:00:00.000Z');

      const failedAt = new Date('2026-08-06T10:00:01.000Z');

      const processClaim = createJobProcessor({
        workerId: 'worker-123',

        handlers: {
          EMAIL: vi.fn().mockRejectedValue('Failure'),
        },

        retryBaseDelayMs: 10_000,
        retryMaxDelayMs: 30_000,

        now: createClock(startedAt, failedAt),
      });

      await processClaim(
        createClaim({
          job: {
            attemptCount: 4,
            maxAttempts: 5,
          },
        }),
      );

      expect(releaseJobForRetryMock).toHaveBeenCalledWith(
        expect.objectContaining({
          retryAt: new Date('2026-08-06T10:00:31.000Z'),
        }),
      );
    });

    it('rejects when retry persistence fails', async () => {
      const persistenceError = new Error('Retry persistence unavailable.');

      releaseJobForRetryMock.mockRejectedValue(persistenceError);

      const processClaim = createJobProcessor({
        workerId: 'worker-123',

        handlers: {
          EMAIL: vi.fn().mockRejectedValue(new Error('Temporary handler failure.')),
        },
      });

      await expect(processClaim(createClaim())).rejects.toBe(persistenceError);

      expect(releaseJobForRetryMock).toHaveBeenCalledOnce();

      expect(completeClaimedJobMock).not.toHaveBeenCalled();

      expect(moveJobToDeadLetterMock).not.toHaveBeenCalled();
    });
  });

  describe('exhausted execution failure', () => {
    it('moves the job to dead letter when no attempts remain', async () => {
      const startedAt = new Date('2026-08-06T10:00:00.000Z');

      const failedAt = new Date('2026-08-06T10:00:04.000Z');

      const processClaim = createJobProcessor({
        workerId: 'worker-123',

        handlers: {
          WEBHOOK: vi.fn().mockRejectedValue(new Error('Webhook permanently failed.')),
        },

        now: createClock(startedAt, failedAt),
      });

      const claim = createClaim({
        job: {
          type: 'WEBHOOK',
          attemptCount: 3,
          maxAttempts: 3,
        },
      });

      await expect(processClaim(claim)).resolves.toBeUndefined();

      expect(moveJobToDeadLetterMock).toHaveBeenCalledWith({
        jobId: claim.job.id,
        workerId: 'worker-123',
        attemptId: claim.attempt.id,

        errorMessage: 'Webhook permanently failed.',

        failedAt,
        durationMs: 4_000,
      });

      expect(completeClaimedJobMock).not.toHaveBeenCalled();

      expect(releaseJobForRetryMock).not.toHaveBeenCalled();
    });

    it('rejects when dead-letter persistence fails', async () => {
      const persistenceError = new Error('Dead-letter persistence unavailable.');

      moveJobToDeadLetterMock.mockRejectedValue(persistenceError);

      const processClaim = createJobProcessor({
        workerId: 'worker-123',

        handlers: {
          EMAIL: vi.fn().mockRejectedValue(new Error('Permanent handler failure.')),
        },
      });

      const claim = createClaim({
        job: {
          attemptCount: 3,
          maxAttempts: 3,
        },
      });

      await expect(processClaim(claim)).rejects.toBe(persistenceError);

      expect(moveJobToDeadLetterMock).toHaveBeenCalledOnce();

      expect(completeClaimedJobMock).not.toHaveBeenCalled();

      expect(releaseJobForRetryMock).not.toHaveBeenCalled();
    });
  });

  describe('claim and handler validation', () => {
    it('rejects a claim without a job', async () => {
      const processClaim = createJobProcessor({
        workerId: 'worker-123',
        handlers: {},
      });

      await expect(
        processClaim({
          attempt: {
            id: 'attempt-123',
          },
        }),
      ).rejects.toThrow('Job processor requires a claimed job and attempt.');
    });

    it('rejects a claim without an attempt', async () => {
      const processClaim = createJobProcessor({
        workerId: 'worker-123',
        handlers: {},
      });

      await expect(
        processClaim({
          job: {
            id: 'job-123',
          },
        }),
      ).rejects.toThrow('Job processor requires a claimed job and attempt.');
    });

    it('rejects an invalid job identifier', async () => {
      const handler = vi.fn();

      const processClaim = createJobProcessor({
        workerId: 'worker-123',

        handlers: {
          EMAIL: handler,
        },
      });

      await expect(
        processClaim(
          createClaim({
            job: {
              id: '   ',
            },
          }),
        ),
      ).rejects.toThrow('Claimed job contains an invalid job identifier.');

      expect(handler).not.toHaveBeenCalled();
    });

    it('rejects an invalid attempt identifier', async () => {
      const handler = vi.fn();

      const processClaim = createJobProcessor({
        workerId: 'worker-123',

        handlers: {
          EMAIL: handler,
        },
      });

      await expect(
        processClaim(
          createClaim({
            attempt: {
              id: '',
            },
          }),
        ),
      ).rejects.toThrow('Claimed job contains an invalid attempt identifier.');

      expect(handler).not.toHaveBeenCalled();
    });

    it('rejects an invalid job type', async () => {
      const processClaim = createJobProcessor({
        workerId: 'worker-123',

        handlers: {
          EMAIL: vi.fn(),
        },
      });

      await expect(
        processClaim(
          createClaim({
            job: {
              type: '   ',
            },
          }),
        ),
      ).rejects.toThrow('Claimed job contains an invalid job type.');
    });

    it('rejects an unregistered job type without mutating lifecycle state', async () => {
      const processClaim = createJobProcessor({
        workerId: 'worker-123',
        handlers: {},
      });

      await expect(
        processClaim(
          createClaim({
            job: {
              type: 'REPORT_GENERATION',
            },
          }),
        ),
      ).rejects.toThrow('No worker handler is registered for job type "REPORT_GENERATION".');

      expect(completeClaimedJobMock).not.toHaveBeenCalled();

      expect(releaseJobForRetryMock).not.toHaveBeenCalled();

      expect(moveJobToDeadLetterMock).not.toHaveBeenCalled();
    });

    it('rejects an invalid attempt count', async () => {
      const handler = vi.fn();

      const processClaim = createJobProcessor({
        workerId: 'worker-123',

        handlers: {
          EMAIL: handler,
        },
      });

      await expect(
        processClaim(
          createClaim({
            job: {
              attemptCount: 0,
            },
          }),
        ),
      ).rejects.toThrow('Claimed job contains an invalid attemptCount.');

      expect(handler).not.toHaveBeenCalled();
    });

    it('rejects an invalid maximum-attempt count', async () => {
      const handler = vi.fn();

      const processClaim = createJobProcessor({
        workerId: 'worker-123',

        handlers: {
          EMAIL: handler,
        },
      });

      await expect(
        processClaim(
          createClaim({
            job: {
              maxAttempts: 0,
            },
          }),
        ),
      ).rejects.toThrow('Claimed job contains an invalid maxAttempts.');

      expect(handler).not.toHaveBeenCalled();
    });

    it('rejects a claim whose attempt count exceeds its maximum', async () => {
      const handler = vi.fn();

      const processClaim = createJobProcessor({
        workerId: 'worker-123',

        handlers: {
          EMAIL: handler,
        },
      });

      await expect(
        processClaim(
          createClaim({
            job: {
              attemptCount: 4,
              maxAttempts: 3,
            },
          }),
        ),
      ).rejects.toThrow('Claimed job attemptCount cannot exceed maxAttempts.');

      expect(handler).not.toHaveBeenCalled();

      expect(completeClaimedJobMock).not.toHaveBeenCalled();

      expect(releaseJobForRetryMock).not.toHaveBeenCalled();

      expect(moveJobToDeadLetterMock).not.toHaveBeenCalled();
    });
  });

  describe('processor configuration', () => {
    it('rejects an empty worker identifier', () => {
      expect(() =>
        createJobProcessor({
          workerId: '   ',
          handlers: {},
        }),
      ).toThrow('Job processor requires a valid workerId.');
    });

    it('rejects a missing handlers object', () => {
      expect(() =>
        createJobProcessor({
          workerId: 'worker-123',
        }),
      ).toThrow('Job processor requires a handlers object.');
    });

    it('rejects an array as the handlers configuration', () => {
      expect(() =>
        createJobProcessor({
          workerId: 'worker-123',
          handlers: [],
        }),
      ).toThrow('Job processor requires a handlers object.');
    });

    it('rejects a non-function clock', () => {
      expect(() =>
        createJobProcessor({
          workerId: 'worker-123',
          handlers: {},
          now: 'invalid',
        }),
      ).toThrow('Job processor now must be a function.');
    });

    it('rejects an invalid start timestamp returned by the clock', async () => {
      const processClaim = createJobProcessor({
        workerId: 'worker-123',

        handlers: {
          EMAIL: vi.fn(),
        },

        now: vi.fn(() => null),
      });

      await expect(processClaim(createClaim())).rejects.toThrow(
        'Job processor clock returned an invalid start timestamp.',
      );
    });

    it('rejects an invalid finish timestamp returned by the clock', async () => {
      const handler = vi.fn().mockResolvedValue(undefined);

      const processClaim = createJobProcessor({
        workerId: 'worker-123',

        handlers: {
          EMAIL: handler,
        },

        now: vi
          .fn()
          .mockReturnValueOnce(new Date('2026-08-06T10:00:00.000Z'))
          .mockReturnValueOnce(null),
      });

      await expect(processClaim(createClaim())).rejects.toThrow(
        'Job processor clock returned an invalid finish timestamp.',
      );

      expect(handler).toHaveBeenCalledOnce();

      expect(completeClaimedJobMock).not.toHaveBeenCalled();
    });
  });

  describe('execution timeout and late completion protection', () => {
    it('aborts cooperatively, clears timer, and retries with TIMED_OUT attempt status', async () => {
      vi.useFakeTimers();

      try {
        let receivedSignal;
        const handler = vi.fn((_job, { signal }) => {
          receivedSignal = signal;
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          });
        });

        const processClaim = createJobProcessor({
          workerId: 'worker-123',
          handlers: { EMAIL: handler },
          executionTimeoutMs: 500,
          retryBaseDelayMs: 1_000,
          retryMaxDelayMs: 10_000,
        });

        const execution = processClaim(
          createClaim({
            job: { attemptCount: 1, maxAttempts: 3 },
          }),
        );

        await vi.advanceTimersByTimeAsync(500);
        await expect(execution).resolves.toBeUndefined();

        expect(receivedSignal.aborted).toBe(true);
        expect(releaseJobForRetryMock).toHaveBeenCalledWith(
          expect.objectContaining({
            jobId: 'job-123',
            workerId: 'worker-123',
            attemptId: 'attempt-123',
            attemptStatus: 'TIMED_OUT',
            errorMessage: 'Job execution timed out after 500ms.',
          }),
        );
        expect(completeClaimedJobMock).not.toHaveBeenCalled();
        expect(moveJobToDeadLetterMock).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('moves timed-out jobs to DEAD_LETTER with TIMED_OUT attempt status when attempts are exhausted', async () => {
      vi.useFakeTimers();

      try {
        const handler = vi.fn(() => new Promise(() => {}));

        const processClaim = createJobProcessor({
          workerId: 'worker-123',
          handlers: { EMAIL: handler },
          executionTimeoutMs: 250,
        });

        const execution = processClaim(
          createClaim({
            job: { attemptCount: 3, maxAttempts: 3 },
          }),
        );

        await vi.advanceTimersByTimeAsync(250);
        await expect(execution).resolves.toBeUndefined();

        expect(moveJobToDeadLetterMock).toHaveBeenCalledWith(
          expect.objectContaining({
            jobId: 'job-123',
            workerId: 'worker-123',
            attemptId: 'attempt-123',
            attemptStatus: 'TIMED_OUT',
            errorMessage: 'Job execution timed out after 250ms.',
          }),
        );
        expect(releaseJobForRetryMock).not.toHaveBeenCalled();
        expect(completeClaimedJobMock).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('prevents late completion or rejection from updating a timed-out job', async () => {
      vi.useFakeTimers();

      try {
        let resolveLate;
        let rejectLate;

        const resolvingHandler = vi.fn(
          () =>
            new Promise((resolve) => {
              resolveLate = resolve;
            }),
        );

        const rejectingHandler = vi.fn(
          () =>
            new Promise((_resolve, reject) => {
              rejectLate = reject;
            }),
        );

        const processResolving = createJobProcessor({
          workerId: 'worker-123',
          handlers: { EMAIL: resolvingHandler },
          executionTimeoutMs: 200,
        });

        const firstRun = processResolving(
          createClaim({ job: { attemptCount: 1, maxAttempts: 3 } }),
        );

        await vi.advanceTimersByTimeAsync(200);
        await firstRun;

        resolveLate('late result');
        await Promise.resolve();

        expect(completeClaimedJobMock).not.toHaveBeenCalled();
        expect(releaseJobForRetryMock).toHaveBeenCalledTimes(1);

        const processRejecting = createJobProcessor({
          workerId: 'worker-123',
          handlers: { EMAIL: rejectingHandler },
          executionTimeoutMs: 200,
        });

        const secondRun = processRejecting(
          createClaim({ job: { attemptCount: 1, maxAttempts: 3 } }),
        );

        await vi.advanceTimersByTimeAsync(200);
        await secondRun;

        rejectLate(new Error('Late error after timeout'));
        await Promise.resolve();

        expect(releaseJobForRetryMock).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('clears the timeout timer when the handler finishes on time', async () => {
      const clearTimeoutSpy = vi.fn(clearTimeout);

      const processClaim = createJobProcessor({
        workerId: 'worker-123',
        handlers: { EMAIL: vi.fn().mockResolvedValue(undefined) },
        executionTimeoutMs: 5_000,
        clearTimeoutFn: clearTimeoutSpy,
      });

      await processClaim(createClaim());

      expect(clearTimeoutSpy).toHaveBeenCalledOnce();
    });

    it.each([0, -50, 1.5, '500'])('rejects invalid executionTimeoutMs %s', (executionTimeoutMs) => {
      expect(() =>
        createJobProcessor({
          workerId: 'worker-123',
          handlers: {},
          executionTimeoutMs,
        }),
      ).toThrow('Job processor executionTimeoutMs must be a positive integer.');
    });
  });
});

describe('retry delay calculation', () => {
  it.each([
    [1, 1_000],
    [2, 2_000],
    [3, 4_000],
    [4, 8_000],
  ])('calculates exponential delay for attempt %s', (attemptCount, expectedDelay) => {
    expect(
      calculateRetryDelayMs({
        attemptCount,
        baseDelayMs: 1_000,
        maxDelayMs: 60_000,
      }),
    ).toBe(expectedDelay);
  });

  it('caps exponential delay at the configured maximum', () => {
    expect(
      calculateRetryDelayMs({
        attemptCount: 10,
        baseDelayMs: 1_000,
        maxDelayMs: 30_000,
      }),
    ).toBe(30_000);
  });

  it.each([0, -1, 1.5, Number.NaN])('rejects invalid attempt count %s', (attemptCount) => {
    expect(() =>
      calculateRetryDelayMs({
        attemptCount,
      }),
    ).toThrow('Retry calculation requires a positive attemptCount.');
  });

  it('rejects an invalid base delay', () => {
    expect(() =>
      calculateRetryDelayMs({
        attemptCount: 1,
        baseDelayMs: 0,
      }),
    ).toThrow('Retry baseDelayMs must be a positive integer.');
  });

  it('rejects an invalid maximum delay', () => {
    expect(() =>
      calculateRetryDelayMs({
        attemptCount: 1,
        maxDelayMs: 0,
      }),
    ).toThrow('Retry maxDelayMs must be a positive integer.');
  });

  it('rejects a maximum delay below the base delay', () => {
    expect(() =>
      calculateRetryDelayMs({
        attemptCount: 1,
        baseDelayMs: 10_000,
        maxDelayMs: 5_000,
      }),
    ).toThrow('Retry maxDelayMs cannot be lower than baseDelayMs.');
  });
});

describe('execution error normalization', () => {
  it('returns the message from an Error instance', () => {
    expect(normalizeExecutionError(new Error('Execution failed.'))).toBe('Execution failed.');
  });

  it('accepts a thrown string', () => {
    expect(normalizeExecutionError('String failure.')).toBe('String failure.');
  });

  it('returns a fallback for unknown thrown values', () => {
    expect(
      normalizeExecutionError({
        reason: 'failure',
      }),
    ).toBe('Job execution failed with an unknown error.');
  });

  it('returns a fallback for an empty message', () => {
    expect(normalizeExecutionError(new Error('   '))).toBe(
      'Job execution failed with an unknown error.',
    );
  });

  it('limits persisted error messages to two thousand characters', () => {
    const result = normalizeExecutionError(new Error('x'.repeat(3_000)));

    expect(result).toHaveLength(2_000);
  });

  describe('secret redaction', () => {
    it('redacts API keys, JWTs, headers, passwords, DB URLs, query secrets, and tokens', () => {
      const raw = [
        'Failed webhook https://user:topsecret@example.com/hook?token=tok123&api_key=k999&event=done',
        'db=postgresql://dispatchiq:db_pass_123@localhost:5433/dispatchiq',
        'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig12345',
        'x-api-key=diq_live_abcdefghijklmnopqrstuvwxyzABCDEFGH12345',
        'password="MySecretPassword123"',
        'refreshToken=opaque_refresh_secret_value accessToken="opaque_access_secret"',
      ].join(' | ');

      const redacted = redactSensitiveData(raw);

      expect(redacted).not.toContain('topsecret');
      expect(redacted).not.toContain('tok123');
      expect(redacted).not.toContain('k999');
      expect(redacted).not.toContain('db_pass_123');
      expect(redacted).not.toContain('eyJhbGciOiJIUzI1NiJ9');
      expect(redacted).not.toContain('diq_live_abcdefghijklmnopqrstuvwxyzABCDEFGH12345');
      expect(redacted).not.toContain('MySecretPassword123');
      expect(redacted).not.toContain('opaque_refresh_secret_value');
      expect(redacted).not.toContain('opaque_access_secret');

      expect(redacted).toContain('event=done');
      expect(redacted).toContain('postgresql://[REDACTED]:[REDACTED]@localhost:5433/dispatchiq');
      expect(redacted).toContain('[REDACTED_API_KEY]');
    });

    it('preserves non-sensitive diagnostic messages and normalizes redacted persistence errors', () => {
      expect(normalizeExecutionError(new Error('Upstream returned HTTP 503 for /webhook'))).toBe(
        'Upstream returned HTTP 503 for /webhook',
      );

      const persisted = normalizeExecutionError(
        new Error('Auth failed with Bearer abcdef1234567890 on postgresql://u:p@host/db'),
      );
      expect(persisted).not.toContain('abcdef1234567890');
      expect(persisted).toContain('postgresql://[REDACTED]:[REDACTED]@host/db');
    });
  });
});
