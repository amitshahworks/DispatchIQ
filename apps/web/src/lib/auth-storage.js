/**
 * @file auth-storage.js
 * @description Session token management for DispatchIQ.
 *
 * Security tradeoffs documented per backend contract:
 * - The DispatchIQ API returns both `accessToken` (short-lived JWT) and
 *   `refreshToken` (opaque revocable token) in JSON response bodies rather than
 *   Set-Cookie HttpOnly headers.
 * - `accessToken` is kept strictly in module memory (never written to
 *   localStorage or sessionStorage).
 * - To support safe page-reload session restoration within a browser tab
 *   without persisting credentials across browser restarts like localStorage,
 *   the opaque `refreshToken` is held in `sessionStorage` when available and
 *   cleared immediately upon logout, expiration, or failed rotation.
 */

const REFRESH_TOKEN_STORAGE_KEY = 'dispatchiq.session.refresh_token';

let inMemoryAccessToken = null;
let inMemoryRefreshToken = null;

function getSessionStorage() {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    return null;
  }

  return null;
}

export function getAccessToken() {
  return inMemoryAccessToken;
}

export function getRefreshToken() {
  if (inMemoryRefreshToken) {
    return inMemoryRefreshToken;
  }

  const storage = getSessionStorage();
  const stored = storage?.getItem(REFRESH_TOKEN_STORAGE_KEY) ?? null;

  if (stored) {
    inMemoryRefreshToken = stored;
  }

  return stored;
}

export function setSessionTokens({ accessToken, refreshToken }) {
  inMemoryAccessToken = accessToken ?? null;
  inMemoryRefreshToken = refreshToken ?? null;

  const storage = getSessionStorage();

  if (storage) {
    if (refreshToken) {
      storage.setItem(REFRESH_TOKEN_STORAGE_KEY, refreshToken);
    } else {
      storage.removeItem(REFRESH_TOKEN_STORAGE_KEY);
    }
  }
}

export function clearSessionTokens() {
  inMemoryAccessToken = null;
  inMemoryRefreshToken = null;

  const storage = getSessionStorage();
  storage?.removeItem(REFRESH_TOKEN_STORAGE_KEY);
}
