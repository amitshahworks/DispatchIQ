import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import { ConfirmDialog } from '../components/ConfirmDialog.jsx';
import { CreateJobModal } from '../components/CreateJobModal.jsx';
import { IconPlus, IconRefresh } from '../components/Icons.jsx';
import { Pagination } from '../components/Pagination.jsx';
import { EmptyState, ErrorAlert, LoadingSkeleton, PageHeader } from '../components/StateViews.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { jobsApi } from '../lib/api-client.js';
import { formatDateTime, formatRelativeTime, truncateId } from '../lib/formatters.js';
import { CANCELLABLE_JOB_STATUSES, JOB_STATUSES, JOB_TYPES } from '../lib/job-validation.js';

export function JobsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const toast = useToast();

  const page = Math.max(1, Number(searchParams.get('page')) || 1);
  const statusFilter = searchParams.get('status') || '';
  const typeFilter = searchParams.get('type') || '';

  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [createOpen, setCreateOpen] = useState(false);

  const [cancelTarget, setCancelTarget] = useState(null);
  const [retryTarget, setRetryTarget] = useState(null);
  const [mutating, setMutating] = useState(false);

  const loadJobs = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await jobsApi.list({
        page,
        limit: 15,
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(typeFilter ? { type: typeFilter } : {}),
      });
      setResult(response);
    } catch (err) {
      setError(err?.message || 'Failed to load jobs.');
    } finally {
      setLoading(false);
    }
  }, [page, statusFilter, typeFilter]);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  function updateQuery(next) {
    const params = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(next)) {
      if (value === undefined || value === null || value === '') {
        params.delete(key);
      } else {
        params.set(key, String(value));
      }
    }
    setSearchParams(params);
  }

  async function handleConfirmCancel() {
    if (!cancelTarget) {
      return;
    }
    setMutating(true);
    try {
      await jobsApi.cancel(cancelTarget.id);
      toast.success('Job cancelled', `Job ${truncateId(cancelTarget.id)} has been cancelled.`);
      setCancelTarget(null);
      await loadJobs();
    } catch (err) {
      toast.error('Cancellation failed', err?.message || 'Unable to cancel job.');
    } finally {
      setMutating(false);
    }
  }

  async function handleConfirmRetry() {
    if (!retryTarget) {
      return;
    }
    setMutating(true);
    try {
      await jobsApi.retryDeadLetter(retryTarget.id);
      toast.success('Job requeued', `Dead-letter job ${truncateId(retryTarget.id)} queued.`);
      setRetryTarget(null);
      await loadJobs();
    } catch (err) {
      toast.error('Retry failed', err?.message || 'Unable to retry dead-letter job.');
    } finally {
      setMutating(false);
    }
  }

  const items = result?.items ?? [];
  const pagination = result?.pagination ?? { page: 1, limit: 15, totalItems: 0, totalPages: 0 };

  return (
    <div>
      <PageHeader
        title="Jobs"
        description="Submit, filter, inspect, and manage asynchronous jobs owned by your account."
        actions={
          <>
            <button
              type="button"
              onClick={() => void loadJobs()}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700/90 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
            >
              <IconRefresh className="h-3.5 w-3.5" />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-indigo-500"
            >
              <IconPlus className="h-3.5 w-3.5" />
              Create Job
            </button>
          </>
        }
      />

      {/* Filter Bar */}
      <div className="mb-5 flex flex-wrap items-end gap-3 rounded-xl border border-slate-800/80 bg-[#0d1017] p-4">
        <div className="min-w-[180px]">
          <label htmlFor="filter-status" className="mb-1 block text-xs font-medium text-slate-400">
            Status
          </label>
          <select
            id="filter-status"
            value={statusFilter}
            onChange={(e) => updateQuery({ status: e.target.value, page: 1 })}
            className="w-full rounded-lg border border-slate-700 bg-[#090b10] px-3 py-1.5 text-sm text-slate-100"
          >
            <option value="">All statuses</option>
            {JOB_STATUSES.map((status) => (
              <option key={status} value={status}>
                {status}
              </option>
            ))}
          </select>
        </div>

        <div className="min-w-[180px]">
          <label htmlFor="filter-type" className="mb-1 block text-xs font-medium text-slate-400">
            Job Type
          </label>
          <select
            id="filter-type"
            value={typeFilter}
            onChange={(e) => updateQuery({ type: e.target.value, page: 1 })}
            className="w-full rounded-lg border border-slate-700 bg-[#090b10] px-3 py-1.5 text-sm text-slate-100"
          >
            <option value="">All types</option>
            {JOB_TYPES.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
        </div>

        {statusFilter || typeFilter ? (
          <button
            type="button"
            onClick={() => updateQuery({ status: '', type: '', page: 1 })}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
          >
            Clear filters
          </button>
        ) : null}
      </div>

      {error ? <ErrorAlert message={error} onRetry={loadJobs} /> : null}

      {loading ? (
        <LoadingSkeleton rows={6} />
      ) : items.length === 0 ? (
        <EmptyState
          title="No jobs match your filters"
          description={
            statusFilter || typeFilter
              ? 'Adjust or clear the status/type filters to view other jobs.'
              : 'Create your first background job to start processing work.'
          }
          action={
            statusFilter || typeFilter ? (
              <button
                type="button"
                onClick={() => updateQuery({ status: '', type: '', page: 1 })}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
              >
                Reset filters
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500"
              >
                Create Job
              </button>
            )
          }
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-800/80 bg-[#0d1017]">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800/80 bg-[#10141d] text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-medium">Job ID</th>
                  <th className="px-4 py-3 font-medium">Type</th>
                  <th className="px-4 py-3 font-medium">Priority</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Attempts</th>
                  <th className="px-4 py-3 font-medium">Available At</th>
                  <th className="px-4 py-3 font-medium">Created</th>
                  <th className="px-4 py-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {items.map((job) => {
                  const canCancel = CANCELLABLE_JOB_STATUSES.includes(job.status);
                  const canRetry = job.status === 'DEAD_LETTER';
                  return (
                    <tr key={job.id} className="hover:bg-slate-900/50">
                      <td className="px-4 py-3 font-mono">
                        <Link
                          to={`/jobs/${job.id}`}
                          className="text-indigo-300 hover:text-indigo-200"
                          title={job.id}
                        >
                          {truncateId(job.id)}
                        </Link>
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-200">{job.type}</td>
                      <td className="px-4 py-3">
                        <StatusBadge value={job.priority} />
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge value={job.status} />
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-300">
                        {job.attemptCount}/{job.maxAttempts}
                      </td>
                      <td
                        className="px-4 py-3 text-slate-400"
                        title={formatDateTime(job.availableAt)}
                      >
                        {job.scheduledAt
                          ? `Scheduled: ${formatDateTime(job.scheduledAt)}`
                          : formatRelativeTime(job.availableAt)}
                      </td>
                      <td
                        className="px-4 py-3 text-slate-400"
                        title={formatDateTime(job.createdAt)}
                      >
                        {formatRelativeTime(job.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-2">
                          <Link
                            to={`/jobs/${job.id}`}
                            className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-slate-800"
                          >
                            Inspect
                          </Link>
                          {canCancel ? (
                            <button
                              type="button"
                              onClick={() => setCancelTarget(job)}
                              className="rounded border border-rose-500/35 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-300 transition hover:bg-rose-500/20"
                            >
                              Cancel
                            </button>
                          ) : null}
                          {canRetry ? (
                            <button
                              type="button"
                              onClick={() => setRetryTarget(job)}
                              className="rounded border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1 text-[11px] font-medium text-indigo-300 transition hover:bg-indigo-500/25"
                            >
                              Retry
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pagination
            page={pagination.page}
            limit={pagination.limit}
            totalItems={pagination.totalItems}
            totalPages={pagination.totalPages}
            onPageChange={(nextPage) => updateQuery({ page: nextPage })}
          />
        </div>
      )}

      <CreateJobModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => void loadJobs()}
      />

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        onConfirm={handleConfirmCancel}
        loading={mutating}
        title="Cancel Job"
        message={
          cancelTarget
            ? `Cancel ${cancelTarget.type} job ${truncateId(cancelTarget.id)}? Cancelled jobs will not be picked up by workers.`
            : ''
        }
        confirmLabel="Cancel Job"
      />

      <ConfirmDialog
        open={Boolean(retryTarget)}
        onClose={() => setRetryTarget(null)}
        onConfirm={handleConfirmRetry}
        loading={mutating}
        variant="primary"
        title="Retry Dead-Letter Job"
        message={
          retryTarget
            ? `Requeue dead-letter job ${truncateId(retryTarget.id)}? This increments maxAttempts by 1 and preserves existing attempt history.`
            : ''
        }
        confirmLabel="Retry Job"
      />
    </div>
  );
}
