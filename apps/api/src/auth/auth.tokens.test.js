/**
 * @file auth.tokens.test.js
 * @description Unit tests for DispatchIQ JWT access-token generation,
 * verification, claim validation, expiration, and algorithm integrity.
 */

import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';

import { env } from '../config/env.js';
import { generateAccessToken, verifyAccessToken } from './auth.tokens.js';

describe('authentication access-token utilities', () => {
  const user = {
    userId: 'user-123',
    role: 'USER',
  };

  it('generates a signed JWT string', () => {
    const token = generateAccessToken(user);

    expect(typeof token).toBe('string');

    expect(token.split('.')).toHaveLength(3);
  });

  it('verifies a generated access token', () => {
    const token = generateAccessToken(user);

    const decoded = verifyAccessToken(token);

    expect(decoded.sub).toBe(user.userId);

    expect(decoded.role).toBe(user.role);

    expect(decoded.iat).toEqual(expect.any(Number));

    expect(decoded.exp).toEqual(expect.any(Number));

    expect(Number.isInteger(decoded.iat)).toBe(true);

    expect(Number.isInteger(decoded.exp)).toBe(true);

    expect(decoded.exp).toBeGreaterThan(decoded.iat);
  });

  it('supports administrator access-token metadata', () => {
    const token = generateAccessToken({
      userId: 'admin-123',
      role: 'ADMIN',
    });

    const decoded = verifyAccessToken(token);

    expect(decoded.sub).toBe('admin-123');

    expect(decoded.role).toBe('ADMIN');
  });

  it('does not include unnecessary user information', () => {
    const token = generateAccessToken(user);

    const decoded = verifyAccessToken(token);

    expect(decoded).not.toHaveProperty('passwordHash');

    expect(decoded).not.toHaveProperty('email');

    expect(decoded).not.toHaveProperty('refreshToken');

    expect(decoded).not.toHaveProperty('userId');
  });

  it('rejects generation without a valid user identifier', () => {
    expect(() =>
      generateAccessToken({
        userId: '   ',
        role: 'USER',
      }),
    ).toThrow('Access token requires a valid userId.');
  });

  it('rejects generation with an unsupported role', () => {
    expect(() =>
      generateAccessToken({
        userId: 'user-123',
        role: 'SUPER_ADMIN',
      }),
    ).toThrow('Access token requires a valid user role.');
  });

  it('rejects a malformed token', () => {
    expect(() => verifyAccessToken('not-a-valid-jwt')).toThrow();
  });

  it('rejects a token signed with a different secret', () => {
    const token = jwt.sign(
      {
        role: user.role,
      },
      'different_test_secret_abcdefghijklmnopqrstuvwxyz_123456',
      {
        algorithm: 'HS256',
        expiresIn: '15m',
        subject: user.userId,
      },
    );

    expect(() => verifyAccessToken(token)).toThrow();
  });

  it('rejects an expired token', () => {
    const expiredToken = jwt.sign(
      {
        role: user.role,
      },
      env.JWT_ACCESS_SECRET,
      {
        algorithm: 'HS256',
        expiresIn: -1,
        subject: user.userId,
      },
    );

    expect(() => verifyAccessToken(expiredToken)).toThrow();
  });

  it('rejects a validly signed token missing the role claim', () => {
    const token = jwt.sign({}, env.JWT_ACCESS_SECRET, {
      algorithm: 'HS256',
      expiresIn: '15m',
      subject: user.userId,
    });

    expect(() => verifyAccessToken(token)).toThrow('Access token contains invalid claims.');
  });

  it('rejects a validly signed token with an unsupported role', () => {
    const token = jwt.sign(
      {
        role: 'SUPER_ADMIN',
      },
      env.JWT_ACCESS_SECRET,
      {
        algorithm: 'HS256',
        expiresIn: '15m',
        subject: user.userId,
      },
    );

    expect(() => verifyAccessToken(token)).toThrow('Access token contains invalid claims.');
  });

  it('rejects a validly signed token without a subject claim', () => {
    const token = jwt.sign(
      {
        role: 'USER',
      },
      env.JWT_ACCESS_SECRET,
      {
        algorithm: 'HS256',
        expiresIn: '15m',
      },
    );

    expect(() => verifyAccessToken(token)).toThrow('Access token contains invalid claims.');
  });

  it('rejects a validly signed token with an empty subject claim', () => {
    const token = jwt.sign(
      {
        role: 'USER',
      },
      env.JWT_ACCESS_SECRET,
      {
        algorithm: 'HS256',
        expiresIn: '15m',
        subject: '   ',
      },
    );

    expect(() => verifyAccessToken(token)).toThrow('Access token contains invalid claims.');
  });

  it('rejects a signed token without an expiration claim', () => {
    const token = jwt.sign(
      {
        role: 'USER',
      },
      env.JWT_ACCESS_SECRET,
      {
        algorithm: 'HS256',
        subject: user.userId,
      },
    );

    expect(() => verifyAccessToken(token)).toThrow('Access token contains invalid claims.');
  });

  it('rejects a signed token without an issued-at claim', () => {
    const token = jwt.sign(
      {
        role: 'USER',
        exp: Math.floor(Date.now() / 1000) + 900,
      },
      env.JWT_ACCESS_SECRET,
      {
        algorithm: 'HS256',
        subject: user.userId,
        noTimestamp: true,
      },
    );

    expect(() => verifyAccessToken(token)).toThrow('Access token contains invalid claims.');
  });
});
