import { describe, expect, it } from 'vitest';

import { formatPrometheusMetrics } from './prometheus-formatter.js';

describe('formatPrometheusMetrics', () => {
  it('formats complete platform metrics in valid Prometheus 0.0.4 exposition text', () => {
    const output = formatPrometheusMetrics({
      generatedAt: '2026-12-09T10:00:00.000Z',
      queue: {
        total: 10,
        scheduled: 1,
        queued: 2,
        processing: 1,
        retrying: 1,
        completed: 3,
        failed: 1,
        deadLetter: 1,
        cancelled: 0,
        pending: 4,
        claimable: 2,
        oldestClaimableJobAgeMs: 4500,
      },
      workers: {
        total: 3,
        starting: 0,
        online: 1,
        busy: 1,
        unhealthy: 0,
        offline: 1,
        stopping: 0,
        active: 2,
        available: 1,
        stale: 0,
      },
      execution: {
        totalAttempts: 12,
        processing: 1,
        completed: 8,
        failed: 2,
        timedOut: 1,
        successRate: 72.73,
        failureRate: 18.18,
        timeoutRate: 9.09,
        averageDurationMs: 250,
        averageAttemptsPerJob: 1.2,
        averageQueueLatencyMs: 120,
        maximumQueueLatencyMs: 600,
      },
      throughput: {
        lastHour: { jobsCreated: 5, jobsCompleted: 3, attemptsCreated: 6 },
        last24Hours: { jobsCreated: 10, jobsCompleted: 8, attemptsCreated: 12 },
      },
    });

    expect(output.endsWith('\n')).toBe(true);
    expect(output).toContain('# HELP dispatchiq_jobs_total ');
    expect(output).toContain('# TYPE dispatchiq_jobs_total gauge');
    expect(output).toContain('dispatchiq_jobs_total{status="DEAD_LETTER"} 1');
    expect(output).toContain('dispatchiq_queue_oldest_claimable_age_seconds 4.5');
    expect(output).toContain('dispatchiq_workers_active 2');
    expect(output).toContain('dispatchiq_job_attempts_total{status="TIMED_OUT"} 1');
    expect(output).toContain('dispatchiq_job_execution_rate_percent{outcome="success"} 72.73');
    expect(output).toContain('dispatchiq_job_execution_avg_duration_seconds 0.25');
    expect(output).toContain('dispatchiq_job_queue_latency_avg_seconds 0.12');
    expect(output).toContain('dispatchiq_job_queue_latency_max_seconds 0.6');
    expect(output).toContain(
      'dispatchiq_throughput_window_total{window="1h",metric="jobs_completed"} 3',
    );

    // Never emit NaN, null, user IDs, or payloads
    expect(output).not.toMatch(/\b(NaN|null|undefined)\b/);
  });

  it('defaults nullable timing metrics safely to zero', () => {
    const output = formatPrometheusMetrics({
      queue: { oldestClaimableJobAgeMs: null },
      workers: {},
      execution: {
        averageDurationMs: null,
        averageQueueLatencyMs: null,
        maximumQueueLatencyMs: null,
      },
      throughput: {},
    });

    expect(output).toContain('dispatchiq_queue_oldest_claimable_age_seconds 0');
    expect(output).toContain('dispatchiq_job_execution_avg_duration_seconds 0');
    expect(output).toContain('dispatchiq_job_queue_latency_avg_seconds 0');
    expect(output).toContain('dispatchiq_job_queue_latency_max_seconds 0');
    expect(output).not.toMatch(/\b(NaN|null|undefined)\b/);
  });
});
