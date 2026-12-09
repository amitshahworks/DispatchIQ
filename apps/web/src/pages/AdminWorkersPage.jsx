import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { IconRefresh } from '../components/Icons.jsx';
import { Modal } from '../components/Modal.jsx';
import { Pagination } from '../components/Pagination.jsx';
import { EmptyState, ErrorAlert, LoadingSkeleton, PageHeader } from '../components/StateViews.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { adminApi } from '../lib/api-client.js';
import {
  formatDateTime,
  formatDurationMs,
  formatRelativeTime,
  truncateId,
} from '../lib/formatters.js';

const POLL_INTERVAL_MS = 15_000;
const WORKER_STATUSES = ['STARTING', 'ONLINE', 'BUSY', 'UNHEALTHY', 'OFFLINE', 'STOPPING'];

export function AdminWorkersPage() {
  const [healthSummary, setHealthSummary] = useState(null);
  const [workers, setWorkers] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, totalPages: 0 });
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(true);

  const [selectedWorkerId, setSelectedWorkerId] = useState(null);
  const [workerDetail, setWorkerDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  const loadWorkers = useCallback(
    async ({ signal, silent = false } = {}) => {
      if (!silent) {
        setLoading(true);
      } else {
        setRefreshing(true);
      }
      setError('');

      try {
        const [healthData, listData] = await Promise.all([
          adminApi.getWorkerHealth({ signal }),
          adminApi.listWorkers({ page, limit: 20, status: statusFilter || undefined }, { signal }),
        ]);

        if (signal?.aborted) {
          return;
        }

        setHealthSummary(healthData);
        setWorkers(listData.workers ?? []);
        setPagination(listData.pagination ?? { page, limit: 20, total: 0, totalPages: 0 });
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) {
          return;
        }
        setError(err instanceof Error ? err.message : 'Unable to load worker status.');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [page, statusFilter],
  );

  useEffect(() => {
    const controller = new AbortController();
    loadWorkers({ signal: controller.signal });

    return () => controller.abort();
  }, [loadWorkers]);

  useEffect(() => {
    if (!autoRefresh) {
      return undefined;
    }

    let activeController = null;
    const timer = window.setInterval(() => {
      activeController?.abort();
      activeController = new AbortController();
      loadWorkers({ signal: activeController.signal, silent: true });
    }, POLL_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
      activeController?.abort();
    };
  }, [autoRefresh, loadWorkers]);

  useEffect(() => {
    if (!selectedWorkerId) {
      setWorkerDetail(null);
      setDetailError('');
      return undefined;
    }

    const controller = new AbortController();
    setDetailLoading(true);
    setDetailError('');

    adminApi
      .getWorker(selectedWorkerId, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) {
          setWorkerDetail(data);
        }
      })
      .catch((err) => {
        if (err?.name !== 'AbortError' && !controller.signal.aborted) {
          setDetailError(err instanceof Error ? err.message : 'Unable to load worker details.');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setDetailLoading(false);
        }
      });

    return () => controller.abort();
  }, [selectedWorkerId]);

  const byStatus = healthSummary?.workers?.byStatus ?? {};

  return (
    <div>
      <PageHeader
        title="Worker Monitoring"
        description="Inspect worker heartbeats, stale-lease classification, locked jobs, and recent execution attempts."
        actions={
          <>
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-800 bg-[#10131b] px-3 py-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(event) => setAutoRefresh(event.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-700 bg-slate-900 text-indigo-500"
              />
              Auto-refresh (15s)
            </label>
            <button
              type="button"
              onClick={() => loadWorkers({ silent: Boolean(healthSummary) })}
              disabled={loading || refreshing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-800 disabled:opacity-50"
            >
              <IconRefresh className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </>
        }
      />

      {loading && !healthSummary ? <LoadingSkeleton rows={5} /> : null}

      {error && !healthSummary ? (
        <ErrorAlert
          title="Unable to load worker monitoring"
          message={error}
          onRetry={() => loadWorkers()}
        />
      ) : null}

      {error && healthSummary ? (
        <div className="mb-4">
          <ErrorAlert
            title="Worker refresh failed"
            message={error}
            onRetry={() => loadWorkers({ silent: true })}
          />
        </div>
      ) : null}

      {healthSummary ? (
        <div className="space-y-6">
          {/* Cluster Worker Health Header */}
          <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-800/80 bg-[#10131b] p-4">
              <p className="text-xs font-medium text-slate-400">Cluster Worker Health</p>
              <div className="mt-2">
                <StatusBadge value={healthSummary.health} />
              </div>
              <p className="mt-2 text-xs text-slate-500">
                Stale threshold: {formatDurationMs(healthSummary.staleAfterMs)}
              </p>
            </div>

            <div className="rounded-xl border border-slate-800/80 bg-[#10131b] p-4">
              <p className="text-xs font-medium text-slate-400">Active Workers</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-emerald-300">
                {healthSummary.workers?.active ?? 0}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Online: {byStatus.ONLINE ?? 0} · Busy: {byStatus.BUSY ?? 0}
              </p>
            </div>

            <div className="rounded-xl border border-slate-800/80 bg-[#10131b] p-4">
              <p className="text-xs font-medium text-slate-400">Stale / Unhealthy</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-amber-300">
                {healthSummary.workers?.stale ?? 0}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Unhealthy: {byStatus.UNHEALTHY ?? 0} · Offline: {byStatus.OFFLINE ?? 0}
              </p>
            </div>

            <div className="rounded-xl border border-slate-800/80 bg-[#10131b] p-4">
              <p className="text-xs font-medium text-slate-400">Oldest Active Heartbeat</p>
              {healthSummary.oldestActiveHeartbeat ? (
                <>
                  <p className="mt-2 font-mono text-lg font-semibold text-slate-100">
                    {formatDurationMs(healthSummary.oldestActiveHeartbeat.heartbeatAgeMs)}
                  </p>
                  <p className="mt-1 truncate text-xs text-slate-400">
                    {healthSummary.oldestActiveHeartbeat.hostname}
                  </p>
                </>
              ) : (
                <p className="mt-2 text-sm text-slate-500">No active workers</p>
              )}
            </div>
          </section>

          {/* Filter & Worker List */}
          <section className="rounded-xl border border-slate-800/80 bg-[#10131b]">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 px-4 py-3">
              <div className="flex items-center gap-2">
                <label
                  htmlFor="worker-status-filter"
                  className="text-xs font-medium text-slate-400"
                >
                  Status
                </label>
                <select
                  id="worker-status-filter"
                  value={statusFilter}
                  onChange={(event) => {
                    setStatusFilter(event.target.value);
                    setPage(1);
                  }}
                  className="rounded-lg border border-slate-800 bg-[#0b0e14] px-2.5 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
                >
                  <option value="">All statuses</option>
                  {WORKER_STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {status}
                    </option>
                  ))}
                </select>
              </div>
              <span className="text-xs text-slate-400">
                {pagination.total ?? workers.length} worker
                {(pagination.total ?? workers.length) === 1 ? '' : 's'}
              </span>
            </div>

            {workers.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  title="No workers match the current filter"
                  description="Start a DispatchIQ worker process or clear the status filter to inspect registered nodes."
                />
              </div>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-800/80 bg-[#0d1017] text-[11px] uppercase tracking-wider text-slate-400">
                      <tr>
                        <th className="px-4 py-3 font-medium">Worker ID</th>
                        <th className="px-4 py-3 font-medium">Hostname</th>
                        <th className="px-4 py-3 font-medium">Status</th>
                        <th className="px-4 py-3 font-medium">Health</th>
                        <th className="px-4 py-3 font-medium">Last Heartbeat</th>
                        <th className="px-4 py-3 font-medium">Locked Jobs</th>
                        <th className="px-4 py-3 font-medium">Attempts</th>
                        <th className="px-4 py-3 text-right font-medium">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {workers.map((worker) => (
                        <tr key={worker.id} className="transition hover:bg-slate-900/40">
                          <td
                            className="px-4 py-3 font-mono text-xs text-slate-300"
                            title={worker.id}
                          >
                            {truncateId(worker.id, 12)}
                          </td>
                          <td className="px-4 py-3 text-xs font-medium text-slate-200">
                            {worker.hostname}
                          </td>
                          <td className="px-4 py-3">
                            <StatusBadge value={worker.status} />
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-1.5">
                              <StatusBadge value={worker.health?.health ?? 'offline'} />
                              {worker.health?.isStale ? (
                                <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                                  STALE
                                </span>
                              ) : null}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-400">
                            <div>{formatRelativeTime(worker.lastHeartbeatAt)}</div>
                            {worker.health?.heartbeatAgeMs != null ? (
                              <div className="font-mono text-[11px] text-slate-500">
                                age: {formatDurationMs(worker.health.heartbeatAgeMs)}
                              </div>
                            ) : null}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-slate-300">
                            {worker._count?.lockedJobs ?? 0}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-slate-300">
                            {worker._count?.jobAttempts ?? 0}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              onClick={() => setSelectedWorkerId(worker.id)}
                              className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
                            >
                              Inspect
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <Pagination
                  page={pagination.page ?? page}
                  totalPages={pagination.totalPages ?? 1}
                  totalItems={pagination.total ?? workers.length}
                  limit={pagination.limit ?? 20}
                  onPageChange={setPage}
                />
              </>
            )}
          </section>
        </div>
      ) : null}

      {/* Worker Detail Modal */}
      <Modal
        open={Boolean(selectedWorkerId)}
        onClose={() => setSelectedWorkerId(null)}
        title="Worker Inspection"
        description={selectedWorkerId ? `Worker ID: ${selectedWorkerId}` : undefined}
        maxWidth="max-w-3xl"
      >
        {detailLoading ? <LoadingSkeleton rows={4} /> : null}

        {detailError ? <ErrorAlert title="Unable to inspect worker" message={detailError} /> : null}

        {workerDetail ? (
          <div className="space-y-5">
            <div className="grid gap-3 rounded-lg border border-slate-800 bg-[#0b0e14] p-4 sm:grid-cols-2">
              <div>
                <p className="text-[11px] text-slate-500">Hostname</p>
                <p className="text-sm font-medium text-slate-100">{workerDetail.hostname}</p>
              </div>
              <div className="flex items-center gap-2">
                <StatusBadge value={workerDetail.status} />
                <StatusBadge value={workerDetail.health?.health ?? 'offline'} />
                {workerDetail.health?.isStale ? (
                  <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                    STALE
                  </span>
                ) : null}
              </div>
              <div>
                <p className="text-[11px] text-slate-500">Started At</p>
                <p className="text-xs text-slate-300">{formatDateTime(workerDetail.startedAt)}</p>
              </div>
              <div>
                <p className="text-[11px] text-slate-500">Last Heartbeat</p>
                <p className="text-xs text-slate-300">
                  {formatDateTime(workerDetail.lastHeartbeatAt)} (
                  {formatDurationMs(workerDetail.health?.heartbeatAgeMs)})
                </p>
              </div>
              {workerDetail.stoppedAt ? (
                <div className="sm:col-span-2">
                  <p className="text-[11px] text-slate-500">Stopped At</p>
                  <p className="text-xs text-slate-300">{formatDateTime(workerDetail.stoppedAt)}</p>
                </div>
              ) : null}
            </div>

            <div>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                Currently Locked Jobs ({workerDetail.lockedJobs?.length ?? 0})
              </h3>
              {workerDetail.lockedJobs?.length ? (
                <div className="space-y-2">
                  {workerDetail.lockedJobs.map((job) => (
                    <div
                      key={job.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0b0e14] px-3 py-2 text-xs"
                    >
                      <div className="flex items-center gap-2">
                        <Link
                          to={`/jobs/${job.id}`}
                          className="font-mono text-indigo-400 hover:underline"
                          onClick={() => setSelectedWorkerId(null)}
                        >
                          {truncateId(job.id, 12)}
                        </Link>
                        <span className="text-slate-300">{job.type}</span>
                        <StatusBadge value={job.status} />
                      </div>
                      <span className="text-slate-400">
                        Attempt {job.attemptCount}/{job.maxAttempts} · Locked{' '}
                        {formatRelativeTime(job.lockedAt)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-500">No jobs currently locked by this worker.</p>
              )}
            </div>

            <div>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                Recent Attempts ({workerDetail.jobAttempts?.length ?? 0})
              </h3>
              {workerDetail.jobAttempts?.length ? (
                <div className="max-h-60 space-y-2 overflow-y-auto pr-1">
                  {workerDetail.jobAttempts.map((attempt) => (
                    <div
                      key={attempt.id}
                      className="rounded-lg border border-slate-800 bg-[#0b0e14] px-3 py-2 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Link
                            to={`/jobs/${attempt.jobId}`}
                            className="font-mono text-indigo-400 hover:underline"
                            onClick={() => setSelectedWorkerId(null)}
                          >
                            {truncateId(attempt.jobId, 12)}
                          </Link>
                          <span className="text-slate-400">Attempt #{attempt.attemptNumber}</span>
                          <StatusBadge value={attempt.status} />
                        </div>
                        <span className="font-mono text-slate-400">
                          {formatDurationMs(attempt.durationMs)} ·{' '}
                          {formatRelativeTime(attempt.startedAt)}
                        </span>
                      </div>
                      {attempt.error ? (
                        <p className="mt-1.5 rounded bg-rose-950/30 px-2 py-1 font-mono text-[11px] text-rose-300">
                          {attempt.error}
                        </p>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-500">
                  No execution attempts recorded for this worker.
                </p>
              )}
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
