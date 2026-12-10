// @vitest-environment jsdom
import '../test/setup.js';

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockAuth = {
  user: null,
  status: 'unauthenticated',
  isAuthenticated: false,
  isAdmin: false,
  login: vi.fn(),
  register: vi.fn(),
  logout: vi.fn(),
};

vi.mock('../context/AuthContext.jsx', () => ({
  AuthProvider: ({ children }) => children,
  useAuth: () => mockAuth,
}));

vi.mock('../context/ToastContext.jsx', () => ({
  ToastProvider: ({ children }) => children,
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock('../lib/api-client.js', () => ({
  jobsApi: {
    list: vi.fn(async () => ({
      items: [],
      pagination: { page: 1, limit: 8, totalItems: 0, totalPages: 0 },
    })),
    listDeadLetter: vi.fn(async () => ({
      items: [],
      pagination: { page: 1, limit: 5, totalItems: 0, totalPages: 0 },
    })),
  },
  apiKeysApi: {
    list: vi.fn(async () => []),
  },
  adminApi: {
    getSystemHealth: vi.fn(async () => ({
      generatedAt: new Date().toISOString(),
      status: 'healthy',
      queue: { status: 'healthy', claimable: 0, pending: 0, failed: 0, deadLetter: 0 },
      workers: { status: 'healthy', active: 1, stale: 0 },
      execution: { status: 'healthy', successRate: 100, failureRate: 0, timeoutRate: 0 },
    })),
    getDashboardOverview: vi.fn(async () => ({
      generatedAt: new Date().toISOString(),
      queue: {
        total: 0,
        scheduled: 0,
        queued: 0,
        processing: 0,
        retrying: 0,
        completed: 0,
        failed: 0,
        deadLetter: 0,
        cancelled: 0,
        pending: 0,
        claimable: 0,
        oldestClaimableJobAgeMs: null,
      },
      workers: {
        total: 1,
        starting: 0,
        online: 1,
        busy: 0,
        unhealthy: 0,
        offline: 0,
        stopping: 0,
        active: 1,
        available: 1,
        stale: 0,
      },
      execution: {
        totalAttempts: 0,
        processing: 0,
        completed: 0,
        failed: 0,
        timedOut: 0,
        successRate: 0,
        failureRate: 0,
        timeoutRate: 0,
        averageDurationMs: null,
        averageAttemptsPerJob: 0,
        averageQueueLatencyMs: null,
        maximumQueueLatencyMs: null,
      },
      throughput: {
        lastHour: { jobsCreated: 0, jobsCompleted: 0, attemptsCreated: 0 },
        last24Hours: { jobsCreated: 0, jobsCompleted: 0, attemptsCreated: 0 },
      },
    })),
  },
}));

import { AppRoutes } from '../App.jsx';

describe('Authentication, Protected Routes, and Role Navigation', () => {
  beforeEach(() => {
    mockAuth.user = null;
    mockAuth.status = 'unauthenticated';
    mockAuth.isAuthenticated = false;
    mockAuth.isAdmin = false;
    mockAuth.login.mockReset();
    mockAuth.register.mockReset();
    mockAuth.logout.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('redirects unauthenticated users to /login and validates login inputs', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/jobs']}>
        <AppRoutes />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: /sign in to dispatchiq/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /sign in/i }));
    expect(screen.getByRole('alert')).toHaveTextContent('Email and password are required.');
    expect(mockAuth.login).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText(/email address/i), 'dev@dispatchiq.dev');
    await user.type(screen.getByLabelText(/^password$/i), 'DispatchIQ@123');
    mockAuth.login.mockResolvedValueOnce({ id: 'u1', email: 'dev@dispatchiq.dev', role: 'USER' });

    await user.click(screen.getByRole('button', { name: /sign in/i }));

    await waitFor(() => {
      expect(mockAuth.login).toHaveBeenCalledWith({
        email: 'dev@dispatchiq.dev',
        password: 'DispatchIQ@123',
      });
    });
  });

  it('validates registration password strength and mismatch before calling register', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/register']}>
        <AppRoutes />
      </MemoryRouter>,
    );

    await user.type(screen.getByLabelText(/email address/i), 'newuser@dispatchiq.dev');
    await user.type(screen.getByLabelText(/^password$/i), 'weak');
    await user.type(screen.getByLabelText(/confirm password/i), 'weak');
    await user.click(screen.getByRole('button', { name: /create account/i }));

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Password must be at least 8 characters long.',
    );

    await user.clear(screen.getByLabelText(/^password$/i));
    await user.clear(screen.getByLabelText(/confirm password/i));
    await user.type(screen.getByLabelText(/^password$/i), 'StrongPass123');
    await user.type(screen.getByLabelText(/confirm password/i), 'Mismatch123');
    await user.click(screen.getByRole('button', { name: /create account/i }));

    expect(screen.getByRole('alert')).toHaveTextContent('Passwords do not match.');
    expect(mockAuth.register).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText(/confirm password/i));
    await user.type(screen.getByLabelText(/confirm password/i), 'StrongPass123');
    mockAuth.register.mockResolvedValueOnce({
      id: 'u2',
      email: 'newuser@dispatchiq.dev',
      role: 'USER',
    });
    await user.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => {
      expect(mockAuth.register).toHaveBeenCalledWith({
        email: 'newuser@dispatchiq.dev',
        password: 'StrongPass123',
      });
    });
  });

  it('hides admin navigation from USER role and blocks /admin/metrics', async () => {
    mockAuth.user = { id: 'u1', email: 'dev@dispatchiq.dev', role: 'USER' };
    mockAuth.status = 'authenticated';
    mockAuth.isAuthenticated = true;
    mockAuth.isAdmin = false;

    render(
      <MemoryRouter initialEntries={['/admin/metrics']}>
        <AppRoutes />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole('heading', { name: /administrator access required/i }),
    ).toBeInTheDocument();

    render(
      <MemoryRouter initialEntries={['/']}>
        <AppRoutes />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /workspace overview/i })).toBeInTheDocument();
    });

    expect(screen.getByRole('link', { name: /^jobs$/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /dead letter queue/i })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /metrics & analytics/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^workers$/i })).not.toBeInTheDocument();
  });

  it('shows admin navigation and permits /admin/metrics for ADMIN role', async () => {
    mockAuth.user = { id: 'a1', email: 'admin@dispatchiq.dev', role: 'ADMIN' };
    mockAuth.status = 'authenticated';
    mockAuth.isAuthenticated = true;
    mockAuth.isAdmin = true;

    render(
      <MemoryRouter initialEntries={['/admin/metrics']}>
        <Routes>
          <Route path="*" element={<AppRoutes />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: /metrics & queue analytics/i }),
      ).toBeInTheDocument();
    });

    expect(screen.getByRole('link', { name: /metrics & analytics/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^workers$/i })).toBeInTheDocument();
  });

  it('silently prefills demo credentials only on /login?demo=true without auto-submitting or adding demo UI', () => {
    vi.stubEnv('VITE_DEMO_EMAIL', 'demo@dispatchiq.dev');
    vi.stubEnv('VITE_DEMO_PASSWORD', 'PublicDemo!2026');

    const { unmount } = render(
      <MemoryRouter initialEntries={['/login']}>
        <AppRoutes />
      </MemoryRouter>,
    );

    expect(screen.getByLabelText(/email address/i)).toHaveValue('');
    expect(screen.getByLabelText(/^password$/i)).toHaveValue('');
    expect(mockAuth.login).not.toHaveBeenCalled();
    unmount();

    render(
      <MemoryRouter initialEntries={['/login?demo=true']}>
        <AppRoutes />
      </MemoryRouter>,
    );

    expect(screen.getByLabelText(/email address/i)).toHaveValue('demo@dispatchiq.dev');
    expect(screen.getByLabelText(/^password$/i)).toHaveValue('PublicDemo!2026');
    expect(mockAuth.login).not.toHaveBeenCalled();
    expect(screen.queryByText(/demo access/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /demo/i })).not.toBeInTheDocument();
  });
});
