// @vitest-environment jsdom
import '../test/setup.js';

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { toastMock, authMock, jobsApiMock, apiKeysApiMock, adminApiMock } = vi.hoisted(() => ({
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
  authMock: {
    user: { id: 'admin-1', email: 'admin@dispatchiq.dev', role: 'ADMIN' },
    status: 'authenticated',
    isAuthenticated: true,
    isAdmin: true,
  },
  jobsApiMock: {
    list: vi.fn(),
    listDeadLetter: vi.fn(),
  },
  apiKeysApiMock: {
    list: vi.fn(),
    create: vi.fn(),
    revoke: vi.fn(),
  },
  adminApiMock: {
    getSystemHealth: vi.fn(),
    getDashboardOverview: vi.fn(),
    getWorkerHealth: vi.fn(),
    listWorkers: vi.fn(),
    getWorker: vi.fn(),
  },
}));

vi.mock('../context/AuthContext.jsx', () => ({
  useAuth: () => authMock,
}));

vi.mock('../context/ToastContext.jsx', () => ({
  useToast: () => toastMock,
}));

vi.mock('../lib/api-client.js', () => ({
  jobsApi: jobsApiMock,
  apiKeysApi: apiKeysApiMock,
  adminApi: adminApiMock,
}));

import { AdminMetricsPage } from './AdminMetricsPage.jsx';
import { AdminWorkersPage } from './AdminWorkersPage.jsx';
import { ApiKeysPage } from './ApiKeysPage.jsx';
import { OverviewPage } from './OverviewPage.jsx';

