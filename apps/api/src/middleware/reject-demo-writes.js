/**
 * @file reject-demo-writes.js
 * @description Middleware and helpers enforcing strict read-only restrictions
 * for the public DispatchIQ demo account (`demo@dispatchiq.dev`).
 */

import { HTTP_STATUS } from '@dispatchiq/shared';

import { env } from '../config/env.js';
import { AppError } from '../utils/app-error.js';

const DEFAULT_DEMO_USER_EMAIL = 'demo@dispatchiq.dev';

/**
 * Returns the normalized email address of the restricted public demo user.
 *
 * @returns {string} Lowercase demo account email.
 */
export function getDemoUserEmail() {
  return (
    env.DEMO_USER_EMAIL ??
    (process.env.DEMO_USER_EMAIL?.trim().toLowerCase() || DEFAULT_DEMO_USER_EMAIL)
  );
}

/**
 * Returns true when the authenticated principal is the public demo account.
 *
 * @param {{ email?: string } | null | undefined} user Authenticated user.
 * @returns {boolean} True when the user matches the public demo email.
 */
export function isDemoAccountUser(user) {
  if (!user || typeof user.email !== 'string') {
    return false;
  }

  return user.email.trim().toLowerCase() === getDemoUserEmail();
}

/**
 * Blocks state-changing operations attempted by the public demo account.
 *
 * @param {string} [message='This action is disabled for the public demo account.']
 * Error message returned in the 403 response.
 * @returns {import('express').RequestHandler} Express middleware.
 */
export function rejectDemoAccountWrites(
  message = 'This action is disabled for the public demo account.',
) {
  return (req, _res, next) => {
    if (isDemoAccountUser(req.user)) {
      return next(
        new AppError(message, HTTP_STATUS.FORBIDDEN, {
          code: 'DEMO_ACCOUNT_READ_ONLY',
        }),
      );
    }

    return next();
  };
}
