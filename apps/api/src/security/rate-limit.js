/**
 * @file rate-limit.js
 * @description Centralized HTTP rate-limiting policies for the DispatchIQ API.
 *
 * Rate limiting protects public and authenticated API surfaces from excessive
 * request volume, brute-force authentication attempts, credential abuse, and
 * accidental client retry storms.
 *
 * Operational thresholds are sourced from validated environment configuration
 * so production tuning does not require application code changes.
 *
 * The current implementation uses express-rate-limit's default in-process
 * memory store. This remains appropriate while DispatchIQ runs one API
 * process. A shared external store will be required before horizontally
 * scaling the API across multiple instances.
 */

import { rateLimit } from 'express-rate-limit';

import { env } from '../config/env.js';

const TOO_MANY_REQUESTS = 429;

/**
 * Resolves the request identifier associated with a rate-limited request.
 *
 * @param {import('express').Request} req Express request.
 * @param {import('express').Response} res Express response.
 * @returns {string | undefined} Request correlation identifier.
 */
function getRequestId(req, res) {
  return req.requestId ?? res.locals?.requestId;
}

/**
 * Creates a DispatchIQ rate limiter with the standard API error contract.
 *
 * @param {{
 *   windowMs: number,
 *   limit: number,
 *   code: string,
 *   message: string,
 *   skipSuccessfulRequests?: boolean
 * }} policy Rate-limit policy.
 * @returns {import('express').RequestHandler} Configured rate-limit middleware.
 */
export function createRateLimiter({
  windowMs,
  limit,
  code,
  message,
  skipSuccessfulRequests = false,
}) {
  if (!Number.isInteger(windowMs) || windowMs <= 0) {
    throw new Error('Rate limiter windowMs must be a positive integer.');
  }

  if (!Number.isInteger(limit) || limit <= 0) {
    throw new Error('Rate limiter limit must be a positive integer.');
  }

  if (typeof code !== 'string' || code.trim().length === 0) {
    throw new Error('Rate limiter code must be a non-empty string.');
  }

  if (typeof message !== 'string' || message.trim().length === 0) {
    throw new Error('Rate limiter message must be a non-empty string.');
  }

  return rateLimit({
    windowMs,
    limit,

    standardHeaders: 'draft-8',
    legacyHeaders: false,

    skipSuccessfulRequests,

    handler(req, res) {
      return res.status(TOO_MANY_REQUESTS).json({
        success: false,

        error: {
          code,
          message,

          requestId: getRequestId(req, res),
        },
      });
    },
  });
}

/**
 * Creates the complete DispatchIQ rate-limit policy set.
 *
 * The factory exists so policy-to-configuration mapping can be tested
 * independently while production uses the validated singleton environment
 * configuration.
 *
 * @param {{
 *   API_RATE_LIMIT_WINDOW_MS: number,
 *   API_RATE_LIMIT_MAX_REQUESTS: number,
 *   LOGIN_RATE_LIMIT_WINDOW_MS: number,
 *   LOGIN_RATE_LIMIT_MAX_REQUESTS: number,
 *   REGISTRATION_RATE_LIMIT_WINDOW_MS: number,
 *   REGISTRATION_RATE_LIMIT_MAX_REQUESTS: number,
 *   REFRESH_RATE_LIMIT_WINDOW_MS: number,
 *   REFRESH_RATE_LIMIT_MAX_REQUESTS: number
 * }} config Validated rate-limit configuration.
 * @returns {{
 *   apiRateLimiter: import('express').RequestHandler,
 *   loginRateLimiter: import('express').RequestHandler,
 *   registrationRateLimiter: import('express').RequestHandler,
 *   refreshTokenRateLimiter: import('express').RequestHandler
 * }} Configured limiter set.
 */
export function createRateLimitPolicies(config) {
  return {
    /**
     * General API protection.
     */
    apiRateLimiter: createRateLimiter({
      windowMs: config.API_RATE_LIMIT_WINDOW_MS,

      limit: config.API_RATE_LIMIT_MAX_REQUESTS,

      code: 'API_RATE_LIMIT_EXCEEDED',

      message: 'Too many requests. Please try again shortly.',
    }),

    /**
     * Login brute-force protection.
     *
     * Successful authentication attempts are excluded from the counter.
     */
    loginRateLimiter: createRateLimiter({
      windowMs: config.LOGIN_RATE_LIMIT_WINDOW_MS,

      limit: config.LOGIN_RATE_LIMIT_MAX_REQUESTS,

      code: 'LOGIN_RATE_LIMIT_EXCEEDED',

      message: 'Too many login attempts. Please try again later.',

      skipSuccessfulRequests: true,
    }),

    /**
     * Registration abuse protection.
     */
    registrationRateLimiter: createRateLimiter({
      windowMs: config.REGISTRATION_RATE_LIMIT_WINDOW_MS,

      limit: config.REGISTRATION_RATE_LIMIT_MAX_REQUESTS,

      code: 'REGISTRATION_RATE_LIMIT_EXCEEDED',

      message: 'Too many registration attempts. Please try again later.',
    }),

    /**
     * Refresh-token endpoint protection.
     */
    refreshTokenRateLimiter: createRateLimiter({
      windowMs: config.REFRESH_RATE_LIMIT_WINDOW_MS,

      limit: config.REFRESH_RATE_LIMIT_MAX_REQUESTS,

      code: 'REFRESH_RATE_LIMIT_EXCEEDED',

      message: 'Too many token refresh requests. Please try again later.',
    }),
  };
}

const rateLimitPolicies = createRateLimitPolicies(env);

export const apiRateLimiter = rateLimitPolicies.apiRateLimiter;

export const loginRateLimiter = rateLimitPolicies.loginRateLimiter;

export const registrationRateLimiter = rateLimitPolicies.registrationRateLimiter;

export const refreshTokenRateLimiter = rateLimitPolicies.refreshTokenRateLimiter;
