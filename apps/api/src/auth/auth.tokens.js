/**
 * @file auth.tokens.js
 * @description Creates and verifies short-lived JWT access tokens for
 * DispatchIQ authentication.
 *
 * This module handles access tokens only. Refresh tokens are opaque random
 * credentials managed separately by the refresh-token subsystem.
 *
 * JWT claims provide authenticated identity metadata, but database state
 * remains authoritative for authorization. Authentication middleware reloads
 * the current user before exposing `req.user`, so a role change takes effect
 * without waiting for an older access token to expire.
 */

import jwt from 'jsonwebtoken';

import { env } from '../config/env.js';

const ACCESS_TOKEN_ALGORITHM = 'HS256';

const SUPPORTED_USER_ROLES = Object.freeze(['ADMIN', 'USER']);

/**
 * Determines whether a value is one of the canonical DispatchIQ user roles.
 *
 * @param {unknown} role Candidate role.
 * @returns {boolean} True when the role is supported.
 */
function isSupportedUserRole(role) {
  return typeof role === 'string' && SUPPORTED_USER_ROLES.includes(role);
}

/**
 * Creates a signed access token for an authenticated user.
 *
 * The user ID is stored in the standard JWT `sub` claim. The user's current
 * role is included as authentication metadata, but downstream authorization
 * must use the database-backed user resolved by authentication middleware
 * rather than trusting the role claim as authoritative state.
 *
 * @param {{
 *   userId: string,
 *   role: 'ADMIN' | 'USER'
 * }} payload Authenticated user metadata.
 * @returns {string} Signed JWT access token.
 * @throws {Error} When supplied token metadata is invalid.
 */
export function generateAccessToken({ userId, role }) {
  if (typeof userId !== 'string' || userId.trim().length === 0) {
    throw new Error('Access token requires a valid userId.');
  }

  if (!isSupportedUserRole(role)) {
    throw new Error('Access token requires a valid user role.');
  }

  return jwt.sign(
    {
      role,
    },
    env.JWT_ACCESS_SECRET,
    {
      algorithm: ACCESS_TOKEN_ALGORITHM,

      expiresIn: env.JWT_ACCESS_EXPIRES_IN,

      subject: userId,
    },
  );
}

/**
 * Verifies an access token and returns its authenticated claims.
 *
 * Verification requires:
 *
 * - a valid HS256 signature;
 * - an unexpired token;
 * - a non-empty subject claim;
 * - a canonical DispatchIQ user role;
 * - numeric issued-at and expiration timestamps.
 *
 * Role metadata remains non-authoritative. Authentication middleware reloads
 * the referenced user from PostgreSQL and authorization uses that current
 * database-backed user state.
 *
 * @param {string} token JWT access token supplied by the client.
 * @returns {{
 *   sub: string,
 *   role: 'ADMIN' | 'USER',
 *   iat: number,
 *   exp: number
 * }} Verified access-token claims.
 * @throws {Error} When the token is invalid, malformed, expired, or missing
 * required claims.
 */
export function verifyAccessToken(token) {
  const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
    algorithms: [ACCESS_TOKEN_ALGORITHM],
  });

  if (
    typeof decoded === 'string' ||
    typeof decoded.sub !== 'string' ||
    decoded.sub.trim().length === 0 ||
    !isSupportedUserRole(decoded.role) ||
    !Number.isInteger(decoded.iat) ||
    !Number.isInteger(decoded.exp)
  ) {
    throw new Error('Access token contains invalid claims.');
  }

  return decoded;
}
