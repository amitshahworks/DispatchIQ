import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { IconRefresh } from '../components/Icons.jsx';
import { ErrorAlert, LoadingSkeleton, PageHeader } from '../components/StateViews.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { adminApi } from '../lib/api-client.js';
import { formatDateTime, formatDurationMs, formatPercent } from '../lib/formatters.js';

const POLL_INTERVAL_MS = 15_000;

const QUEUE_STATUS_ROWS = [
  { key: 'queued', label: 'Queued', status: 'QUEUED', barClass: 'bg-indigo-500' },
  { key: 'scheduled', label: 'Scheduled', status: 'SCHEDULED', barClass: 'bg-sky-500' },
  { key: 'processing', label: 'Processing', status: 'PROCESSING', barClass: 'bg-amber-500' },
  { key: 'retrying', label: 'Retrying', status: 'RETRYING', barClass: 'bg-orange-500' },
  { key: 'completed', label: 'Completed', status: 'COMPLETED', barClass: 'bg-emerald-500' },
  { key: 'failed', label: 'Failed', status: 'FAILED', barClass: 'bg-rose-500' },
  { key: 'deadLetter', label: 'Dead Letter', status: 'DEAD_LETTER', barClass: 'bg-red-500' },
  { key: 'cancelled', label: 'Cancelled', status: 'CANCELLED', barClass: 'bg-slate-600' },
];

