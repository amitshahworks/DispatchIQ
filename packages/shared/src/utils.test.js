import { describe, expect, it } from 'vitest';

import { clamp, resolveStaleAfterMs, sleep } from './utils.js';

describe('shared utilities', () => {
  describe('clamp', () => {
    it('returns a value inside the range unchanged', () => {
      expect(clamp(5, 1, 10)).toBe(5);
    });

    it('returns the minimum when the value is too small', () => {
      expect(clamp(-1, 1, 10)).toBe(1);
    });

    it('returns the maximum when the value is too large', () => {
      expect(clamp(15, 1, 10)).toBe(10);
    });

    it('rejects an invalid range', () => {
      expect(() => clamp(5, 10, 1)).toThrow(RangeError);
    });
  });

  describe('sleep', () => {
    it('returns a promise', () => {
      expect(sleep(0)).toBeInstanceOf(Promise);
    });

    it('rejects negative durations', () => {
      expect(() => sleep(-1)).toThrow(TypeError);
    });
  });

  describe('resolveStaleAfterMs', () => {
    it('defaults to 30000ms when omitted or blank', () => {
      expect(resolveStaleAfterMs({})).toBe(30_000);
      expect(resolveStaleAfterMs({ WORKER_STALE_AFTER_MS: '   ' })).toBe(30_000);
    });

    it('parses a positive integer threshold', () => {
      expect(resolveStaleAfterMs({ WORKER_STALE_AFTER_MS: '45000' })).toBe(45_000);
    });

    it('rejects invalid stale thresholds', () => {
      expect(() => resolveStaleAfterMs({ WORKER_STALE_AFTER_MS: '0' })).toThrow(
        'WORKER_STALE_AFTER_MS must be a positive integer.',
      );
      expect(() => resolveStaleAfterMs({ WORKER_STALE_AFTER_MS: 'invalid' })).toThrow(
        'WORKER_STALE_AFTER_MS must be a positive integer.',
      );
    });
  });
});
