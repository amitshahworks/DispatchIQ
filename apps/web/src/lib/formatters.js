export function formatDateTime(value) {
  if (!value) {
    return '—';
  }

  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }

  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
}

export function formatRelativeTime(value, now = Date.now()) {
  if (!value) {
    return '—';
  }

  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }

  const diffMs = date.getTime() - now;
  const absMs = Math.abs(diffMs);

  if (absMs < 1_000) {
    return 'just now';
  }

  const seconds = Math.round(absMs / 1_000);
  if (seconds < 60) {
    return diffMs < 0 ? `${seconds}s ago` : `in ${seconds}s`;
  }

  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return diffMs < 0 ? `${minutes}m ago` : `in ${minutes}m`;
  }

  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return diffMs < 0 ? `${hours}h ago` : `in ${hours}h`;
  }

  const days = Math.round(hours / 24);
  return diffMs < 0 ? `${days}d ago` : `in ${days}d`;
}

export function formatDurationMs(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) {
    return '—';
  }

  const ms = Number(value);
  if (ms < 1_000) {
    return `${Math.round(ms)} ms`;
  }

  if (ms < 60_000) {
    return `${(ms / 1_000).toFixed(2)} s`;
  }

  return `${(ms / 60_000).toFixed(1)} min`;
}

export function formatPercent(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) {
    return '0%';
  }

  return `${Number(value).toFixed(1).replace(/\.0$/, '')}%`;
}

export function truncateId(id, length = 8) {
  if (typeof id !== 'string' || id.length <= length) {
    return id ?? '—';
  }

  return id.slice(0, length);
}

export function toLocalDateTimeInputValue(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
