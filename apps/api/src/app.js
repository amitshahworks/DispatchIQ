/**
 * @file app.js
 * @description Constructs and configures the DispatchIQ Express application.
 *
 * The application assembles security middleware, request parsing, correlation
 * metadata, structured request logging, rate limiting, routes, and centralized
 * error handling. Network binding remains the responsibility of server.js.
 *
 * Infrastructure health checks are intentionally excluded from the ordinary
 * client API rate-limit budget so hosting platforms, reverse proxies, and
 * uptime monitors can evaluate real service health even when client traffic
 * has exhausted the global API quota.
 */

import cors from 'cors';
import express from 'express';
import helmet from 'helmet';

import { env } from './config/env.js';
import { requestLogger } from './logger/index.js';
import { errorHandler } from './middleware/error-handler.js';
import { notFound } from './middleware/not-found.js';
import { requestId } from './middleware/request-id.js';
import { router } from './routes/index.js';
import { apiRateLimiter } from './security/rate-limit.js';

const REQUEST_BODY_LIMIT = '256kb';
/**
 * Determines whether a request is the infrastructure health check that should
 * bypass the ordinary client API rate-limit budget.
 *
 * The bypass is deliberately narrow:
 *
 * - only GET requests qualify;
 * - only the exact `/health` path qualifies;
 * - query strings do not change the matched Express path.
 *
 * Other routes, including `/`, remain globally rate limited.
 *
 * @param {import('express').Request} req Express request.
 * @returns {boolean} True when the request is the health-check endpoint.
 */
function isHealthCheckRequest(req) {
  return req.method === 'GET' && req.path === '/health';
}

/**
 * Creates middleware that applies the configured global API limiter to normal
 * client traffic while allowing infrastructure health checks to pass through
 * without consuming or depending on the client quota.
 *
 * @param {import('express').RequestHandler} rateLimiter Global rate limiter.
 * @returns {import('express').RequestHandler} Rate-limit boundary middleware.
 */
function createRateLimitBoundary(rateLimiter) {
  return (req, res, next) => {
    if (isHealthCheckRequest(req)) {
      next();
      return;
    }

    rateLimiter(req, res, next);
  };
}

/**
 * Middleware ordering is intentional:
 *
 * 1. Security headers
 * 2. CORS
 * 3. Request correlation
 * 4. Structured HTTP logging
 * 5. Bounded request body parsing
 * 6. Global client API rate limiting, excluding GET /health
 * 7. Application routes
 * 8. 404 handling
 * 9. Centralized error handling
 *
 * Correlation and completion logging execute before body parsing so malformed
 * or oversized requests remain observable through the same request-ID and
 * structured-logging contract as normally routed requests.
 */
export function createApp({ rateLimiter = apiRateLimiter } = {}) {
  const app = express();

  /*
   * Client-IP resolution must match the deployment's real reverse-proxy
   * topology because request logging and IP-based rate limiting depend on
   * `req.ip`.
   *
   * Zero preserves Express's direct-client behavior. Positive values trust only
   * the configured number of proxy hops rather than blindly trusting every
   * X-Forwarded-For value.
   */
  app.set('trust proxy', env.TRUST_PROXY_HOPS);

  app.use(helmet());

  app.use(
    cors({
      origin: env.CORS_ORIGIN,
    }),
  );

  /*
   * Correlation is established before any middleware capable of rejecting a
   * request. This ensures malformed JSON, oversized payloads, rate-limit
   * responses, route failures, and successful requests all share the same
   * request-identification contract.
   */
  app.use(requestId);

  /*
   * Completion logging is registered before body parsing so parser failures
   * are observed with their final HTTP status and request identifier.
   *
   * The logger does not inspect request bodies or credentials. Authentication
   * context added later in the lifecycle is still available when the response
   * `finish` event fires.
   */
  app.use(requestLogger);

  /*
   * Request bodies are intentionally bounded to reduce memory-pressure and
   * denial-of-service risk from unexpectedly large payloads.
   *
   * DispatchIQ requests contain structured task and configuration data rather
   * than binary file uploads. Features requiring larger content should use a
   * dedicated upload/storage workflow instead of increasing this global limit.
   */
  app.use(
    express.json({
      limit: REQUEST_BODY_LIMIT,
    }),
  );

  app.use(
    express.urlencoded({
      extended: true,
      limit: REQUEST_BODY_LIMIT,
    }),
  );

  /*
   * Normal client traffic is globally rate limited. GET /health bypasses the
   * client quota so infrastructure monitoring observes actual service health.
   */
  app.use(createRateLimitBoundary(rateLimiter));

  app.use(router);

  app.use(notFound);

  app.use(errorHandler);

  return app;
}

export const app = createApp();
