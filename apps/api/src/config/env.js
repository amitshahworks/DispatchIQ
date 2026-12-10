/**
 * @file env.js
 * @description Validates, normalizes, and freezes all environment variables
 * required by the DispatchIQ API.
 *
 * This module is the single source of truth for API runtime configuration.
 * Configuration is validated during application startup so invalid security,
 * authentication, networking, or rate-limit settings fail fast rather than
 * creating ambiguous runtime behavior.
 */

import 'dotenv/config';

import { WORKER_HEALTH_DEFAULTS } from '@dispatchiq/shared';
import { z } from 'zod';

const MAX_PORT = 65_535;
const MAX_REFRESH_TOKEN_EXPIRES_DAYS = 90;

const MAX_TRUST_PROXY_HOPS = 10;

const MIN_RATE_LIMIT_WINDOW_MS = 1_000;
const MAX_RATE_LIMIT_WINDOW_MS = 24 * 60 * 60 * 1_000;

const MAX_RATE_LIMIT_REQUESTS = 100_000;

/*
 * Access-token lifetimes intentionally use a small explicit grammar instead
 * of accepting arbitrary jsonwebtoken/ms duration syntax.
 *
 * Supported units:
 *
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
 * Creates validation for a rate-limit window expressed in milliseconds.
 *
 * The lower bound prevents accidental sub-second limiter configuration. The
 * upper bound keeps an in-memory limiter from retaining counters for
 * unexpectedly long periods due to configuration mistakes.
 *
 * @param {number} defaultValue Default window in milliseconds.
 * @param {string} variableName Environment-variable name.
 * @returns {import('zod').ZodDefault} Rate-limit window schema.
 */
function createRateLimitWindowSchema(defaultValue, variableName) {
  return z.coerce
    .number()
    .int()
    .min(
      MIN_RATE_LIMIT_WINDOW_MS,
      `${variableName} must be at least ${MIN_RATE_LIMIT_WINDOW_MS} milliseconds.`,
    )
    .max(
      MAX_RATE_LIMIT_WINDOW_MS,
      `${variableName} cannot exceed ${MAX_RATE_LIMIT_WINDOW_MS} milliseconds.`,
    )
    .default(defaultValue);
}

/**
 * Creates validation for a rate-limit request allowance.
 *
 * @param {number} defaultValue Default request allowance.
 * @param {string} variableName Environment-variable name.
 * @returns {import('zod').ZodDefault} Request-limit schema.
 */
function createRateLimitRequestSchema(defaultValue, variableName) {
  return z.coerce
    .number()
    .int()
    .min(1, `${variableName} must be at least 1.`)
    .max(MAX_RATE_LIMIT_REQUESTS, `${variableName} cannot exceed ${MAX_RATE_LIMIT_REQUESTS}.`)
    .default(defaultValue);
}

/**
 * Runtime environment validation schema.
 */
