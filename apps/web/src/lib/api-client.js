/**
 * @file api-client.js
 * @description Centralized HTTP client for the DispatchIQ API.
 *
 * Supports:
 * - Configurable VITE_API_BASE_URL (or relative Vite proxy paths by default).
 * - Automatic Bearer access-token injection.
 * - Single-flight refresh-token rotation for concurrent 401 responses.
 * - At-most-once authenticated request retry after token refresh.
 * - Prevention of refresh loops on `/auth/refresh` and `/auth/login`.
 * - Normalized DispatchIQ operational error objects (`ApiError`).
 */

import {
  clearSessionTokens,
  getAccessToken,
  getRefreshToken,
  setSessionTokens,
} from './auth-storage.js';

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'API_ERROR', details = null, requestId = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }
}

function getApiBaseUrl() {
  const configured = import.meta.env?.VITE_API_BASE_URL?.trim() ?? '';
  return configured.replace(/\/+$/, '');
}

function buildUrl(path, query) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const baseUrl = getApiBaseUrl();
  const urlString = `${baseUrl}${normalizedPath}`;

  if (!query || typeof query !== 'object') {
    return urlString;
  }

  const params = new URLSearchParams();

  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      params.set(key, String(value));
    }
  }

  const serialized = params.toString();
  return serialized ? `${urlString}?${serialized}` : urlString;
}

function extractFieldErrorsMessage(details) {
  if (!details || typeof details !== 'object') {
    return null;
  }

  const formErrors = Array.isArray(details.formErrors) ? details.formErrors.filter(Boolean) : [];
  if (formErrors.length > 0) {
    return formErrors[0];
  }

  if (details.fieldErrors && typeof details.fieldErrors === 'object') {
    for (const messages of Object.values(details.fieldErrors)) {
      if (Array.isArray(messages) && messages.length > 0) {
        return messages[0];
      }
    }
  }

  return null;
}

async function parseResponseBody(response) {
  const contentType = response.headers?.get?.('content-type') ?? '';

  if (contentType.includes('application/json')) {
    return response.json();
  }

  const text = await response.text();
  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

let activeRefreshPromise = null;
let sessionExpiredListener = null;

export function setOnSessionExpired(listener) {
  sessionExpiredListener = typeof listener === 'function' ? listener : null;
}

function notifySessionExpired() {
  clearSessionTokens();
  sessionExpiredListener?.();
}

export function resetApiClientStateForTests() {
  activeRefreshPromise = null;
  sessionExpiredListener = null;
}

/**
 * Performs single-flight refresh-token rotation. Concurrent 401 callers share
 * the same in-flight `/api/v1/auth/refresh` request.
 */
export async function refreshSessionTokens() {
  if (activeRefreshPromise) {
    return activeRefreshPromise;
  }

  const currentRefreshToken = getRefreshToken();

  if (!currentRefreshToken) {
    notifySessionExpired();
    throw new ApiError('Your session has expired. Please sign in again.', {
      status: 401,
      code: 'SESSION_EXPIRED',
    });
  }

  activeRefreshPromise = (async () => {
    let response;

    try {
      response = await fetch(buildUrl('/api/v1/auth/refresh'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          refreshToken: currentRefreshToken,
        }),
      });
    } catch {
      throw new ApiError('Unable to reach the DispatchIQ API server.', {
        status: 0,
        code: 'NETWORK_ERROR',
      });
    }

    const payload = await parseResponseBody(response);

    if (!response.ok || !payload?.success) {
      const errorInfo = payload?.error ?? {};
      const isAuthRejection =
        response.status === 400 || response.status === 401 || response.status === 403;

      if (isAuthRejection) {
        notifySessionExpired();
      }

      throw new ApiError(
        errorInfo.message ||
          (response.status === 429
            ? 'Rate limit exceeded while refreshing session. Please wait before retrying.'
            : 'Your session has expired. Please sign in again.'),
        {
          status: response.status,
          code:
            errorInfo.code ||
            (response.status === 429 ? 'RATE_LIMIT_EXCEEDED' : 'INVALID_REFRESH_TOKEN'),
          details: errorInfo.details ?? null,
          requestId: errorInfo.requestId ?? null,
        },
      );
    }

    const tokens = payload.data;
    setSessionTokens({
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    });

    return tokens;
  })();

  try {
    return await activeRefreshPromise;
  } finally {
    activeRefreshPromise = null;
  }
}

