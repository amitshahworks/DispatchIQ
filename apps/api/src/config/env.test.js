/**
 * @file env.test.js
 * @description Tests DispatchIQ API environment parsing, normalization,
 * defaults, immutability, and security-sensitive configuration validation.
 */

import { describe, expect, it } from 'vitest';

import { parseEnv } from './env.js';

const VALID_JWT_SECRET = 'dispatchiq_test_access_secret_abcdefghijklmnopqrstuvwxyz_123456';

describe('parseEnv', () => {
  it('applies safe development defaults', () => {
    const config = parseEnv({
      JWT_ACCESS_SECRET: VALID_JWT_SECRET,
    });

    expect(config).toEqual({
      NODE_ENV: 'development',
      PORT: 3000,
      CORS_ORIGIN: 'http://localhost:5173',
      JWT_ACCESS_SECRET: VALID_JWT_SECRET,
      JWT_ACCESS_EXPIRES_IN: '15m',
      REFRESH_TOKEN_EXPIRES_DAYS: 7,
      BCRYPT_ROUNDS: 12,
    });
  });

  it('normalizes supplied environment values', () => {
    const config = parseEnv({
      NODE_ENV: 'production',
      PORT: '4000',
      CORS_ORIGIN: 'https://dispatchiq.example.com',
      JWT_ACCESS_SECRET: VALID_JWT_SECRET,
      JWT_ACCESS_EXPIRES_IN: '30m',
      REFRESH_TOKEN_EXPIRES_DAYS: '14',
      BCRYPT_ROUNDS: '13',
    });

    expect(config).toEqual({
      NODE_ENV: 'production',
      PORT: 4000,
      CORS_ORIGIN: 'https://dispatchiq.example.com',
      JWT_ACCESS_SECRET: VALID_JWT_SECRET,
      JWT_ACCESS_EXPIRES_IN: '30m',
      REFRESH_TOKEN_EXPIRES_DAYS: 14,
      BCRYPT_ROUNDS: 13,
    });
  });

  it('rejects an unsupported environment name', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'staging',
        JWT_ACCESS_SECRET: VALID_JWT_SECRET,
      }),
    ).toThrow('Invalid environment configuration.');
  });

  it('rejects a non-positive port', () => {
    expect(() =>
      parseEnv({
        PORT: '0',
        JWT_ACCESS_SECRET: VALID_JWT_SECRET,
      }),
    ).toThrow('Invalid environment configuration.');
  });

  it('rejects a port above the valid TCP range', () => {
    expect(() =>
      parseEnv({
        PORT: '65536',
        JWT_ACCESS_SECRET: VALID_JWT_SECRET,
      }),
    ).toThrow('Invalid environment configuration.');
  });

  it('accepts the highest valid TCP port', () => {
    const config = parseEnv({
      PORT: '65535',
      JWT_ACCESS_SECRET: VALID_JWT_SECRET,
    });

    expect(config.PORT).toBe(65535);
  });

  it('rejects a CORS origin using a non-HTTP protocol', () => {
    expect(() =>
      parseEnv({
        CORS_ORIGIN: 'ftp://dispatchiq.example.com',
        JWT_ACCESS_SECRET: VALID_JWT_SECRET,
      }),
    ).toThrow('Invalid environment configuration.');
  });

  it('rejects a CORS origin containing a path', () => {
    expect(() =>
      parseEnv({
        CORS_ORIGIN: 'https://dispatchiq.example.com/dashboard',
        JWT_ACCESS_SECRET: VALID_JWT_SECRET,
      }),
    ).toThrow('Invalid environment configuration.');
  });

  it('accepts an HTTP origin with an explicit port', () => {
    const config = parseEnv({
      CORS_ORIGIN: 'https://dispatchiq.example.com:8443',
      JWT_ACCESS_SECRET: VALID_JWT_SECRET,
    });

    expect(config.CORS_ORIGIN).toBe('https://dispatchiq.example.com:8443');
  });

  it('rejects a malformed JWT access-token lifetime', () => {
    expect(() =>
      parseEnv({
        JWT_ACCESS_SECRET: VALID_JWT_SECRET,
        JWT_ACCESS_EXPIRES_IN: 'tomorrow',
      }),
    ).toThrow('Invalid environment configuration.');
  });

  it('rejects a zero JWT access-token lifetime', () => {
    expect(() =>
      parseEnv({
        JWT_ACCESS_SECRET: VALID_JWT_SECRET,
        JWT_ACCESS_EXPIRES_IN: '0m',
      }),
    ).toThrow('Invalid environment configuration.');
  });

  it('accepts supported JWT access-token lifetime units', () => {
    for (const duration of ['30s', '15m', '2h', '7d']) {
      const config = parseEnv({
        JWT_ACCESS_SECRET: VALID_JWT_SECRET,
        JWT_ACCESS_EXPIRES_IN: duration,
      });

      expect(config.JWT_ACCESS_EXPIRES_IN).toBe(duration);
    }
  });

  it('rejects a refresh-token lifetime below one day', () => {
    expect(() =>
      parseEnv({
        JWT_ACCESS_SECRET: VALID_JWT_SECRET,
        REFRESH_TOKEN_EXPIRES_DAYS: '0',
      }),
    ).toThrow('Invalid environment configuration.');
  });

  it('rejects an excessive refresh-token lifetime', () => {
    expect(() =>
      parseEnv({
        JWT_ACCESS_SECRET: VALID_JWT_SECRET,
        REFRESH_TOKEN_EXPIRES_DAYS: '91',
      }),
    ).toThrow('Invalid environment configuration.');
  });

  it('accepts the maximum refresh-token lifetime', () => {
    const config = parseEnv({
      JWT_ACCESS_SECRET: VALID_JWT_SECRET,
      REFRESH_TOKEN_EXPIRES_DAYS: '90',
    });

    expect(config.REFRESH_TOKEN_EXPIRES_DAYS).toBe(90);
  });

  it('rejects a JWT secret shorter than 32 characters', () => {
    expect(() =>
      parseEnv({
        JWT_ACCESS_SECRET: 'too-short',
      }),
    ).toThrow('Invalid environment configuration.');
  });

  it('rejects bcrypt rounds below the allowed minimum', () => {
    expect(() =>
      parseEnv({
        JWT_ACCESS_SECRET: VALID_JWT_SECRET,
        BCRYPT_ROUNDS: '9',
      }),
    ).toThrow('Invalid environment configuration.');
  });

  it('rejects bcrypt rounds above the allowed maximum', () => {
    expect(() =>
      parseEnv({
        JWT_ACCESS_SECRET: VALID_JWT_SECRET,
        BCRYPT_ROUNDS: '15',
      }),
    ).toThrow('Invalid environment configuration.');
  });

  it('returns an immutable configuration object', () => {
    const config = parseEnv({
      JWT_ACCESS_SECRET: VALID_JWT_SECRET,
    });

    expect(Object.isFrozen(config)).toBe(true);
  });
});
