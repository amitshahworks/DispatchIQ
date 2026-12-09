/**
 * @file env.test.js
 * @description Tests DispatchIQ API environment parsing, normalization,
 * defaults, immutability, networking, rate limiting, and security-sensitive
 * configuration validation.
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

      TRUST_PROXY_HOPS: 0,

      JWT_ACCESS_SECRET: VALID_JWT_SECRET,

      JWT_ACCESS_EXPIRES_IN: '15m',

      REFRESH_TOKEN_EXPIRES_DAYS: 7,

      BCRYPT_ROUNDS: 12,

      API_RATE_LIMIT_WINDOW_MS: 60_000,

      API_RATE_LIMIT_MAX_REQUESTS: 120,

      LOGIN_RATE_LIMIT_WINDOW_MS: 900_000,

      LOGIN_RATE_LIMIT_MAX_REQUESTS: 10,

      REGISTRATION_RATE_LIMIT_WINDOW_MS: 3_600_000,

      REGISTRATION_RATE_LIMIT_MAX_REQUESTS: 5,

      REFRESH_RATE_LIMIT_WINDOW_MS: 900_000,

      REFRESH_RATE_LIMIT_MAX_REQUESTS: 60,

      WORKER_HEARTBEAT_INTERVAL_MS: 10_000,

      WORKER_STALE_AFTER_MS: 30_000,
    });
  });

  it('normalizes supplied environment values', () => {
    const config = parseEnv({
      NODE_ENV: 'production',

      PORT: '4000',

      CORS_ORIGIN: 'https://dispatchiq.example.com',

      TRUST_PROXY_HOPS: '1',

      JWT_ACCESS_SECRET: VALID_JWT_SECRET,

      JWT_ACCESS_EXPIRES_IN: '30m',

      REFRESH_TOKEN_EXPIRES_DAYS: '14',

      BCRYPT_ROUNDS: '13',

      API_RATE_LIMIT_WINDOW_MS: '120000',

      API_RATE_LIMIT_MAX_REQUESTS: '240',

      LOGIN_RATE_LIMIT_WINDOW_MS: '600000',

      LOGIN_RATE_LIMIT_MAX_REQUESTS: '8',

      REGISTRATION_RATE_LIMIT_WINDOW_MS: '1800000',

      REGISTRATION_RATE_LIMIT_MAX_REQUESTS: '4',

      REFRESH_RATE_LIMIT_WINDOW_MS: '300000',

      REFRESH_RATE_LIMIT_MAX_REQUESTS: '30',

      WORKER_HEARTBEAT_INTERVAL_MS: '15000',

      WORKER_STALE_AFTER_MS: '45000',
    });

    expect(config).toEqual({
      NODE_ENV: 'production',

      PORT: 4000,

      CORS_ORIGIN: 'https://dispatchiq.example.com',

      TRUST_PROXY_HOPS: 1,

      JWT_ACCESS_SECRET: VALID_JWT_SECRET,

      JWT_ACCESS_EXPIRES_IN: '30m',

      REFRESH_TOKEN_EXPIRES_DAYS: 14,

      BCRYPT_ROUNDS: 13,

      API_RATE_LIMIT_WINDOW_MS: 120_000,

      API_RATE_LIMIT_MAX_REQUESTS: 240,

      LOGIN_RATE_LIMIT_WINDOW_MS: 600_000,

      LOGIN_RATE_LIMIT_MAX_REQUESTS: 8,

      REGISTRATION_RATE_LIMIT_WINDOW_MS: 1_800_000,

      REGISTRATION_RATE_LIMIT_MAX_REQUESTS: 4,

      REFRESH_RATE_LIMIT_WINDOW_MS: 300_000,

      REFRESH_RATE_LIMIT_MAX_REQUESTS: 30,

      WORKER_HEARTBEAT_INTERVAL_MS: 15_000,

      WORKER_STALE_AFTER_MS: 45_000,
    });
  });

  it('rejects WORKER_STALE_AFTER_MS when it does not exceed WORKER_HEARTBEAT_INTERVAL_MS', () => {
    expect(() =>
      parseEnv({
        JWT_ACCESS_SECRET: VALID_JWT_SECRET,
        WORKER_HEARTBEAT_INTERVAL_MS: '10000',
        WORKER_STALE_AFTER_MS: '10000',
      }),
    ).toThrow('Invalid environment configuration.');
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

  describe('trusted proxy configuration', () => {
    it('defaults to no trusted proxy hops', () => {
      const config = parseEnv({
        JWT_ACCESS_SECRET: VALID_JWT_SECRET,
      });

      expect(config.TRUST_PROXY_HOPS).toBe(0);
    });

    it('accepts a configured trusted proxy hop count', () => {
      const config = parseEnv({
        TRUST_PROXY_HOPS: '1',

        JWT_ACCESS_SECRET: VALID_JWT_SECRET,
      });

      expect(config.TRUST_PROXY_HOPS).toBe(1);
    });

    it('rejects a negative trusted proxy hop count', () => {
      expect(() =>
        parseEnv({
          TRUST_PROXY_HOPS: '-1',

          JWT_ACCESS_SECRET: VALID_JWT_SECRET,
        }),
      ).toThrow('Invalid environment configuration.');
    });

    it('rejects an excessive trusted proxy hop count', () => {
      expect(() =>
        parseEnv({
          TRUST_PROXY_HOPS: '11',

          JWT_ACCESS_SECRET: VALID_JWT_SECRET,
        }),
      ).toThrow('Invalid environment configuration.');
    });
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

  describe('rate-limit configuration', () => {
    it.each([
      'API_RATE_LIMIT_WINDOW_MS',
      'LOGIN_RATE_LIMIT_WINDOW_MS',
      'REGISTRATION_RATE_LIMIT_WINDOW_MS',
      'REFRESH_RATE_LIMIT_WINDOW_MS',
    ])('rejects an invalid %s window', (variableName) => {
      expect(() =>
        parseEnv({
          JWT_ACCESS_SECRET: VALID_JWT_SECRET,

          [variableName]: '0',
        }),
      ).toThrow('Invalid environment configuration.');
    });

    it.each([
      'API_RATE_LIMIT_MAX_REQUESTS',
      'LOGIN_RATE_LIMIT_MAX_REQUESTS',
      'REGISTRATION_RATE_LIMIT_MAX_REQUESTS',
      'REFRESH_RATE_LIMIT_MAX_REQUESTS',
    ])('rejects an invalid %s allowance', (variableName) => {
      expect(() =>
        parseEnv({
          JWT_ACCESS_SECRET: VALID_JWT_SECRET,

          [variableName]: '0',
        }),
      ).toThrow('Invalid environment configuration.');
    });

    it('rejects a rate-limit window above one day', () => {
      expect(() =>
        parseEnv({
          JWT_ACCESS_SECRET: VALID_JWT_SECRET,

          API_RATE_LIMIT_WINDOW_MS: '86400001',
        }),
      ).toThrow('Invalid environment configuration.');
    });

    it('rejects an excessive rate-limit allowance', () => {
      expect(() =>
        parseEnv({
          JWT_ACCESS_SECRET: VALID_JWT_SECRET,

          API_RATE_LIMIT_MAX_REQUESTS: '100001',
        }),
      ).toThrow('Invalid environment configuration.');
    });
  });

  it('returns an immutable configuration object', () => {
    const config = parseEnv({
      JWT_ACCESS_SECRET: VALID_JWT_SECRET,
    });

    expect(Object.isFrozen(config)).toBe(true);
  });
});
