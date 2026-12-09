import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';

import { ConfirmDialog } from '../components/ConfirmDialog.jsx';
import { IconRefresh } from '../components/Icons.jsx';
import { EmptyState, ErrorAlert, LoadingSkeleton, PageHeader } from '../components/StateViews.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { jobsApi } from '../lib/api-client.js';
import { formatDateTime, formatDurationMs, truncateId } from '../lib/formatters.js';
import { CANCELLABLE_JOB_STATUSES } from '../lib/job-validation.js';

export function JobDetailPage() {
  const { jobId } = useParams();
  const toast = useToast();

  const [job, setJob] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [confirmAction, setConfirmAction] = useState(null); // 'cancel' | 'retry' | null
  const [mutating, setMutating] = useState(false);

  const loadJob = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await jobsApi.get(jobId);
      setJob(data);
    } catch (err) {
      setError(err?.message || 'Failed to load job details.');
    } finally {
      setLoading(false);
    }
  }, [jobId]);

  useEffect(() => {
    void loadJob();
  }, [loadJob]);

  async function handleConfirmAction() {
    if (!job || !confirmAction) {
      return;
    }
    setMutating(true);
    try {
      if (confirmAction === 'cancel') {
        await jobsApi.cancel(job.id);
        toast.success('Job cancelled', `Job ${truncateId(job.id)} transitioned to CANCELLED.`);
      } else if (confirmAction === 'retry') {
        await jobsApi.retryDeadLetter(job.id);
        toast.success('Job requeued', `Job ${truncateId(job.id)} moved to QUEUED.`);
      }
      setConfirmAction(null);
      await loadJob();
    } catch (err) {
      toast.error('Operation failed', err?.message || 'Unable to update job.');
    } finally {
      setMutating(false);
    }
  }

  const canCancel = job && CANCELLABLE_JOB_STATUSES.includes(job.status);
  const canRetry = job && job.status === 'DEAD_LETTER';

  return (
    <div>
      <div className="mb-3">
        <Link to="/jobs" className="text-xs font-medium text-indigo-400 hover:text-indigo-300">
          ← Back to Jobs
        </Link>
      </div>

      <PageHeader
        title={job ? `Job ${truncateId(job.id)}` : 'Job Details'}
        description={
          job
            ? `Full identifier: ${job.id}`
            : 'Inspect payload, execution attempts, and lifecycle audit logs.'
        }
        actions={
          job ? (
            <>
              <button
                type="button"
                onClick={() => void loadJob()}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-700/90 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
              >
                <IconRefresh className="h-3.5 w-3.5" />
                Refresh
              </button>
              {canCancel ? (
                <button
                  type="button"
                  onClick={() => setConfirmAction('cancel')}
                  className="rounded-lg border border-rose-500/35 bg-rose-500/15 px-3.5 py-2 text-xs font-medium text-rose-200 transition hover:bg-rose-500/25"
                >
                  Cancel Job
                </button>
              ) : null}
              {canRetry ? (
                <button
                  type="button"
                  onClick={() => setConfirmAction('retry')}
                  className="rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-indigo-500"
                >
                  Retry Job
                </button>
              ) : null}
            </>
          ) : null
        }
      />

      {error ? <ErrorAlert message={error} onRetry={loadJob} /> : null}

      {loading ? (
        <LoadingSkeleton rows={7} />
      ) : job ? (
        <div className="space-y-6">
          {/* Status & Key Metadata */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-800/80 bg-[#0d1017] p-4">
              <p className="text-xs text-slate-400">Status</p>
              <div className="mt-2">
                <StatusBadge value={job.status} />
              </div>
            </div>
            <div className="rounded-xl border border-slate-800/80 bg-[#0d1017] p-4">
              <p className="text-xs text-slate-400">Type & Priority</p>
              <div className="mt-2 flex items-center gap-2">
                <span className="font-mono text-sm font-medium text-slate-100">{job.type}</span>
                <StatusBadge value={job.priority} />
              </div>
            </div>
            <div className="rounded-xl border border-slate-800/80 bg-[#0d1017] p-4">
              <p className="text-xs text-slate-400">Execution Attempts</p>
              <p className="mt-2 font-mono text-lg font-semibold text-slate-100">
                {job.attemptCount} / {job.maxAttempts}
              </p>
            </div>
            <div className="rounded-xl border border-slate-800/80 bg-[#0d1017] p-4">
              <p className="text-xs text-slate-400">Locked Worker</p>
              <p className="mt-2 font-mono text-xs text-slate-200">
                {job.lockedByWorkerId ? job.lockedByWorkerId : 'Unlocked'}
              </p>
            </div>
          </div>

          {job.lastError ? (
            <div
              role="alert"
              className="rounded-xl border border-rose-500/35 bg-rose-950/25 px-4 py-3 text-xs text-rose-200"
            >
              <p className="font-semibold text-rose-100">Last Execution Error</p>
              <p className="mt-1 font-mono break-words">{job.lastError}</p>
            </div>
          ) : null}

          {/* Timestamps & Payload */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <section className="rounded-xl border border-slate-800/80 bg-[#0d1017] p-5">
              <h2 className="mb-3 text-sm font-semibold text-slate-100">
                Scheduling & Lifecycle Timestamps
              </h2>
              <dl className="grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2">
                <div>
                  <dt className="text-slate-400">Created At</dt>
                  <dd className="mt-0.5 font-mono text-slate-200">
                    {formatDateTime(job.createdAt)}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-400">Available At</dt>
                  <dd className="mt-0.5 font-mono text-slate-200">
                    {formatDateTime(job.availableAt)}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-400">Original Scheduled Intent</dt>
                  <dd className="mt-0.5 font-mono text-slate-200">
                    {job.scheduledAt ? formatDateTime(job.scheduledAt) : 'Immediate'}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-400">Idempotency Key</dt>
                  <dd className="mt-0.5 font-mono text-slate-200">{job.idempotencyKey || '—'}</dd>
                </div>
                <div>
                  <dt className="text-slate-400">Completed At</dt>
                  <dd className="mt-0.5 font-mono text-slate-200">
                    {formatDateTime(job.completedAt)}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-400">Cancelled At</dt>
                  <dd className="mt-0.5 font-mono text-slate-200">
                    {formatDateTime(job.cancelledAt)}
                  </dd>
                </div>
              </dl>
            </section>

            <section className="rounded-xl border border-slate-800/80 bg-[#0d1017] p-5">
              <h2 className="mb-3 text-sm font-semibold text-slate-100">
                Payload (Simulated Handler Input)
              </h2>
              <pre className="max-h-60 overflow-auto rounded-lg border border-slate-800 bg-[#090b10] p-3 font-mono text-xs text-slate-200">
                {JSON.stringify(job.payload, null, 2)}
              </pre>
            </section>
          </div>

          {/* Execution Attempts */}
          <section className="rounded-xl border border-slate-800/80 bg-[#0d1017]">
            <div className="border-b border-slate-800/80 px-5 py-3.5">
              <h2 className="text-sm font-semibold text-slate-100">
                Execution Attempts ({job.attempts?.length ?? 0})
              </h2>
            </div>
            {!job.attempts || job.attempts.length === 0 ? (
              <div className="p-5">
                <EmptyState
                  title="No execution attempts yet"
                  description="Attempts are recorded once a worker claims the job."
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800/70 bg-[#10141d] text-slate-400">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">#</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5 font-medium">Worker ID</th>
                      <th className="px-4 py-2.5 font-medium">Started</th>
                      <th className="px-4 py-2.5 font-medium">Duration</th>
                      <th className="px-4 py-2.5 font-medium">Error</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {job.attempts.map((attempt) => (
                      <tr key={attempt.id}>
                        <td className="px-4 py-3 font-mono text-slate-200">
                          {attempt.attemptNumber}
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge value={attempt.status} />
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-300">
                          {attempt.workerInstanceId ? truncateId(attempt.workerInstanceId) : '—'}
                        </td>
                        <td className="px-4 py-3 text-slate-400">
                          {formatDateTime(attempt.startedAt)}
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-300">
                          {formatDurationMs(attempt.durationMs)}
                        </td>
                        <td className="px-4 py-3 font-mono text-rose-300/90">
                          {attempt.error || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Lifecycle Audit Logs */}
          <section className="rounded-xl border border-slate-800/80 bg-[#0d1017] p-5">
            <h2 className="mb-4 text-sm font-semibold text-slate-100">
              Lifecycle Audit Timeline ({job.logs?.length ?? 0})
            </h2>
            {!job.logs || job.logs.length === 0 ? (
              <EmptyState title="No audit logs recorded" />
            ) : (
              <ol className="space-y-3 border-l border-slate-800 pl-4">
                {job.logs.map((log) => (
                  <li key={log.id} className="relative">
                    <span className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full border border-slate-700 bg-indigo-500" />
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge value={log.level} />
                      <span className="font-mono text-xs font-medium text-slate-200">
                        {log.event}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        {formatDateTime(log.createdAt)}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-300">{log.message}</p>
                    {log.metadata ? (
                      <pre className="mt-1.5 overflow-x-auto rounded border border-slate-800/80 bg-[#090b10] px-2.5 py-1.5 font-mono text-[11px] text-slate-400">
                        {JSON.stringify(log.metadata)}
                      </pre>
                    ) : null}
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirmAction === 'cancel'}
        onClose={() => setConfirmAction(null)}
        onConfirm={handleConfirmAction}
        loading={mutating}
        title="Cancel Job"
        message={
          job
            ? `Cancel ${job.type} job ${truncateId(job.id)}? It will transition to CANCELLED and will not be claimed by workers.`
            : ''
        }
        confirmLabel="Cancel Job"
      />

      <ConfirmDialog
        open={confirmAction === 'retry'}
        onClose={() => setConfirmAction(null)}
        onConfirm={handleConfirmAction}
        loading={mutating}
        variant="primary"
        title="Retry Dead-Letter Job"
        message={
          job
            ? `Requeue dead-letter job ${truncateId(job.id)}? This increments maxAttempts to ${job.maxAttempts + 1} while preserving existing attempt history.`
            : ''
        }
        confirmLabel="Retry Job"
      />
    </div>
  );
}
