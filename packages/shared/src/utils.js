import { WORKER_HEALTH_DEFAULTS } from './constants.js';

/**
 * Resolves the configured stale-worker threshold in milliseconds, falling back
 * to the canonical platform default when omitted.
 *
 * @param {Record<string, string | undefined>} [source=process.env] Environment source.
 * @returns {number} Positive integer stale threshold in milliseconds.
 */
export function resolveStaleAfterMs(source = process.env) {
  const rawValue = source?.WORKER_STALE_AFTER_MS;

  if (rawValue === undefined || String(rawValue).trim() === '') {
    return WORKER_HEALTH_DEFAULTS.STALE_AFTER_MS;
  }

  const parsed = Number(rawValue);

  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error('WORKER_STALE_AFTER_MS must be a positive integer.');
  }

  return parsed;
}

/**
 * Pauses asynchronous execution for the provided duration.
 *
 * @param {number} milliseconds - Delay duration in milliseconds.
 * @returns {Promise<void>} Promise resolved after the delay.
 */
export function sleep(milliseconds) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) {
    throw new TypeError('milliseconds must be a non-negative finite number');
  }

  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

/**
 * Restricts a number to an inclusive range.
 *
 * @param {number} value - Number to restrict.
 * @param {number} minimum - Inclusive minimum.
 * @param {number} maximum - Inclusive maximum.
 * @returns {number} Restricted value.
 */
export function clamp(value, minimum, maximum) {
  if (![value, minimum, maximum].every(Number.isFinite)) {
    throw new TypeError('value, minimum and maximum must be finite numbers');
  }

  if (minimum > maximum) {
    throw new RangeError('minimum cannot be greater than maximum');
  }

  return Math.min(Math.max(value, minimum), maximum);
}
