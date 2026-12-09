/**
 * @file prometheus-formatter.js
 * @description Formats DispatchIQ platform metrics into Prometheus exposition
 * text format (`0.0.4`).
 *
 * Uses bounded low-cardinality labels only and guarantees zero user
 * identifiers, job payloads, worker hostnames, or secrets are ever emitted.
 */

function toFiniteNumber(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function escapeLabelValue(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function pushGaugeFamily(lines, { name, help, samples }) {
  lines.push(`# HELP ${name} ${help}`);
  lines.push(`# TYPE ${name} gauge`);

  for (const { labels, value } of samples) {
    if (labels && Object.keys(labels).length > 0) {
      const formattedLabels = Object.entries(labels)
        .map(([k, v]) => `${k}="${escapeLabelValue(v)}"`)
        .join(',');
      lines.push(`${name}{${formattedLabels}} ${toFiniteNumber(value)}`);
    } else {
      lines.push(`${name} ${toFiniteNumber(value)}`);
    }
  }
}

/**
 * Formats normalized DispatchIQ platform metrics into Prometheus exposition
 * text (`text/plain; version=0.0.4; charset=utf-8`).
 *
 * @param {Awaited<ReturnType<import('./metrics.service.js').getPlatformMetrics>>} metrics
 * @returns {string}
 */
export function formatPrometheusMetrics(metrics) {
  const queue = metrics?.queue ?? {};
  const workers = metrics?.workers ?? {};
  const execution = metrics?.execution ?? {};
  const throughput = metrics?.throughput ?? {};

  const lines = [];

  pushGaugeFamily(lines, {
    name: 'dispatchiq_jobs_total',
    help: 'Current number of jobs grouped by lifecycle status.',
    samples: [
      { labels: { status: 'SCHEDULED' }, value: queue.scheduled },
      { labels: { status: 'QUEUED' }, value: queue.queued },
      { labels: { status: 'PROCESSING' }, value: queue.processing },
      { labels: { status: 'RETRYING' }, value: queue.retrying },
      { labels: { status: 'COMPLETED' }, value: queue.completed },
      { labels: { status: 'FAILED' }, value: queue.failed },
      { labels: { status: 'DEAD_LETTER' }, value: queue.deadLetter },
      { labels: { status: 'CANCELLED' }, value: queue.cancelled },
    ],
  });

  pushGaugeFamily(lines, {
    name: 'dispatchiq_queue_pending_jobs',
    help: 'Current number of scheduled, queued, or retrying jobs waiting for completion.',
    samples: [{ value: queue.pending }],
  });

  pushGaugeFamily(lines, {
    name: 'dispatchiq_queue_claimable_jobs',
    help: 'Current number of unlocked jobs immediately eligible for worker claiming.',
    samples: [{ value: queue.claimable }],
  });

  pushGaugeFamily(lines, {
    name: 'dispatchiq_queue_oldest_claimable_age_seconds',
    help: 'Age in seconds of the oldest currently claimable job (0 when none pending).',
    samples: [
      {
        value: queue.oldestClaimableJobAgeMs != null ? queue.oldestClaimableJobAgeMs / 1_000 : 0,
      },
    ],
  });

  pushGaugeFamily(lines, {
    name: 'dispatchiq_workers_total',
    help: 'Current number of registered worker instances grouped by lifecycle status.',
    samples: [
      { labels: { status: 'STARTING' }, value: workers.starting },
      { labels: { status: 'ONLINE' }, value: workers.online },
      { labels: { status: 'BUSY' }, value: workers.busy },
      { labels: { status: 'UNHEALTHY' }, value: workers.unhealthy },
      { labels: { status: 'OFFLINE' }, value: workers.offline },
      { labels: { status: 'STOPPING' }, value: workers.stopping },
    ],
  });

  pushGaugeFamily(lines, {
    name: 'dispatchiq_workers_active',
    help: 'Current number of active workers in STARTING, ONLINE, or BUSY states.',
    samples: [{ value: workers.active }],
  });

  pushGaugeFamily(lines, {
    name: 'dispatchiq_workers_available',
    help: 'Current number of idle ONLINE workers ready to claim work.',
    samples: [{ value: workers.available }],
  });

  pushGaugeFamily(lines, {
    name: 'dispatchiq_workers_stale',
    help: 'Current number of active workers with heartbeats older than WORKER_STALE_AFTER_MS.',
    samples: [{ value: workers.stale }],
  });

  pushGaugeFamily(lines, {
    name: 'dispatchiq_job_attempts_total',
    help: 'Total recorded job execution attempts grouped by attempt status.',
    samples: [
      { labels: { status: 'PROCESSING' }, value: execution.processing },
      { labels: { status: 'COMPLETED' }, value: execution.completed },
      { labels: { status: 'FAILED' }, value: execution.failed },
      { labels: { status: 'TIMED_OUT' }, value: execution.timedOut },
    ],
  });

  pushGaugeFamily(lines, {
    name: 'dispatchiq_job_execution_rate_percent',
    help: 'Percentage of terminal job attempts grouped by outcome.',
    samples: [
      { labels: { outcome: 'success' }, value: execution.successRate },
      { labels: { outcome: 'failure' }, value: execution.failureRate },
      { labels: { outcome: 'timeout' }, value: execution.timeoutRate },
    ],
  });

  pushGaugeFamily(lines, {
    name: 'dispatchiq_job_execution_avg_duration_seconds',
    help: 'Mean execution duration in seconds across finished job attempts.',
    samples: [
      {
        value: execution.averageDurationMs != null ? execution.averageDurationMs / 1_000 : 0,
      },
    ],
  });

  pushGaugeFamily(lines, {
    name: 'dispatchiq_job_queue_latency_avg_seconds',
    help: 'Mean queue wait latency in seconds before attempt execution starts.',
    samples: [
      {
        value:
          execution.averageQueueLatencyMs != null ? execution.averageQueueLatencyMs / 1_000 : 0,
      },
    ],
  });

  pushGaugeFamily(lines, {
    name: 'dispatchiq_job_queue_latency_max_seconds',
    help: 'Maximum observed queue wait latency in seconds before attempt execution starts.',
    samples: [
      {
        value:
          execution.maximumQueueLatencyMs != null ? execution.maximumQueueLatencyMs / 1_000 : 0,
      },
    ],
  });

  pushGaugeFamily(lines, {
    name: 'dispatchiq_throughput_window_total',
    help: 'Recent platform activity totals across sliding observation windows.',
    samples: [
      {
        labels: { window: '1h', metric: 'jobs_created' },
        value: throughput.lastHour?.jobsCreated,
      },
      {
        labels: { window: '1h', metric: 'jobs_completed' },
        value: throughput.lastHour?.jobsCompleted,
      },
      {
        labels: { window: '1h', metric: 'attempts_created' },
        value: throughput.lastHour?.attemptsCreated,
      },
      {
        labels: { window: '24h', metric: 'jobs_created' },
        value: throughput.last24Hours?.jobsCreated,
      },
      {
        labels: { window: '24h', metric: 'jobs_completed' },
        value: throughput.last24Hours?.jobsCompleted,
      },
      {
        labels: { window: '24h', metric: 'attempts_created' },
        value: throughput.last24Hours?.attemptsCreated,
      },
    ],
  });

  return `${lines.join('\n')}\n`;
}
