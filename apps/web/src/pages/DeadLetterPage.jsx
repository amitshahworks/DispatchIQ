import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import { ConfirmDialog } from '../components/ConfirmDialog.jsx';
import { IconRefresh } from '../components/Icons.jsx';
import { Pagination } from '../components/Pagination.jsx';
import { EmptyState, ErrorAlert, LoadingSkeleton, PageHeader } from '../components/StateViews.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { jobsApi } from '../lib/api-client.js';
import { formatDateTime, formatRelativeTime, truncateId } from '../lib/formatters.js';
import { JOB_TYPES } from '../lib/job-validation.js';

export function DeadLetterPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const toast = useToast();

  const page = Math.max(1, Number(searchParams.get('page')) || 1);
  const typeFilter = searchParams.get('type') || '';

  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [retryTarget, setRetryTarget] = useState(null);
  const [retrying, setRetrying] = useState(false);

  const loadDeadLetterJobs = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await jobsApi.listDeadLetter({
        page,
        limit: 15,
        ...(typeFilter ? { type: typeFilter } : {}),
      });
      setResult(response);
    } catch (err) {
      setError(err?.message || 'Failed to load dead-letter jobs.');
    } finally {
      setLoading(false);
    }
  }, [page, typeFilter]);

  useEffect(() => {
    void loadDeadLetterJobs();
  }, [loadDeadLetterJobs]);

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

  async function handleConfirmRetry() {
    if (!retryTarget) {
      return;
    }

    setRetrying(true);
    try {
      await jobsApi.retryDeadLetter(retryTarget.id);
      toast.success(
        'Job requeued',
        `Job ${truncateId(retryTarget.id)} moved from DEAD_LETTER to QUEUED.`,
      );
      setRetryTarget(null);
      await loadDeadLetterJobs();
    } catch (err) {
      if (err?.code === 'JOB_STATE_CONFLICT' || err?.code === 'JOB_NOT_RETRYABLE') {
        toast.error('Retry conflict', err.message);
        setRetryTarget(null);
        await loadDeadLetterJobs();
      } else {
        toast.error('Retry failed', err?.message || 'Unable to retry dead-letter job.');
      }
    } finally {
      setRetrying(false);
    }
  }

  const items = result?.items ?? [];
  const pagination = result?.pagination ?? { page: 1, limit: 15, totalItems: 0, totalPages: 0 };

  return (
    <div>
      <PageHeader
        title="Dead Letter Queue"
        description="Inspect exhausted jobs owned by your account and manually requeue them for an additional attempt."
        actions={
          <button
            type="button"
            onClick={() => void loadDeadLetterJobs()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700/90 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
          >
            <IconRefresh className="h-3.5 w-3.5" />
            Refresh
          </button>
        }
      />

      <div className="mb-5 flex flex-wrap items-end gap-3 rounded-xl border border-slate-800/80 bg-[#0d1017] p-4">
        <div className="min-w-[200px]">
          <label
            htmlFor="dlq-type-filter"
            className="mb-1 block text-xs font-medium text-slate-400"
          >
            Job Type
          </label>
          <select
            id="dlq-type-filter"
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

        {typeFilter ? (
          <button
            type="button"
            onClick={() => updateQuery({ type: '', page: 1 })}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
          >
            Clear filter
          </button>
        ) : null}
      </div>

      {error ? <ErrorAlert message={error} onRetry={loadDeadLetterJobs} /> : null}

      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : items.length === 0 ? (
        <EmptyState
          title="No dead-letter jobs"
          description={
            typeFilter
              ? `No ${typeFilter} jobs are currently in the dead-letter queue.`
              : 'All jobs are healthy or completed without exhausting retry attempts.'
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
                  <th className="px-4 py-3 font-medium">Attempts</th>
                  <th className="px-4 py-3 font-medium">Last Error</th>
                  <th className="px-4 py-3 font-medium">Updated</th>
                  <th className="px-4 py-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {items.map((job) => (
                  <tr key={job.id} className="hover:bg-slate-900/50">
                    <td className="px-4 py-3 font-mono">
                      <Link
                        to={`/jobs/${job.id}`}
                        className="text-indigo-300 hover:text-indigo-200"
                      >
                        {truncateId(job.id)}
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-slate-200">{job.type}</span>
                        <StatusBadge value={job.priority} />
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-300">
                      {job.attemptCount}/{job.maxAttempts}
                    </td>
                    <td className="max-w-md px-4 py-3 font-mono text-rose-300/90">
                      <span className="line-clamp-2 break-words">
                        {job.lastError || 'Exhausted attempts'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-400" title={formatDateTime(job.updatedAt)}>
                      {formatRelativeTime(job.updatedAt)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-2">
                        <Link
                          to={`/jobs/${job.id}`}
                          className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-slate-800"
                        >
                          History
                        </Link>
                        <button
                          type="button"
                          onClick={() => setRetryTarget(job)}
                          className="rounded border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1 text-[11px] font-medium text-indigo-300 transition hover:bg-indigo-500/25"
                        >
                          Retry
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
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

      <ConfirmDialog
        open={Boolean(retryTarget)}
        onClose={() => setRetryTarget(null)}
        onConfirm={handleConfirmRetry}
        loading={retrying}
        variant="primary"
        title="Retry Dead-Letter Job"
        message={
          retryTarget
            ? `Requeue ${retryTarget.type} job ${truncateId(retryTarget.id)}? It will be granted 1 additional attempt (maxAttempts ${retryTarget.maxAttempts} → ${retryTarget.maxAttempts + 1}) and moved to QUEUED.`
            : ''
        }
        confirmLabel="Retry Job"
      />
    </div>
  );
}
