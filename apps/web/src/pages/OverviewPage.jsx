import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { CreateJobModal } from '../components/CreateJobModal.jsx';
import { IconPlus, IconRefresh } from '../components/Icons.jsx';
import { EmptyState, ErrorAlert, LoadingSkeleton, PageHeader } from '../components/StateViews.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { apiKeysApi, jobsApi } from '../lib/api-client.js';
import { formatDateTime, formatRelativeTime, truncateId } from '../lib/formatters.js';
import { JOB_STATUSES } from '../lib/job-validation.js';

export function OverviewPage() {
  const { user, isAdmin } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [createOpen, setCreateOpen] = useState(false);

  const loadOverview = useCallback(async ({ signal } = {}) => {
    setLoading(true);
    setError('');
    try {
      const [recentResult, dlqResult, apiKeysResult] = await Promise.all([
        jobsApi.list({ page: 1, limit: 8 }, { signal }),
        jobsApi.listDeadLetter({ page: 1, limit: 5 }, { signal }),
        apiKeysApi.list({ signal }),
      ]);

      const totalJobs = recentResult.pagination?.totalItems ?? 0;
      const deadLetterTotal = dlqResult.pagination?.totalItems ?? 0;
      const nonDlqStatuses = JOB_STATUSES.filter((status) => status !== 'DEAD_LETTER');

      let countsByStatus;
      if (totalJobs === 0) {
        countsByStatus = Object.fromEntries(JOB_STATUSES.map((status) => [status, 0]));
      } else {
        const statusCounts = await Promise.all(
          nonDlqStatuses.map((status) => jobsApi.list({ page: 1, limit: 1, status }, { signal })),
        );
        countsByStatus = Object.fromEntries(
          nonDlqStatuses.map((status, index) => [
            status,
            statusCounts[index]?.pagination?.totalItems ?? 0,
          ]),
        );
        countsByStatus.DEAD_LETTER = deadLetterTotal;
      }

      if (signal?.aborted) {
        return;
      }

      setData({
        totalJobs,
        recentJobs: recentResult.items ?? [],
        deadLetterTotal,
        deadLetterJobs: dlqResult.items ?? [],
        activeApiKeys: Array.isArray(apiKeysResult)
          ? apiKeysResult.filter((k) => !k.revokedAt).length
          : 0,
        countsByStatus,
      });
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) {
        return;
      }
      setError(err?.message || 'Failed to load workspace overview.');
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadOverview({ signal: controller.signal });
    return () => controller.abort();
  }, [loadOverview]);

  return (
    <div>
      <PageHeader
        title="Workspace Overview"
        description={`Account job activity and queue summary for ${user?.email ?? ''}.`}
        actions={
          <>
            <button
              type="button"
              onClick={() => void loadOverview()}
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
              New Job
            </button>
          </>
        }
      />

      {error ? <ErrorAlert message={error} onRetry={loadOverview} /> : null}

      {loading ? (
        <LoadingSkeleton rows={6} />
      ) : data ? (
        <div className="space-y-6">
          {/* Primary account KPIs */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-800/80 bg-[#0d1017] p-4">
              <p className="text-xs font-medium text-slate-400">Your Total Jobs</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-slate-100">
                {data.totalJobs}
              </p>
              <p className="mt-1 text-xs text-slate-500">All submitted jobs</p>
            </div>
            <div className="rounded-xl border border-slate-800/80 bg-[#0d1017] p-4">
              <p className="text-xs font-medium text-slate-400">In Flight / Pending</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-indigo-300">
                {(data.countsByStatus.QUEUED ?? 0) +
                  (data.countsByStatus.SCHEDULED ?? 0) +
                  (data.countsByStatus.PROCESSING ?? 0) +
                  (data.countsByStatus.RETRYING ?? 0)}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Queued, scheduled, processing, or retrying
              </p>
            </div>
            <div className="rounded-xl border border-slate-800/80 bg-[#0d1017] p-4">
              <p className="text-xs font-medium text-slate-400">Dead Letter Queue</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-rose-300">
                {data.deadLetterTotal}
              </p>
              <Link
                to="/dead-letter"
                className="mt-1 inline-block text-xs text-indigo-400 hover:text-indigo-300"
              >
                Inspect failed jobs →
              </Link>
            </div>
            <div className="rounded-xl border border-slate-800/80 bg-[#0d1017] p-4">
              <p className="text-xs font-medium text-slate-400">Active API Keys</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-emerald-300">
                {data.activeApiKeys}
              </p>
              <Link
                to="/api-keys"
                className="mt-1 inline-block text-xs text-indigo-400 hover:text-indigo-300"
              >
                Manage credentials →
              </Link>
            </div>
          </div>

          {/* Exact status breakdown */}
          <section className="rounded-xl border border-slate-800/80 bg-[#0d1017] p-5">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-100">Job Status Breakdown</h2>
              {isAdmin ? (
                <Link
                  to="/admin/metrics"
                  className="text-xs font-medium text-indigo-400 hover:text-indigo-300"
                >
                  Open Platform Metrics →
                </Link>
              ) : null}
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
              {JOB_STATUSES.map((status) => (
                <Link
                  key={status}
                  to={`/jobs?status=${status}`}
                  className="rounded-lg border border-slate-800/80 bg-[#090b10] p-3 transition hover:border-slate-700"
                >
                  <StatusBadge value={status} />
                  <p className="mt-2 font-mono text-lg font-semibold text-slate-100">
                    {data.countsByStatus[status] ?? 0}
                  </p>
                </Link>
              ))}
            </div>
          </section>

          {/* Recent Jobs + DLQ Summary */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <section className="rounded-xl border border-slate-800/80 bg-[#0d1017] lg:col-span-2">
              <div className="flex items-center justify-between border-b border-slate-800/80 px-5 py-3.5">
                <h2 className="text-sm font-semibold text-slate-100">Recent Jobs</h2>
                <Link
                  to="/jobs"
                  className="text-xs font-medium text-indigo-400 hover:text-indigo-300"
                >
                  View all →
                </Link>
              </div>
              {data.recentJobs.length === 0 ? (
                <div className="p-5">
                  <EmptyState
                    title="No jobs submitted yet"
                    description="Submit your first EMAIL, WEBHOOK, or REPORT_GENERATION job to watch worker execution."
                    action={
                      <button
                        type="button"
                        onClick={() => setCreateOpen(true)}
                        className="rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500"
                      >
                        Create your first job
                      </button>
                    }
                  />
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-800/70 text-slate-400">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">Job</th>
                        <th className="px-4 py-2.5 font-medium">Type</th>
                        <th className="px-4 py-2.5 font-medium">Status</th>
                        <th className="px-4 py-2.5 font-medium">Attempts</th>
                        <th className="px-4 py-2.5 font-medium">Created</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {data.recentJobs.map((job) => (
                        <tr key={job.id} className="hover:bg-slate-900/50">
                          <td className="px-4 py-3 font-mono">
                            <Link
                              to={`/jobs/${job.id}`}
                              className="text-indigo-300 hover:text-indigo-200"
                            >
                              {truncateId(job.id)}
                            </Link>
                          </td>
                          <td className="px-4 py-3 text-slate-300">{job.type}</td>
                          <td className="px-4 py-3">
                            <StatusBadge value={job.status} />
                          </td>
                          <td className="px-4 py-3 font-mono text-slate-300">
                            {job.attemptCount}/{job.maxAttempts}
                          </td>
                          <td
                            className="px-4 py-3 text-slate-400"
                            title={formatDateTime(job.createdAt)}
                          >
                            {formatRelativeTime(job.createdAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="rounded-xl border border-slate-800/80 bg-[#0d1017]">
              <div className="flex items-center justify-between border-b border-slate-800/80 px-5 py-3.5">
                <h2 className="text-sm font-semibold text-slate-100">Dead Letter Summary</h2>
                <Link
                  to="/dead-letter"
                  className="text-xs font-medium text-indigo-400 hover:text-indigo-300"
                >
                  Open DLQ →
                </Link>
              </div>
              <div className="p-4">
                {data.deadLetterJobs.length === 0 ? (
                  <EmptyState
                    title="Dead-letter queue is empty"
                    description="Jobs that exhaust all retry attempts appear here for manual inspection and retry."
                  />
                ) : (
                  <ul className="space-y-2.5">
                    {data.deadLetterJobs.map((job) => (
                      <li
                        key={job.id}
                        className="rounded-lg border border-slate-800/80 bg-[#090b10] p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <Link
                            to={`/jobs/${job.id}`}
                            className="font-mono text-xs text-indigo-300 hover:text-indigo-200"
                          >
                            {truncateId(job.id)} · {job.type}
                          </Link>
                          <StatusBadge value="DEAD_LETTER" />
                        </div>
                        <p className="mt-1.5 line-clamp-2 text-xs text-rose-300/90">
                          {job.lastError || 'Exhausted configured retry attempts.'}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          </div>
        </div>
      ) : null}

      <CreateJobModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => void loadOverview()}
      />
    </div>
  );
}