const NO_REFRESH_PATHS = new Set([
  '/api/v1/auth/login',
  '/api/v1/auth/register',
  '/api/v1/auth/refresh',
  '/api/v1/auth/logout',
]);

/**
 * Executes an HTTP request against the DispatchIQ API.
 */
export async function apiRequest(
  path,
  { method = 'GET', body, query, auth = true, signal, _hasRetried = false } = {},
) {
  const headers = {};

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (auth) {
    const token = getAccessToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }

  let response;

  try {
    response = await fetch(buildUrl(path, query), {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw error;
    }

    throw new ApiError('Network error while connecting to DispatchIQ API.', {
      status: 0,
      code: 'NETWORK_ERROR',
    });
  }

  const payload = await parseResponseBody(response);

  if (response.status === 401 && auth && !_hasRetried && !NO_REFRESH_PATHS.has(path)) {
    const refreshToken = getRefreshToken();

    if (refreshToken) {
      await refreshSessionTokens();
      return apiRequest(path, {
        method,
        body,
        query,
        auth,
        signal,
        _hasRetried: true,
      });
    }

    notifySessionExpired();
  }

  if (!response.ok || payload?.success === false) {
    const errorInfo = payload?.error ?? {};
    const detailMessage = extractFieldErrorsMessage(errorInfo.details);
    const message =
      response.status === 429
        ? errorInfo.message || 'Rate limit exceeded. Please wait before retrying.'
        : detailMessage && errorInfo.code === 'VALIDATION_ERROR'
          ? detailMessage
          : errorInfo.message || `Request failed with status ${response.status}.`;

    throw new ApiError(message, {
      status: response.status,
      code: errorInfo.code || (response.status === 429 ? 'RATE_LIMIT_EXCEEDED' : 'API_ERROR'),
      details: errorInfo.details ?? null,
      requestId: errorInfo.requestId ?? null,
    });
  }

  return payload?.data ?? payload;
}

export const authApi = {
  register(input) {
    return apiRequest('/api/v1/auth/register', { method: 'POST', body: input, auth: false });
  },
  login(input) {
    return apiRequest('/api/v1/auth/login', { method: 'POST', body: input, auth: false });
  },
  refresh(refreshToken) {
    return apiRequest('/api/v1/auth/refresh', {
      method: 'POST',
      body: { refreshToken },
      auth: false,
    });
  },
  logout(refreshToken) {
    return apiRequest('/api/v1/auth/logout', {
      method: 'POST',
      body: { refreshToken },
      auth: false,
    });
  },
  me() {
    return apiRequest('/api/v1/auth/me');
  },
};

export const jobsApi = {
  list(query, options) {
    return apiRequest('/api/v1/jobs', { ...options, query });
  },
  get(jobId, options) {
    return apiRequest(`/api/v1/jobs/${jobId}`, options);
  },
  create(input) {
    return apiRequest('/api/v1/jobs', { method: 'POST', body: input });
  },
  cancel(jobId) {
    return apiRequest(`/api/v1/jobs/${jobId}/cancel`, { method: 'POST' });
  },
  listDeadLetter(query, options) {
    return apiRequest('/api/v1/jobs/dead-letter', { ...options, query });
  },
  retryDeadLetter(jobId) {
    return apiRequest(`/api/v1/jobs/${jobId}/retry`, { method: 'POST' });
  },
};

export const apiKeysApi = {
  list(options) {
    return apiRequest('/api/v1/api-keys', options);
  },
  create(input) {
    return apiRequest('/api/v1/api-keys', { method: 'POST', body: input });
  },
  revoke(apiKeyId) {
    return apiRequest(`/api/v1/api-keys/${apiKeyId}/revoke`, { method: 'POST' });
  },
};

export const adminApi = {
  getMetrics(options) {
    return apiRequest('/api/v1/metrics', options);
  },
  getDashboardOverview(options) {
    return apiRequest('/api/v1/dashboard/overview', options);
  },
  getSystemHealth(options) {
    return apiRequest('/api/v1/dashboard/system-health', options);
  },
  listWorkers(query, options) {
    return apiRequest('/api/v1/workers', { ...options, query });
  },
  getWorkerHealth(options) {
    return apiRequest('/api/v1/workers/health', options);
  },
  getWorker(workerId, options) {
    return apiRequest(`/api/v1/workers/${workerId}`, options);
  },
};
