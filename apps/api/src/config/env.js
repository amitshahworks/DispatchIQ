/**
 * @file env.js
 * @description Validates, normalizes, and freezes all environment variables
 * required by the DispatchIQ API. This module is the single source of truth
 * for runtime configuration and should be imported wherever configuration
 * values are required.
 *
 * Configuration is validated during application startup so the API fails
 * fast when mandatory variables are missing or invalid, preventing undefined
 * runtime behavior later in the request lifecycle.
 */

import 'dotenv/config';

import { z } from 'zod';

const MAX_PORT = 65_535;
const MAX_REFRESH_TOKEN_EXPIRES_DAYS = 90;

/*
 * Access-token lifetimes intentionally use a small explicit grammar instead
 * of accepting arbitrary jsonwebtoken/ms duration syntax.
 *
 * Supported units:
 * - s: seconds
 * - m: minutes
 * - h: hours
 * - d: days
 */
const JWT_DURATION_PATTERN = /^[1-9]\d*[smhd]$/;

/**
 * Determines whether a string represents an HTTP or HTTPS origin.
 *
 * CORS configuration accepts one origin only. Paths, query strings,
 * fragments, credentials, and non-HTTP protocols are rejected because an
 * origin consists only of scheme, host, and optional port.
 *
 * @param {string} value Candidate origin.
 * @returns {boolean} True when the value is a valid HTTP(S) origin.
 */
function isHttpOrigin(value) {
  try {
    const url = new URL(value);

    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return false;
    }

    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

/**
 * Runtime environment validation schema.
 */
const envSchema = z.object({
  /**
   * Current application environment.
   */
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  /**
   * HTTP server port.
   *
   * TCP/UDP ports are limited to the unsigned 16-bit range. Port zero is
   * intentionally rejected because DispatchIQ expects an explicitly usable
   * listening port rather than operating-system-assigned ephemeral binding.
   */
  PORT: z.coerce
    .number()
    .int()
    .min(1, 'PORT must be at least 1.')
    .max(MAX_PORT, `PORT cannot exceed ${MAX_PORT}.`)
    .default(3000),

  /**
   * Single frontend origin permitted by CORS.
   */
  CORS_ORIGIN: z
    .string()
    .trim()
    .min(1, 'CORS_ORIGIN cannot be empty.')
    .refine(isHttpOrigin, 'CORS_ORIGIN must be a valid HTTP or HTTPS origin.')
    .default('http://localhost:5173'),

  /**
   * Secret used to sign JWT access tokens.
   *
   * Production deployments should use a long, cryptographically secure,
   * randomly generated secret.
   */
  JWT_ACCESS_SECRET: z
    .string()
    .trim()
    .min(32, 'JWT_ACCESS_SECRET must be at least 32 characters long.'),

  /**
   * JWT access-token lifetime.
   *
   * Examples:
   * - 30s
   * - 15m
   * - 1h
   * - 2d
   */
  JWT_ACCESS_EXPIRES_IN: z
    .string()
    .trim()
    .regex(
      JWT_DURATION_PATTERN,
      'JWT_ACCESS_EXPIRES_IN must be a positive duration using s, m, h, or d.',
    )
    .default('15m'),

  /**
   * Number of days a refresh token remains valid.
   *
   * The upper bound prevents configuration mistakes from creating
   * unexpectedly long-lived reusable session credentials.
   */
  REFRESH_TOKEN_EXPIRES_DAYS: z.coerce
    .number()
    .int()
    .min(1, 'REFRESH_TOKEN_EXPIRES_DAYS must be at least 1.')
    .max(
      MAX_REFRESH_TOKEN_EXPIRES_DAYS,
      `REFRESH_TOKEN_EXPIRES_DAYS cannot exceed ${MAX_REFRESH_TOKEN_EXPIRES_DAYS}.`,
    )
    .default(7),

  /**
   * bcrypt cost factor used when hashing passwords.
   *
   * Higher values increase security at the cost of CPU time. The allowed
   * range keeps development responsive while preventing accidentally weak
   * or operationally excessive values.
   */
  BCRYPT_ROUNDS: z.coerce
    .number()
    .int()
    .min(10, 'BCRYPT_ROUNDS must be at least 10.')
    .max(14, 'BCRYPT_ROUNDS cannot exceed 14.')
    .default(12),
});

/**
 * Validates raw environment variables and returns an immutable configuration
 * object consumed throughout the API.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>}
 * [source=process.env] Raw environment variables.
 * @returns {Readonly<{
 *   NODE_ENV: 'development' | 'test' | 'production',
 *   PORT: number,
 *   CORS_ORIGIN: string,
 *   JWT_ACCESS_SECRET: string,
 *   JWT_ACCESS_EXPIRES_IN: string,
 *   REFRESH_TOKEN_EXPIRES_DAYS: number,
 *   BCRYPT_ROUNDS: number
 * }>} Validated immutable configuration.
 * @throws {Error} When one or more environment variables fail validation.
 */
export function parseEnv(source = process.env) {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    /*
     * Startup configuration failures must remain visible immediately.
     * Only validation diagnostics are logged; environment values themselves
     * are deliberately excluded so secrets cannot be exposed accidentally.
     */
    // eslint-disable-next-line no-console
    console.error('Invalid environment configuration:', result.error.flatten().fieldErrors);

    throw new Error('Invalid environment configuration.');
  }

  return Object.freeze({
    ...result.data,
  });
}

/**
 * Immutable validated environment configuration used by the DispatchIQ API.
 */
export const env = parseEnv();