export function AdminMetricsPage() {
  const [systemHealth, setSystemHealth] = useState(null);
  const [overview, setOverview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(true);

  const loadMetrics = useCallback(async ({ signal, silent = false } = {}) => {
    if (!silent) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }
    setError('');

    try {
      const [healthData, overviewData] = await Promise.all([
        adminApi.getSystemHealth({ signal }),
        adminApi.getDashboardOverview({ signal }),
      ]);

      if (signal?.aborted) {
        return;
      }

      setSystemHealth(healthData);
      setOverview(overviewData);
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) {
        return;
      }
      setError(err instanceof Error ? err.message : 'Unable to load system metrics.');
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadMetrics({ signal: controller.signal });

    return () => controller.abort();
  }, [loadMetrics]);

  useEffect(() => {
    if (!autoRefresh) {
      return undefined;
    }

    let activeController = null;
    const timer = window.setInterval(() => {
      activeController?.abort();
      activeController = new AbortController();
      loadMetrics({ signal: activeController.signal, silent: true });
    }, POLL_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
      activeController?.abort();
    };
  }, [autoRefresh, loadMetrics]);

  const totalJobs = overview?.queue?.total ?? 0;

  return (
    <div>
      <PageHeader
        title="Metrics & Queue Analytics"
        description="Cluster-wide queue depth, execution reliability, latency, and throughput telemetry."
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
              onClick={() => loadMetrics({ silent: Boolean(overview) })}
              disabled={loading || refreshing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-800 disabled:opacity-50"
            >
              <IconRefresh className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </>
        }
      />

      {loading && !overview ? <LoadingSkeleton rows={6} /> : null}

      {error && !overview ? (
        <ErrorAlert
          title="Unable to load admin metrics"
          message={error}
          onRetry={() => loadMetrics()}
        />
      ) : null}

      {error && overview ? (
        <div className="mb-4">
          <ErrorAlert
            title="Metrics refresh failed"
            message={error}
            onRetry={() => loadMetrics({ silent: true })}
          />
        </div>
      ) : null}

      {overview ? (
        <div className="space-y-6">
          {/* System Health Summary */}
          <section className="rounded-xl border border-slate-800/80 bg-[#10131b] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/70 pb-4">
              <div className="flex items-center gap-3">
                <h2 className="text-sm font-semibold text-slate-100">System Health</h2>
                {systemHealth ? <StatusBadge value={systemHealth.status} /> : null}
              </div>
              <p className="text-xs text-slate-400">
                Snapshot:{' '}
                <span className="text-slate-300">{formatDateTime(overview.generatedAt)}</span>
              </p>
            </div>

            {systemHealth ? (
              <div className="mt-4 grid gap-4 sm:grid-cols-3">
                <div className="rounded-lg border border-slate-800/70 bg-[#0b0e14] p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-400">Queue Subsystem</span>
                    <StatusBadge value={systemHealth.queue?.status} />
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <p className="text-slate-500">Claimable</p>
                      <p className="font-mono text-sm font-semibold text-slate-100">
                        {systemHealth.queue?.claimable ?? 0}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Dead Letter</p>
                      <p className="font-mono text-sm font-semibold text-red-300">
                        {systemHealth.queue?.deadLetter ?? 0}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="rounded-lg border border-slate-800/70 bg-[#0b0e14] p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-400">Workers Subsystem</span>
                    <StatusBadge value={systemHealth.workers?.status} />
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <p className="text-slate-500">Active</p>
                      <p className="font-mono text-sm font-semibold text-emerald-300">
                        {systemHealth.workers?.active ?? 0}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Stale</p>
                      <p className="font-mono text-sm font-semibold text-amber-300">
                        {systemHealth.workers?.stale ?? 0}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="rounded-lg border border-slate-800/70 bg-[#0b0e14] p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-400">
                      Execution Reliability
                    </span>
                    <StatusBadge value={systemHealth.execution?.status} />
                  </div>
                  <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                    <div>
                      <p className="text-slate-500">Success</p>
                      <p className="font-mono text-sm font-semibold text-emerald-300">
                        {formatPercent(systemHealth.execution?.successRate)}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Failure</p>
                      <p className="font-mono text-sm font-semibold text-rose-300">
                        {formatPercent(systemHealth.execution?.failureRate)}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Timeout</p>
                      <p className="font-mono text-sm font-semibold text-amber-300">
                        {formatPercent(systemHealth.execution?.timeoutRate)}
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}
          </section>

          {/* KPI Summary Row */}
          <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-xl border border-slate-800/80 bg-[#10131b] p-4">
              <p className="text-xs font-medium text-slate-400">Total Jobs</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-slate-100">{totalJobs}</p>
              <p className="mt-1 text-xs text-slate-500">
                Pending depth: {overview.queue?.pending ?? 0} · Claimable:{' '}
                {overview.queue?.claimable ?? 0}
              </p>
            </div>

            <div className="rounded-xl border border-slate-800/80 bg-[#10131b] p-4">
              <p className="text-xs font-medium text-slate-400">Oldest Claimable Age</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-slate-100">
                {overview.queue?.oldestClaimableJobAgeMs != null
                  ? formatDurationMs(overview.queue.oldestClaimableJobAgeMs)
                  : '0 ms'}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Wait time of oldest queued job ready to run
              </p>
            </div>

            <div className="rounded-xl border border-slate-800/80 bg-[#10131b] p-4">
              <p className="text-xs font-medium text-slate-400">Avg Queue Latency</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-slate-100">
                {formatDurationMs(overview.execution?.averageQueueLatencyMs)}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Max latency: {formatDurationMs(overview.execution?.maximumQueueLatencyMs)}
              </p>
            </div>

            <div className="rounded-xl border border-slate-800/80 bg-[#10131b] p-4">
              <p className="text-xs font-medium text-slate-400">Avg Execution Duration</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-slate-100">
                {formatDurationMs(overview.execution?.averageDurationMs)}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Avg attempts / job: {overview.execution?.averageAttemptsPerJob ?? 0}
              </p>
            </div>
          </section>

          {/* Status Distribution + Throughput */}
          <div className="grid gap-6 lg:grid-cols-2">
            <section className="rounded-xl border border-slate-800/80 bg-[#10131b] p-5">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-100">Job Status Distribution</h2>
                <span className="font-mono text-xs text-slate-400">{totalJobs} total</span>
              </div>

              <div className="space-y-3">
                {QUEUE_STATUS_ROWS.map((row) => {
                  const count = overview.queue?.[row.key] ?? 0;
                  const pct = totalJobs > 0 ? Math.round((count / totalJobs) * 1000) / 10 : 0;
                  return (
                    <div key={row.key}>
                      <div className="mb-1 flex items-center justify-between text-xs">
                        <div className="flex items-center gap-2">
                          <StatusBadge value={row.status} />
                          <span className="text-slate-300">{row.label}</span>
                        </div>
                        <span className="font-mono text-slate-300">
                          {count} <span className="text-slate-500">({formatPercent(pct)})</span>
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-900">
                        <div
                          className={`h-full rounded-full transition-all ${row.barClass}`}
                          style={{ width: `${Math.min(100, pct)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <div className="space-y-6">
              {/* Execution Attempts & Rates */}
              <section className="rounded-xl border border-slate-800/80 bg-[#10131b] p-5">
                <h2 className="mb-4 text-sm font-semibold text-slate-100">
                  Execution Attempt Breakdown
                </h2>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-lg border border-slate-800/70 bg-[#0b0e14] p-3">
                    <p className="text-[11px] text-slate-400">Total Attempts</p>
                    <p className="mt-1 font-mono text-lg font-semibold text-slate-100">
                      {overview.execution?.totalAttempts ?? 0}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-800/70 bg-[#0b0e14] p-3">
                    <p className="text-[11px] text-slate-400">Completed</p>
                    <p className="mt-1 font-mono text-lg font-semibold text-emerald-300">
                      {overview.execution?.completed ?? 0}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-800/70 bg-[#0b0e14] p-3">
                    <p className="text-[11px] text-slate-400">Failed</p>
                    <p className="mt-1 font-mono text-lg font-semibold text-rose-300">
                      {overview.execution?.failed ?? 0}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-800/70 bg-[#0b0e14] p-3">
                    <p className="text-[11px] text-slate-400">Timed Out</p>
                    <p className="mt-1 font-mono text-lg font-semibold text-amber-300">
                      {overview.execution?.timedOut ?? 0}
                    </p>
                  </div>
                </div>
              </section>

              {/* Throughput Windows */}
              <section className="rounded-xl border border-slate-800/80 bg-[#10131b] p-5">
                <h2 className="mb-4 text-sm font-semibold text-slate-100">
                  Observed Throughput Windows
                </h2>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-lg border border-slate-800/70 bg-[#0b0e14] p-4">
                    <p className="text-xs font-medium text-indigo-300">Last 1 Hour</p>
                    <dl className="mt-3 space-y-1.5 text-xs">
                      <div className="flex justify-between">
                        <dt className="text-slate-400">Jobs Created</dt>
                        <dd className="font-mono text-slate-100">
                          {overview.throughput?.lastHour?.jobsCreated ?? 0}
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-slate-400">Jobs Completed</dt>
                        <dd className="font-mono text-emerald-300">
                          {overview.throughput?.lastHour?.jobsCompleted ?? 0}
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-slate-400">Attempts Created</dt>
                        <dd className="font-mono text-slate-100">
                          {overview.throughput?.lastHour?.attemptsCreated ?? 0}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  <div className="rounded-lg border border-slate-800/70 bg-[#0b0e14] p-4">
                    <p className="text-xs font-medium text-indigo-300">Last 24 Hours</p>
                    <dl className="mt-3 space-y-1.5 text-xs">
                      <div className="flex justify-between">
                        <dt className="text-slate-400">Jobs Created</dt>
                        <dd className="font-mono text-slate-100">
                          {overview.throughput?.last24Hours?.jobsCreated ?? 0}
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-slate-400">Jobs Completed</dt>
                        <dd className="font-mono text-emerald-300">
                          {overview.throughput?.last24Hours?.jobsCompleted ?? 0}
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-slate-400">Attempts Created</dt>
                        <dd className="font-mono text-slate-100">
                          {overview.throughput?.last24Hours?.attemptsCreated ?? 0}
                        </dd>
                      </div>
                    </dl>
                  </div>
                </div>
              </section>

              {/* Worker Fleet Overview */}
              <section className="rounded-xl border border-slate-800/80 bg-[#10131b] p-5">
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-100">Worker Fleet</h2>
                  <Link
                    to="/admin/workers"
                    className="text-xs font-medium text-indigo-400 hover:text-indigo-300"
                  >
                    Inspect workers →
                  </Link>
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div>
                    <p className="text-[11px] text-slate-400">Registered</p>
                    <p className="font-mono text-base font-semibold text-slate-100">
                      {overview.workers?.total ?? 0}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-400">Active</p>
                    <p className="font-mono text-base font-semibold text-emerald-300">
                      {overview.workers?.active ?? 0}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-400">Available</p>
                    <p className="font-mono text-base font-semibold text-indigo-300">
                      {overview.workers?.available ?? 0}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-400">Stale</p>
                    <p className="font-mono text-base font-semibold text-amber-300">
                      {overview.workers?.stale ?? 0}
                    </p>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
