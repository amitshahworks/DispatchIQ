const STATUS_STYLES = {
  // Job statuses
  SCHEDULED: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
  QUEUED: 'border-indigo-500/30 bg-indigo-500/10 text-indigo-300',
  PROCESSING: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  RETRYING: 'border-orange-500/30 bg-orange-500/10 text-orange-300',
  COMPLETED: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  FAILED: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
  DEAD_LETTER: 'border-red-500/40 bg-red-500/15 text-red-300',
  CANCELLED: 'border-slate-600/50 bg-slate-800/70 text-slate-400',

  // Attempt statuses
  TIMED_OUT: 'border-amber-500/40 bg-amber-500/15 text-amber-300',

  // Worker statuses
  STARTING: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
  ONLINE: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  BUSY: 'border-indigo-500/30 bg-indigo-500/10 text-indigo-300',
  UNHEALTHY: 'border-rose-500/35 bg-rose-500/15 text-rose-300',
  OFFLINE: 'border-slate-700 bg-slate-800/70 text-slate-400',
  STOPPING: 'border-amber-500/30 bg-amber-500/10 text-amber-300',

  // Health classifications
  healthy: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  degraded: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  unhealthy: 'border-rose-500/35 bg-rose-500/15 text-rose-300',
  critical: 'border-red-500/40 bg-red-500/15 text-red-300',
  unavailable: 'border-red-500/40 bg-red-500/15 text-red-300',
  offline: 'border-slate-700 bg-slate-800/70 text-slate-400',
  stopping: 'border-amber-500/30 bg-amber-500/10 text-amber-300',

  // Priorities
  HIGH: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
  MEDIUM: 'border-slate-600/60 bg-slate-800/80 text-slate-300',
  LOW: 'border-slate-700/70 bg-slate-900 text-slate-400',

  // API Key statuses
  ACTIVE: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  REVOKED: 'border-slate-700 bg-slate-800/70 text-slate-400',

  // Log levels
  INFO: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
  WARN: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  ERROR: 'border-rose-500/35 bg-rose-500/15 text-rose-300',
  DEBUG: 'border-slate-700 bg-slate-800/70 text-slate-400',
};

export function StatusBadge({ value, className = '' }) {
  const style = STATUS_STYLES[value] ?? 'border-slate-700 bg-slate-800/80 text-slate-300';

  return (
    <span
      className={`inline-flex items-center rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium tracking-wide ${style} ${className}`}
    >
      {String(value ?? 'UNKNOWN')}
    </span>
  );
}
