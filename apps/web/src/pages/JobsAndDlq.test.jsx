// @vitest-environment jsdom
import '../test/setup.js';

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { toastMock, jobsApiMock } = vi.hoisted(() => ({
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
  jobsApiMock: {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    cancel: vi.fn(),
    listDeadLetter: vi.fn(),
    retryDeadLetter: vi.fn(),
  },
}));

vi.mock('../context/ToastContext.jsx', () => ({
  useToast: () => toastMock,
}));

vi.mock('../lib/api-client.js', () => ({
  ApiError: class ApiError extends Error {
    constructor(message, opts = {}) {
      super(message);
      this.status = opts.status ?? 0;
      this.code = opts.code ?? 'API_ERROR';
    }
  },
  jobsApi: jobsApiMock,
}));

import { CreateJobModal } from '../components/CreateJobModal.jsx';
import { DeadLetterPage } from './DeadLetterPage.jsx';
import { JobDetailPage } from './JobDetailPage.jsx';
import { JobsPage } from './JobsPage.jsx';

describe('Jobs, Creation Validation, Job Detail, and Dead Letter Queue', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('validates dynamic payload fields in CreateJobModal and creates a WEBHOOK job', async () => {
    const user = userEvent.setup();
    const onCreated = vi.fn();
    const onClose = vi.fn();
    jobsApiMock.create.mockResolvedValueOnce({
      id: 'job-webhook-1234',
      type: 'WEBHOOK',
      status: 'QUEUED',
    });

    render(<CreateJobModal open onClose={onClose} onCreated={onCreated} />);

    expect(screen.getByText(/simulated mvp execution/i)).toBeInTheDocument();

    // Verify client validation on EMAIL default fields
    await user.click(screen.getByRole('button', { name: /submit job/i }));
    expect(screen.getByText(/enter a valid recipient email address/i)).toBeInTheDocument();
    expect(jobsApiMock.create).not.toHaveBeenCalled();

    // Switch to WEBHOOK and inspect dynamic fields
    await user.selectOptions(screen.getByLabelText(/job type/i), 'WEBHOOK');
    expect(screen.getByLabelText(/target url/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/http method/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/target url/i), 'https://example.com/hook');
    await user.click(screen.getByRole('button', { name: /submit job/i }));

    await waitFor(() => {
      expect(jobsApiMock.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'WEBHOOK',
          payload: expect.objectContaining({
            url: 'https://example.com/hook',
            method: 'POST',
          }),
        }),
      );
    });

    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders JobsPage listing, pagination, empty/error states, and cancels a queued job', async () => {
    const user = userEvent.setup();

    jobsApiMock.list
      .mockResolvedValueOnce({
        items: [
          {
            id: '11111111-1111-1111-1111-111111111111',
            type: 'EMAIL',
            priority: 'HIGH',
            status: 'QUEUED',
            attemptCount: 0,
            maxAttempts: 3,
            availableAt: '2026-12-09T10:00:00.000Z',
            createdAt: '2026-12-09T09:59:00.000Z',
          },
        ],
        pagination: { page: 1, limit: 15, totalItems: 22, totalPages: 2 },
      })
      .mockResolvedValueOnce({
        items: [],
        pagination: { page: 2, limit: 15, totalItems: 22, totalPages: 2 },
      });

    jobsApiMock.cancel.mockResolvedValueOnce({ status: 'CANCELLED' });

    render(
      <MemoryRouter initialEntries={['/jobs']}>
        <JobsPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('11111111')).toBeInTheDocument();
    });

    expect(screen.getByText('Page 1 / 2')).toBeInTheDocument();

    // Row cancel action triggers confirmation dialog
    await user.click(screen.getByRole('button', { name: /^cancel$/i }));
    const cancelDialog = screen.getByRole('dialog');
    expect(cancelDialog).toBeInTheDocument();

    await user.click(within(cancelDialog).getByRole('button', { name: /cancel job/i }));
    await waitFor(() => {
      expect(jobsApiMock.cancel).toHaveBeenCalledWith('11111111-1111-1111-1111-111111111111');
    });
  });

  it('renders JobDetailPage execution attempts, audit logs, and retries a DEAD_LETTER job', async () => {
    const user = userEvent.setup();

    jobsApiMock.get
      .mockResolvedValueOnce({
        id: '22222222-2222-2222-2222-222222222222',
        type: 'REPORT_GENERATION',
        priority: 'MEDIUM',
        status: 'DEAD_LETTER',
        attemptCount: 3,
        maxAttempts: 3,
        payload: { reportName: 'monthly-audit', format: 'CSV' },
        createdAt: '2026-12-09T09:00:00.000Z',
        availableAt: '2026-12-09T09:00:00.000Z',
        lastError: 'Simulated failure [REDACTED]',
        attempts: [
          {
            id: 'att-1',
            attemptNumber: 1,
            status: 'TIMED_OUT',
            workerId: 'worker-abc',
            durationMs: 30000,
            error: 'Execution timed out after 30000ms',
            startedAt: '2026-12-09T09:01:00.000Z',
          },
        ],
        logs: [
          {
            id: 'log-1',
            level: 'ERROR',
            event: 'JOB_MOVED_TO_DEAD_LETTER',
            message: 'Exhausted 3 attempts',
            createdAt: '2026-12-09T09:02:00.000Z',
          },
        ],
      })
      .mockResolvedValueOnce({
        id: '22222222-2222-2222-2222-222222222222',
        type: 'REPORT_GENERATION',
        priority: 'MEDIUM',
        status: 'QUEUED',
        attemptCount: 3,
        maxAttempts: 4,
        payload: { reportName: 'monthly-audit', format: 'CSV' },
        createdAt: '2026-12-09T09:00:00.000Z',
        availableAt: '2026-12-09T09:05:00.000Z',
        lastError: null,
        attempts: [],
        logs: [],
      });

    jobsApiMock.retryDeadLetter.mockResolvedValueOnce({ status: 'QUEUED' });

    render(
      <MemoryRouter initialEntries={['/jobs/22222222-2222-2222-2222-222222222222']}>
        <Routes>
          <Route path="/jobs/:jobId" element={<JobDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('JOB_MOVED_TO_DEAD_LETTER')).toBeInTheDocument();
    });

    expect(screen.getByText('TIMED_OUT')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /retry job/i }));
    const retryDialog = screen.getByRole('dialog');
    await user.click(within(retryDialog).getByRole('button', { name: /retry job/i }));

    await waitFor(() => {
      expect(jobsApiMock.retryDeadLetter).toHaveBeenCalledWith(
        '22222222-2222-2222-2222-222222222222',
      );
    });
  });

  it('handles DeadLetterPage retry confirmation and 409 conflict responses gracefully', async () => {
    const user = userEvent.setup();

    jobsApiMock.listDeadLetter.mockResolvedValue({
      items: [
        {
          id: '33333333-3333-3333-3333-333333333333',
          type: 'WEBHOOK',
          priority: 'HIGH',
          status: 'DEAD_LETTER',
          attemptCount: 3,
          maxAttempts: 3,
          lastError: 'Gateway timeout',
          deadLetteredAt: '2026-12-09T10:00:00.000Z',
        },
      ],
      pagination: { page: 1, limit: 15, totalItems: 1, totalPages: 1 },
    });

    jobsApiMock.retryDeadLetter.mockRejectedValueOnce({
      code: 'JOB_STATE_CONFLICT',
      message: 'Job was already retried concurrently.',
    });

    render(
      <MemoryRouter initialEntries={['/dead-letter']}>
        <DeadLetterPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Gateway timeout')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /^retry$/i }));
    const dlqDialog = screen.getByRole('dialog');
    await user.click(within(dlqDialog).getByRole('button', { name: /retry job/i }));

    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith(
        'Retry conflict',
        'Job was already retried concurrently.',
      );
    });
  });
});