const envSchema = z
  .object({
    /**
     * Current application environment.
     */
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

    /**
     * HTTP server port.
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
     * Number of trusted reverse-proxy hops between the client and DispatchIQ.
     *
     * 0 means DispatchIQ is directly exposed and forwarded client-address
     * headers are not trusted.
     *
     * 1 means exactly one trusted proxy/load balancer is expected in front of
     * the application.
     *
     * The value must match the real deployment topology because Express uses
     * this setting when resolving `req.ip`, which is also used by IP-based
     * rate limiting.
     */
    TRUST_PROXY_HOPS: z.coerce
      .number()
      .int()
      .min(0, 'TRUST_PROXY_HOPS cannot be negative.')
      .max(MAX_TRUST_PROXY_HOPS, `TRUST_PROXY_HOPS cannot exceed ${MAX_TRUST_PROXY_HOPS}.`)
      .default(0),

    /**
     * Secret used to sign JWT access tokens.
     */
    JWT_ACCESS_SECRET: z
      .string()
      .trim()
      .min(32, 'JWT_ACCESS_SECRET must be at least 32 characters long.'),

    /**
     * JWT access-token lifetime.
     *
     * Examples:
     *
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
     */
    BCRYPT_ROUNDS: z.coerce
      .number()
      .int()
      .min(10, 'BCRYPT_ROUNDS must be at least 10.')
      .max(14, 'BCRYPT_ROUNDS cannot exceed 14.')
      .default(12),

    /**
     * Global client API rate-limit window.
     */
    API_RATE_LIMIT_WINDOW_MS: createRateLimitWindowSchema(60_000, 'API_RATE_LIMIT_WINDOW_MS'),

    /**
     * Maximum global API requests per client during one window.
     */
    API_RATE_LIMIT_MAX_REQUESTS: createRateLimitRequestSchema(120, 'API_RATE_LIMIT_MAX_REQUESTS'),

    /**
     * Login brute-force protection window.
     */
    LOGIN_RATE_LIMIT_WINDOW_MS: createRateLimitWindowSchema(
      15 * 60_000,
      'LOGIN_RATE_LIMIT_WINDOW_MS',
    ),

    /**
     * Maximum counted failed login attempts per client during one window.
     */
    LOGIN_RATE_LIMIT_MAX_REQUESTS: createRateLimitRequestSchema(
      10,
      'LOGIN_RATE_LIMIT_MAX_REQUESTS',
    ),

    /**
     * Registration abuse-protection window.
     */
    REGISTRATION_RATE_LIMIT_WINDOW_MS: createRateLimitWindowSchema(
      60 * 60_000,
      'REGISTRATION_RATE_LIMIT_WINDOW_MS',
    ),

    /**
     * Maximum registration attempts per client during one window.
     */
    REGISTRATION_RATE_LIMIT_MAX_REQUESTS: createRateLimitRequestSchema(
      5,
      'REGISTRATION_RATE_LIMIT_MAX_REQUESTS',
    ),

    /**
     * Refresh-token endpoint protection window.
     */
    REFRESH_RATE_LIMIT_WINDOW_MS: createRateLimitWindowSchema(
      15 * 60_000,
      'REFRESH_RATE_LIMIT_WINDOW_MS',
    ),

    /**
     * Maximum refresh requests per client during one window.
     */
    REFRESH_RATE_LIMIT_MAX_REQUESTS: createRateLimitRequestSchema(
      60,
      'REFRESH_RATE_LIMIT_MAX_REQUESTS',
    ),

    /**
     * Expected worker heartbeat interval in milliseconds.
     */
    WORKER_HEARTBEAT_INTERVAL_MS: z.coerce
      .number()
      .int()
      .positive('WORKER_HEARTBEAT_INTERVAL_MS must be a positive integer.')
      .default(WORKER_HEALTH_DEFAULTS.HEARTBEAT_INTERVAL_MS),

    /**
     * Age in milliseconds after which an active worker heartbeat is considered stale.
     */
    WORKER_STALE_AFTER_MS: z.coerce
      .number()
      .int()
      .positive('WORKER_STALE_AFTER_MS must be a positive integer.')
      .default(WORKER_HEALTH_DEFAULTS.STALE_AFTER_MS),

    /**
     * Optional email override for the restricted read-only public demo user.
     */
    DEMO_USER_EMAIL: z
      .string()
      .trim()
      .email('DEMO_USER_EMAIL must be a valid email address.')
      .transform((value) => value.toLowerCase())
      .optional(),
  })
  .refine((data) => data.WORKER_STALE_AFTER_MS > data.WORKER_HEARTBEAT_INTERVAL_MS, {
    message: 'WORKER_STALE_AFTER_MS must be greater than WORKER_HEARTBEAT_INTERVAL_MS.',
    path: ['WORKER_STALE_AFTER_MS'],
  });

/**
 * Validates raw environment variables and returns an immutable configuration
 * object consumed throughout the API.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>}
 * [source=process.env] Raw environment variables.
 * @returns {Readonly<Record<string, unknown>>} Validated immutable
 * configuration.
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