describe('Overview, API Keys, Admin Metrics, and Worker Monitoring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.user = { id: 'user-1', email: 'dev@dispatchiq.dev', role: 'USER' };
    authMock.isAdmin = false;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders user OverviewPage without admin telemetry for regular users', async () => {
    jobsApiMock.list.mockResolvedValue({
      items: [
        {
          id: 'job-ov-1111',
          type: 'EMAIL',
          priority: 'MEDIUM',
          status: 'COMPLETED',
          attemptCount: 1,
          maxAttempts: 3,
          createdAt: '2026-12-09T10:00:00.000Z',
        },
      ],
      pagination: { page: 1, limit: 8, totalItems: 4, totalPages: 1 },
    });
    jobsApiMock.listDeadLetter.mockResolvedValue({
      items: [],
      pagination: { page: 1, limit: 5, totalItems: 0, totalPages: 0 },
    });
    apiKeysApiMock.list.mockResolvedValue([{ id: 'key-1', name: 'CLI', revokedAt: null }]);

    render(
      <MemoryRouter>
        <OverviewPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Your Total Jobs')).toBeInTheDocument();
    });

    expect(screen.getByText('job-ov-1')).toBeInTheDocument();
    expect(adminApiMock.getDashboardOverview).not.toHaveBeenCalled();
  });

  it('creates an API key with one-time secret cleared on close and revokes with confirmation', async () => {
    const user = userEvent.setup();
    apiKeysApiMock.list
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: 'key-11111111',
          name: 'CI Pipeline',
          createdAt: '2026-12-09T10:00:00.000Z',
          lastUsedAt: null,
          revokedAt: null,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'key-11111111',
          name: 'CI Pipeline',
          createdAt: '2026-12-09T10:00:00.000Z',
          lastUsedAt: null,
          revokedAt: '2026-12-09T10:05:00.000Z',
        },
      ]);

    apiKeysApiMock.create.mockResolvedValueOnce({
      apiKey: { id: 'key-11111111', name: 'CI Pipeline' },
      key: 'diq_live_secret_once_only_value',
    });
    apiKeysApiMock.revoke.mockResolvedValueOnce({ revokedAt: '2026-12-09T10:05:00.000Z' });

    render(
      <MemoryRouter>
        <ApiKeysPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('No API keys created')).toBeInTheDocument();
    });

    await user.click(screen.getAllByRole('button', { name: /create api key/i })[0]);
    await user.type(screen.getByLabelText(/key name/i), 'CI Pipeline');
    await user.click(screen.getByRole('button', { name: /generate key/i }));

    await waitFor(() => {
      expect(screen.getByText('diq_live_secret_once_only_value')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /^done$/i }));
    expect(screen.queryByText('diq_live_secret_once_only_value')).not.toBeInTheDocument();
    expect(screen.getByText('CI Pipeline')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^revoke$/i }));
    await user.click(screen.getByRole('button', { name: /revoke key/i }));

    await waitFor(() => {
      expect(apiKeysApiMock.revoke).toHaveBeenCalledWith('key-11111111');
    });
  });

  it('renders AdminMetricsPage data, error retry state, and cleans up polling on unmount', async () => {
    const clearIntervalSpy = vi.spyOn(window, 'clearInterval');

    adminApiMock.getSystemHealth
      .mockRejectedValueOnce(new Error('Metrics endpoint unavailable'))
      .mockResolvedValueOnce({
        generatedAt: '2026-12-09T10:00:00.000Z',
        status: 'degraded',
        queue: { status: 'healthy', claimable: 2, pending: 2, failed: 0, deadLetter: 1 },
        workers: { status: 'healthy', active: 2, stale: 0 },
        execution: { status: 'degraded', successRate: 85.5, failureRate: 10, timeoutRate: 4.5 },
      });

    adminApiMock.getDashboardOverview.mockResolvedValue({
      generatedAt: '2026-12-09T10:00:00.000Z',
      queue: {
        total: 10,
        scheduled: 1,
        queued: 2,
        processing: 1,
        retrying: 0,
        completed: 5,
        failed: 0,
        deadLetter: 1,
        cancelled: 0,
        pending: 4,
        claimable: 2,
        oldestClaimableJobAgeMs: 1200,
      },
      workers: { total: 2, active: 2, available: 1, stale: 0 },
      execution: {
        totalAttempts: 12,
        completed: 10,
        failed: 1,
        timedOut: 1,
        averageDurationMs: 245,
        averageAttemptsPerJob: 1.2,
        averageQueueLatencyMs: 90,
        maximumQueueLatencyMs: 420,
      },
      throughput: {
        lastHour: { jobsCreated: 4, jobsCompleted: 3, attemptsCreated: 5 },
        last24Hours: { jobsCreated: 10, jobsCompleted: 8, attemptsCreated: 12 },
      },
    });

    const user = userEvent.setup();
    const { unmount } = render(
      <MemoryRouter>
        <AdminMetricsPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Metrics endpoint unavailable');
    });

    await user.click(screen.getByRole('button', { name: /^retry$/i }));

    await waitFor(() => {
      expect(screen.getByText('Job Status Distribution')).toBeInTheDocument();
    });

    expect(screen.getByText('85.5%')).toBeInTheDocument();
    expect(screen.getByText('1.20 s')).toBeInTheDocument();

    unmount();
    expect(clearIntervalSpy).toHaveBeenCalled();
  });

  it('renders AdminWorkersPage table, stale badge, and worker inspection detail modal', async () => {
    const user = userEvent.setup();

    adminApiMock.getWorkerHealth.mockResolvedValue({
      health: 'degraded',
      staleAfterMs: 30000,
      workers: {
        active: 1,
        stale: 1,
        byStatus: { ONLINE: 1, BUSY: 0, UNHEALTHY: 1, OFFLINE: 0 },
      },
      oldestActiveHeartbeat: {
        id: 'worker-1111',
        hostname: 'node-alpha',
        heartbeatAgeMs: 5000,
      },
    });

    adminApiMock.listWorkers.mockResolvedValue({
      workers: [
        {
          id: 'worker-1111-aaaa',
          hostname: 'node-alpha',
          status: 'ONLINE',
          lastHeartbeatAt: '2026-12-09T10:00:00.000Z',
          _count: { lockedJobs: 1, jobAttempts: 9 },
          health: { heartbeatAgeMs: 5000, isStale: false, health: 'healthy' },
        },
        {
          id: 'worker-2222-bbbb',
          hostname: 'node-stale',
          status: 'UNHEALTHY',
          lastHeartbeatAt: '2026-12-09T09:50:00.000Z',
          _count: { lockedJobs: 0, jobAttempts: 2 },
          health: { heartbeatAgeMs: 600000, isStale: true, health: 'unhealthy' },
        },
      ],
      pagination: { page: 1, limit: 20, total: 2, totalPages: 1 },
    });

    adminApiMock.getWorker.mockResolvedValue({
      id: 'worker-1111-aaaa',
      hostname: 'node-alpha',
      status: 'ONLINE',
      startedAt: '2026-12-09T09:00:00.000Z',
      lastHeartbeatAt: '2026-12-09T10:00:00.000Z',
      health: { heartbeatAgeMs: 5000, isStale: false, health: 'healthy' },
      lockedJobs: [
        {
          id: 'job-locked-1234',
          type: 'EMAIL',
          status: 'PROCESSING',
          attemptCount: 1,
          maxAttempts: 3,
          lockedAt: '2026-12-09T10:00:00.000Z',
        },
      ],
      jobAttempts: [
        {
          id: 'attempt-9',
          jobId: 'job-done-5678',
          attemptNumber: 1,
          status: 'COMPLETED',
          durationMs: 180,
          startedAt: '2026-12-09T09:59:00.000Z',
        },
      ],
    });

    render(
      <MemoryRouter>
        <AdminWorkersPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Stale threshold: 30.00 s')).toBeInTheDocument();
    });

    expect(screen.getAllByText('node-alpha').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('STALE')).toBeInTheDocument();

    const inspectButtons = screen.getAllByRole('button', { name: /inspect/i });
    await user.click(inspectButtons[0]);

    await waitFor(() => {
      expect(screen.getByText('Currently Locked Jobs (1)')).toBeInTheDocument();
    });

    expect(screen.getByText('Recent Attempts (1)')).toBeInTheDocument();
  });
});
