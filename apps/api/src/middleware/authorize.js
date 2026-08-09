/**
 * @file authorize.js
 * @description Role-based authorization middleware for protected DispatchIQ
 * routes.
 *
 * Authentication establishes who the requester is. This middleware performs
 * the separate authorization decision by checking whether the authenticated
 * user's current database-backed role is permitted to access the requested
 * operation.
 *
 * Route configuration is validated eagerly so unsupported role names fail
 * during application setup rather than silently creating inaccessible routes.
 */

import { HTTP_STATUS } from '@dispatchiq/shared';

import { AppError } from '../utils/app-error.js';

const SUPPORTED_USER_ROLES = Object.freeze(['ADMIN', 'USER']);

/**
 * Determines whether a role is supported by the DispatchIQ authorization
 * model.
 *
 * @param {unknown} role Candidate role.
 * @returns {boolean} True when the role is a canonical DispatchIQ role.
 */
function isSupportedUserRole(role) {
  return typeof role === 'string' && SUPPORTED_USER_ROLES.includes(role);
}

/**
 * Creates middleware that permits only the supplied user roles.
 *
 * This middleware must be registered after authentication middleware because
 * it relies on the safe, database-backed user object assigned to `req.user`.
 *
 * Route configuration fails immediately when no roles are supplied or when
 * an unsupported role is configured. This prevents typographical mistakes or
 * stale role names from silently creating routes that no valid user can
 * access.
 *
 * @param {...string} allowedRoles Roles permitted to access the route.
 * @returns {import('express').RequestHandler} Express authorization middleware.
 * @throws {Error} When no permitted roles are supplied or when any configured
 * role is unsupported.
 *
 * @example
 * router.get(
 *   '/admin',
 *   authenticate,
 *   authorize('ADMIN'),
 *   adminController,
 * );
 */
export function authorize(...allowedRoles) {
  if (allowedRoles.length === 0) {
    throw new Error('authorize() requires at least one permitted role.');
  }

  const invalidRole = allowedRoles.find((role) => !isSupportedUserRole(role));

  if (invalidRole !== undefined) {
    throw new Error(`authorize() received unsupported role "${String(invalidRole)}".`);
  }

  const permittedRoles = new Set(allowedRoles);

  return (req, _res, next) => {
    if (!req.user) {
      next(
        new AppError('Authentication is required.', HTTP_STATUS.UNAUTHORIZED, {
          code: 'AUTHENTICATION_REQUIRED',
        }),
      );

      return;
    }

    if (!permittedRoles.has(req.user.role)) {
      next(
        new AppError('You do not have permission to perform this action.', HTTP_STATUS.FORBIDDEN, {
          code: 'INSUFFICIENT_PERMISSIONS',
        }),
      );

      return;
    }

    next();
  };
}
