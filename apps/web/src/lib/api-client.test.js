// @vitest-environment jsdom
import '../test/setup.js';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ApiError,
  apiRequest,
  resetApiClientStateForTests,
  setOnSessionExpired,
} from './api-client.js';
import {
  clearSessionTokens,
  getAccessToken,
  getRefreshToken,
  setSessionTokens,
} from './auth-storage.js';

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('api-client', () => {
  beforeEach(() => {
    clearSessionTokens();
    resetApiClientStateForTests();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    clearSessionTokens();
    resetApiClientStateForTests();
  });

  it('uses single-flight refresh token rotation across concurrent 401 responses', async () => {
    setSessionTokens({ accessToken: 'expired-access', refreshToken: 'refresh-v1' });

    let refreshCount = 0;
    const fetchMock = vi.fn(async (url, init = {}) => {
      if (url.endsWith('/api/v1/auth/refresh')) {
        refreshCount += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return jsonResponse(200, {
          success: true,
          data: {
            accessToken: 'fresh-access',
            refreshToken: 'refresh-v2',
          },
        });
      }

      const authHeader = init.headers?.Authorization;
      if (authHeader === 'Bearer expired-access') {
        return jsonResponse(401, {
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Expired token' },
        });
      }

      if (authHeader === 'Bearer fresh-access') {
        return jsonResponse(200, {
          success: true,
          data: { path: url },
        });
      }

      return jsonResponse(500, { success: false, error: { message: 'Unexpected auth header' } });
    });

    vi.stubGlobal('fetch', fetchMock);

    const [resA, resB] = await Promise.all([
      apiRequest('/api/v1/jobs'),
      apiRequest('/api/v1/api-keys'),
    ]);

    expect(refreshCount).toBe(1);
    expect(resA.path).toContain('/api/v1/jobs');
    expect(resB.path).toContain('/api/v1/api-keys');
    expect(getAccessToken()).toBe('fresh-access');
    expect(getRefreshToken()).toBe('refresh-v2');
  });

  it('retries failed authenticated requests at most once when refreshed token still returns 401', async () => {
    setSessionTokens({ accessToken: 'old-access', refreshToken: 'refresh-v1' });
    const expiredSpy = vi.fn();
    setOnSessionExpired(expiredSpy);

    const fetchMock = vi.fn(async (url) => {
      if (url.endsWith('/api/v1/auth/refresh')) {
        return jsonResponse(200, {
          success: true,
          data: {
            accessToken: 'still-rejected-access',
            refreshToken: 'refresh-v2',
          },
        });
      }
      return jsonResponse(401, {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Still unauthorized' },
      });
    });

    vi.stubGlobal('fetch', fetchMock);

    await expect(apiRequest('/api/v1/jobs')).rejects.toMatchObject({
      name: 'ApiError',
      status: 401,
      code: 'UNAUTHORIZED',
    });

    // 1 initial attempt + 1 refresh + 1 retry = 3 fetch calls (no infinite refresh loop)
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(expiredSpy).not.toHaveBeenCalled();
  });

  it('clears tokens and notifies session expiration when refresh fails', async () => {
    setSessionTokens({ accessToken: 'old-access', refreshToken: 'bad-refresh' });
    const expiredSpy = vi.fn();
    setOnSessionExpired(expiredSpy);

    const fetchMock = vi.fn(async (url) => {
      if (url.endsWith('/api/v1/auth/refresh')) {
        return jsonResponse(401, {
          success: false,
          error: { code: 'INVALID_REFRESH_TOKEN', message: 'Refresh token revoked' },
        });
      }
      return jsonResponse(401, {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Expired' },
      });
    });

    vi.stubGlobal('fetch', fetchMock);

    await expect(apiRequest('/api/v1/auth/me')).rejects.toMatchObject({
      status: 401,
      code: 'INVALID_REFRESH_TOKEN',
    });

    expect(expiredSpy).toHaveBeenCalledTimes(1);
    expect(getAccessToken()).toBeNull();
    expect(getRefreshToken()).toBeNull();
  });

  it('does not clear session tokens when refresh fails due to rate limit (429)', async () => {
    setSessionTokens({ accessToken: 'old-access', refreshToken: 'valid-refresh' });
    const expiredSpy = vi.fn();
    setOnSessionExpired(expiredSpy);

    const fetchMock = vi.fn(async (url) => {
      if (url.endsWith('/api/v1/auth/refresh')) {
        return jsonResponse(429, {
          success: false,
          error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many requests' },
        });
      }
      return jsonResponse(401, {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Expired' },
      });
    });

    vi.stubGlobal('fetch', fetchMock);

    await expect(apiRequest('/api/v1/auth/me')).rejects.toMatchObject({
      status: 429,
      code: 'RATE_LIMIT_EXCEEDED',
    });

    expect(expiredSpy).not.toHaveBeenCalled();
    expect(getRefreshToken()).toBe('valid-refresh');
  });

  it('does not attempt refresh on /api/v1/auth/login 401 failures', async () => {
    setSessionTokens({ accessToken: null, refreshToken: 'existing-refresh' });

    const fetchMock = vi.fn(async () =>
      jsonResponse(401, {
        success: false,
        error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' },
      }),
    );

    vi.stubGlobal('fetch', fetchMock);

    await expect(
      apiRequest('/api/v1/auth/login', {
        method: 'POST',
        body: { email: 'user@example.com', password: 'wrong' },
        auth: false,
      }),
    ).rejects.toThrow('Invalid email or password.');

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('normalizes 422 validation errors, 429 rate limit errors, and network failures', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(422, {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Validation failed',
            details: { fieldErrors: { email: ['Recipient must be a valid email'] } },
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(429, {
          success: false,
          error: { message: 'Too many requests' },
        }),
      )
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));

    vi.stubGlobal('fetch', fetchMock);

    await expect(apiRequest('/api/v1/jobs', { auth: false })).rejects.toMatchObject({
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Recipient must be a valid email',
    });

    await expect(apiRequest('/api/v1/jobs', { auth: false })).rejects.toMatchObject({
      status: 429,
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many requests',
    });

    await expect(apiRequest('/api/v1/jobs', { auth: false })).rejects.toBeInstanceOf(ApiError);
  });
});
