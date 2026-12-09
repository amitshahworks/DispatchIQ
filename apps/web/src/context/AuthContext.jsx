import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

import { authApi, refreshSessionTokens, setOnSessionExpired } from '../lib/api-client.js';
import { clearSessionTokens, getRefreshToken, setSessionTokens } from '../lib/auth-storage.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [status, setStatus] = useState('loading'); // 'loading' | 'authenticated' | 'unauthenticated'

  useEffect(() => {
    setOnSessionExpired(() => {
      setUser(null);
      setStatus('unauthenticated');
    });

    return () => {
      setOnSessionExpired(null);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function restoreSession() {
      const existingRefreshToken = getRefreshToken();

      if (!existingRefreshToken) {
        if (!cancelled) {
          setUser(null);
          setStatus('unauthenticated');
        }
        return;
      }

      try {
        await refreshSessionTokens();
        const me = await authApi.me();

        if (!cancelled) {
          setUser(me.user);
          setStatus('authenticated');
        }
      } catch {
        clearSessionTokens();
        if (!cancelled) {
          setUser(null);
          setStatus('unauthenticated');
        }
      }
    }

    void restoreSession();

    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(async ({ email, password }) => {
    const result = await authApi.login({ email, password });
    setSessionTokens({
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
    });
    setUser(result.user);
    setStatus('authenticated');
    return result.user;
  }, []);

  const register = useCallback(async ({ email, password }) => {
    const result = await authApi.register({ email, password });
    setSessionTokens({
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
    });
    setUser(result.user);
    setStatus('authenticated');
    return result.user;
  }, []);

  const logout = useCallback(async () => {
    const refreshToken = getRefreshToken();

    clearSessionTokens();
    setUser(null);
    setStatus('unauthenticated');

    if (refreshToken) {
      try {
        await authApi.logout(refreshToken);
      } catch {
        // Logout clears local state immediately even if token was already revoked.
      }
    }
  }, []);

  const value = useMemo(
    () => ({
      user,
      status,
      isAuthenticated: status === 'authenticated' && Boolean(user),
      isAdmin: user?.role === 'ADMIN',
      login,
      register,
      logout,
    }),
    [user, status, login, register, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider.');
  }
  return ctx;
}
