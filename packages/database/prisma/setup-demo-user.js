/**
 * @file setup-demo-user.js
 * @description Idempotent, non-destructive provisioning script for the
 * restricted DispatchIQ public demo account (`demo@dispatchiq.dev`).
 *
 * Refuses to execute in production unless ALLOW_PRODUCTION_DEMO_SCRIPT=true,
 * never runs destructive deletes on existing records, and refuses to repurpose
 * non-USER accounts such as ADMIN users.
 */

import 'dotenv/config';

import { pathToFileURL } from 'node:url';
import bcrypt from 'bcryptjs';

import {
  AttemptStatus,
  JobPriority,
  JobStatus,
  JobType,
  LogEvent,
  LogLevel,
  UserRole,
} from '../generated/prisma/client.ts';
import { prisma } from '../src/client.js';

const DEFAULT_DEMO_EMAIL = 'demo@dispatchiq.dev';
const PASSWORD_SALT_ROUNDS = 12;

function resolveDemoEmail(override) {
  return (override ?? process.env.DEMO_USER_EMAIL ?? DEFAULT_DEMO_EMAIL).trim().toLowerCase();
}

function resolveDemoPassword(override) {
  const password = override ?? process.env.DEMO_USER_PASSWORD;
  if (!password || password.length < 8) {
    throw new Error('DEMO_USER_PASSWORD must be configured with at least 8 characters.');
  }
  return password;
}

/**
 * Provisions or verifies the restricted public demo user and realistic synthetic
 * job history without modifying any existing users or non-demo records.
 *
 * @param {import('../generated/prisma/client.ts').PrismaClient} db Prisma client.
 * @param {{ demoEmail?: string, demoPassword?: string, now?: Date }} [options]
 */
export async function provisionDemoUser(db, options = {}) {
  const demoEmail = resolveDemoEmail(options.demoEmail);
  const demoPassword = resolveDemoPassword(options.demoPassword);
  const now = options.now ?? new Date();
  const minutesAgo = (minutes) => new Date(now.getTime() - minutes * 60 * 1000);
  const minutesFromNow = (minutes) => new Date(now.getTime() + minutes * 60 * 1000);

  const existingUser = await db.user.findUnique({
    where: { email: demoEmail },
    select: { id: true, email: true, role: true },
  });

  if (existingUser) {
    if (existingUser.role !== UserRole.USER) {
      throw new Error(
        `Refusing to repurpose existing non-USER account (${existingUser.email}, role=${existingUser.role}).`,
      );
    }

    const [apiKeyCount, nonDemoJobCount, demoJobCount] = await Promise.all([
      db.apiKey.count({ where: { userId: existingUser.id } }),
      db.job.count({
        where: {
          userId: existingUser.id,
          OR: [{ idempotencyKey: null }, { NOT: { idempotencyKey: { startsWith: 'demo-' } } }],
        },
      }),
      db.job.count({
        where: {
          userId: existingUser.id,
          idempotencyKey: { startsWith: 'demo-' },
        },
      }),
    ]);

    if (apiKeyCount > 0 || nonDemoJobCount > 0 || demoJobCount === 0) {
      throw new Error(`Refusing to repurpose existing non-demo account (${existingUser.email}).`);
    }
  }

  const passwordHash = await bcrypt.hash(demoPassword, PASSWORD_SALT_ROUNDS);

  const demoUser = existingUser
    ? await db.user.update({
        where: { id: existingUser.id },
        data: {
          passwordHash,
          role: UserRole.USER,
        },
        select: { id: true, email: true, role: true },
      })
    : await db.user.create({
        data: {
          email: demoEmail,
          passwordHash,
          role: UserRole.USER,
        },
        select: { id: true, email: true, role: true },
      });

  const existingJobCount = await db.job.count({
    where: { userId: demoUser.id },
  });

  if (existingJobCount === 0) {
    const sampleDefinitions = [
      {
        type: JobType.EMAIL,
        status: JobStatus.COMPLETED,
        priority: JobPriority.HIGH,
        payload: {
          to: 'onboarding@demo.dispatchiq.invalid',
          subject: 'Workspace welcome digest',
          body: 'Synthetic demo email notification.',
        },
        idempotencyKey: 'demo-email-completed-001',
        attemptCount: 1,
        maxAttempts: 3,
        availableAt: minutesAgo(95),
        completedAt: minutesAgo(94),
        attempts: [
          {
            attemptNumber: 1,
            status: AttemptStatus.COMPLETED,
            availableAt: minutesAgo(95),
            startedAt: minutesAgo(95),
            finishedAt: minutesAgo(94),
            durationMs: 420,
          },
        ],
        logs: [
          {
            level: LogLevel.INFO,
            event: LogEvent.JOB_QUEUED,
            message: 'Synthetic demo job queued for email dispatch.',
          },
          {
            level: LogLevel.INFO,
            event: LogEvent.JOB_PROCESSING,
            message: 'Worker claimed job via FOR UPDATE SKIP LOCKED.',
          },
          {
            level: LogLevel.INFO,
            event: LogEvent.JOB_COMPLETED,
            message: 'Simulated EMAIL handler completed successfully.',
          },
        ],
      },
      {
        type: JobType.REPORT_GENERATION,
        status: JobStatus.COMPLETED,
        priority: JobPriority.MEDIUM,
        payload: {
          reportType: 'daily-queue-throughput',
          format: 'CSV',
        },
        idempotencyKey: 'demo-report-completed-002',
        attemptCount: 2,
        maxAttempts: 3,
        availableAt: minutesAgo(75),
        completedAt: minutesAgo(62),
        attempts: [
          {
            attemptNumber: 1,
            status: AttemptStatus.FAILED,
            availableAt: minutesAgo(75),
            startedAt: minutesAgo(75),
            finishedAt: minutesAgo(74),
            durationMs: 910,
            error: 'Transient storage lock contention; scheduled retry.',
          },
          {
            attemptNumber: 2,
            status: AttemptStatus.COMPLETED,
            availableAt: minutesAgo(63),
            startedAt: minutesAgo(63),
            finishedAt: minutesAgo(62),
            durationMs: 640,
          },
        ],
        logs: [
          {
            level: LogLevel.INFO,
            event: LogEvent.JOB_QUEUED,
            message: 'Synthetic report generation job queued.',
          },
          {
            level: LogLevel.WARN,
            event: LogEvent.JOB_RETRYING,
            message: 'Attempt 1 failed; exponential backoff scheduled.',
          },
          {
            level: LogLevel.INFO,
            event: LogEvent.JOB_COMPLETED,
            message: 'Simulated REPORT_GENERATION succeeded on retry.',
          },
        ],
      },
      {
        type: JobType.WEBHOOK,
        status: JobStatus.FAILED,
        priority: JobPriority.HIGH,
        payload: {
          url: 'https://hooks.example.invalid/billing/invoice-paid',
          method: 'POST',
          body: { event: 'invoice.paid' },
        },
        idempotencyKey: 'demo-webhook-failed-003',
        attemptCount: 3,
        maxAttempts: 3,
        availableAt: minutesAgo(50),
        lastError: 'Simulated timeout: upstream webhook did not respond within 30000ms.',
        attempts: [
          {
            attemptNumber: 1,
            status: AttemptStatus.FAILED,
            availableAt: minutesAgo(50),
            startedAt: minutesAgo(50),
            finishedAt: minutesAgo(49),
            durationMs: 1200,
            error: 'HTTP 502 Bad Gateway from simulated endpoint.',
          },
          {
            attemptNumber: 2,
            status: AttemptStatus.TIMED_OUT,
            availableAt: minutesAgo(45),
            startedAt: minutesAgo(45),
            finishedAt: minutesAgo(44),
            durationMs: 30_000,
            error: 'Attempt exceeded WORKER_EXECUTION_TIMEOUT_MS.',
          },
          {
            attemptNumber: 3,
            status: AttemptStatus.FAILED,
            availableAt: minutesAgo(38),
            startedAt: minutesAgo(38),
            finishedAt: minutesAgo(37),
            durationMs: 1150,
            error: 'Simulated timeout: upstream webhook did not respond within 30000ms.',
          },
        ],
        logs: [
          {
            level: LogLevel.INFO,
            event: LogEvent.JOB_QUEUED,
            message: 'Synthetic webhook dispatch queued.',
          },
          {
            level: LogLevel.WARN,
            event: LogEvent.JOB_RETRYING,
            message: 'Retrying webhook delivery after transient failure.',
          },
          {
            level: LogLevel.ERROR,
            event: LogEvent.JOB_FAILED,
            message: 'Webhook attempt failed with bounded timeout error.',
          },
        ],
      },
      {
        type: JobType.WEBHOOK,
        status: JobStatus.DEAD_LETTER,
        priority: JobPriority.HIGH,
        payload: {
          url: 'https://hooks.example.invalid/orders/fulfillment',
          method: 'POST',
          body: { event: 'order.dispatched' },
        },
        idempotencyKey: 'demo-webhook-dlq-004',
        attemptCount: 3,
        maxAttempts: 3,
        availableAt: minutesAgo(140),
        lastError: 'Exhausted 3/3 attempts: simulated downstream endpoint returned HTTP 503.',
        attempts: [
          {
            attemptNumber: 1,
            status: AttemptStatus.FAILED,
            availableAt: minutesAgo(140),
            startedAt: minutesAgo(140),
            finishedAt: minutesAgo(139),
            durationMs: 850,
            error: 'Simulated downstream HTTP 503 Service Unavailable.',
          },
          {
            attemptNumber: 2,
            status: AttemptStatus.FAILED,
            availableAt: minutesAgo(130),
            startedAt: minutesAgo(130),
            finishedAt: minutesAgo(129),
            durationMs: 900,
            error: 'Simulated downstream HTTP 503 Service Unavailable.',
          },
          {
            attemptNumber: 3,
            status: AttemptStatus.FAILED,
            availableAt: minutesAgo(115),
            startedAt: minutesAgo(115),
            finishedAt: minutesAgo(114),
            durationMs: 920,
            error: 'Exhausted 3/3 attempts: simulated downstream endpoint returned HTTP 503.',
          },
        ],
        logs: [
          {
            level: LogLevel.INFO,
            event: LogEvent.JOB_QUEUED,
            message: 'Synthetic webhook job queued.',
          },
          {
            level: LogLevel.WARN,
            event: LogEvent.JOB_RETRYING,
            message: 'Backoff retry scheduled after HTTP 503.',
          },
          {
            level: LogLevel.ERROR,
            event: LogEvent.JOB_DEAD_LETTERED,
            message: 'Moved to Dead Letter Queue after exhausting maxAttempts (3).',
          },
        ],
      },
      {
        type: JobType.REPORT_GENERATION,
        status: JobStatus.DEAD_LETTER,
        priority: JobPriority.MEDIUM,
        payload: {
          reportType: 'monthly-ledger-export',
          format: 'PDF',
        },
        idempotencyKey: 'demo-report-dlq-005',
        attemptCount: 3,
        maxAttempts: 3,
        availableAt: minutesAgo(200),
        lastError: 'Simulated renderer crash recovery exhausted maxAttempts.',
        attempts: [
          {
            attemptNumber: 1,
            status: AttemptStatus.TIMED_OUT,
            availableAt: minutesAgo(200),
            startedAt: minutesAgo(200),
            finishedAt: minutesAgo(199),
            durationMs: 30_000,
            error: 'Cooperative AbortSignal cancelled timed-out attempt.',
          },
          {
            attemptNumber: 2,
            status: AttemptStatus.FAILED,
            availableAt: minutesAgo(185),
            startedAt: minutesAgo(185),
            finishedAt: minutesAgo(184),
            durationMs: 1400,
            error: 'Stale worker lease recovered; attempt failed validation.',
          },
          {
            attemptNumber: 3,
            status: AttemptStatus.FAILED,
            availableAt: minutesAgo(165),
            startedAt: minutesAgo(165),
            finishedAt: minutesAgo(164),
            durationMs: 1350,
            error: 'Simulated renderer crash recovery exhausted maxAttempts.',
          },
        ],
        logs: [
          {
            level: LogLevel.INFO,
            event: LogEvent.JOB_QUEUED,
            message: 'Synthetic ledger export queued.',
          },
          {
            level: LogLevel.ERROR,
            event: LogEvent.JOB_DEAD_LETTERED,
            message: 'Moved to Dead Letter Queue after 3 failed attempts.',
          },
        ],
      },
      {
        type: JobType.EMAIL,
        status: JobStatus.RETRYING,
        priority: JobPriority.MEDIUM,
        payload: {
          to: 'digest@demo.dispatchiq.invalid',
          subject: 'Weekly queue summary',
          body: 'Synthetic retry example.',
        },
        idempotencyKey: 'demo-email-retrying-006',
        attemptCount: 1,
        maxAttempts: 4,
        availableAt: minutesFromNow(15),
        lastError: 'Simulated transient SMTP rate limit; waiting for exponential backoff.',
        attempts: [
          {
            attemptNumber: 1,
            status: AttemptStatus.FAILED,
            availableAt: minutesAgo(12),
            startedAt: minutesAgo(12),
            finishedAt: minutesAgo(11),
            durationMs: 510,
            error: 'Simulated transient SMTP rate limit.',
          },
        ],
        logs: [
          {
            level: LogLevel.INFO,
            event: LogEvent.JOB_QUEUED,
            message: 'Synthetic digest email queued.',
          },
          {
            level: LogLevel.WARN,
            event: LogEvent.JOB_RETRYING,
            message: 'Scheduled exponential backoff retry.',
          },
        ],
      },
      {
        type: JobType.EMAIL,
        status: JobStatus.QUEUED,
        priority: JobPriority.LOW,
        payload: {
          to: 'audit-archive@demo.dispatchiq.invalid',
          subject: 'Compliance archive notice',
          body: 'Synthetic queued job example.',
        },
        idempotencyKey: 'demo-email-queued-007',
        attemptCount: 0,
        maxAttempts: 3,
        availableAt: minutesAgo(3),
        attempts: [],
        logs: [
          {
            level: LogLevel.INFO,
            event: LogEvent.JOB_QUEUED,
            message: 'Synthetic job waiting in queue.',
          },
        ],
      },
      {
        type: JobType.REPORT_GENERATION,
        status: JobStatus.SCHEDULED,
        priority: JobPriority.LOW,
        payload: {
          reportType: 'scheduled-sla-audit',
          format: 'JSON',
        },
        idempotencyKey: 'demo-report-scheduled-008',
        attemptCount: 0,
        maxAttempts: 3,
        scheduledAt: minutesFromNow(90),
        availableAt: minutesFromNow(90),
        attempts: [],
        logs: [
          {
            level: LogLevel.INFO,
            event: LogEvent.JOB_SCHEDULED,
            message: 'Scheduled for future execution window.',
          },
        ],
      },
    ];

    for (const def of sampleDefinitions) {
      const createdJob = await db.job.create({
        data: {
          userId: demoUser.id,
          type: def.type ?? JobType.EMAIL,
          status: def.status,
          priority: def.priority,
          payload: def.payload,
          idempotencyKey: def.idempotencyKey,
          attemptCount: def.attemptCount,
          maxAttempts: def.maxAttempts,
          scheduledAt: def.scheduledAt ?? null,
          availableAt: def.availableAt,
          lastError: def.lastError ?? null,
          completedAt: def.completedAt ?? null,
        },
      });

      if (def.attempts.length > 0) {
        await db.jobAttempt.createMany({
          data: def.attempts.map((attempt) => ({
            jobId: createdJob.id,
            ...attempt,
          })),
        });
      }

      if (def.logs.length > 0) {
        await db.jobLog.createMany({
          data: def.logs.map((logEntry) => ({
            jobId: createdJob.id,
            ...logEntry,
          })),
        });
      }
    }
  }

  return demoUser;
}

async function main() {
  if (
    process.env.NODE_ENV === 'production' &&
    process.env.ALLOW_PRODUCTION_DEMO_SCRIPT !== 'true'
  ) {
    throw new Error(
      'Refusing to run demo provisioning in production without ALLOW_PRODUCTION_DEMO_SCRIPT=true.',
    );
  }

  try {
    const demoUser = await provisionDemoUser(prisma);
    // eslint-disable-next-line no-console
    console.log('DispatchIQ demo user verified:', demoUser);
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    // eslint-disable-next-line no-console
    console.error('DispatchIQ demo provisioning failed:', error);
    process.exitCode = 1;
  });
}
