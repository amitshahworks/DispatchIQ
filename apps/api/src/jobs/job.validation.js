/**
 * @file job.validation.js
 * @description Zod schemas for validating DispatchIQ job-management requests.
 *
 * These schemas validate and normalize client input only. Job ownership,
 * lifecycle transitions, retry eligibility, and persistence rules belong to
 * the service and repository layers.
 */

import {
  JOB_PRIORITIES,
  JOB_STATUSES,
  JOB_TYPES,
  REPORT_SUPPORTED_FORMATS,
  WEBHOOK_SUPPORTED_METHODS,
} from '@dispatchiq/shared';
import { z } from 'zod';

/**
 * Validates an ISO date-time and converts it to a Date instance.
 */
const optionalAvailableAtSchema = z.iso
  .datetime({
    offset: true,
    message: 'availableAt must be a valid ISO 8601 date-time.',
  })
  .transform((value) => new Date(value))
  .optional();

/**
 * Validates EMAIL job payloads at API ingestion, aligned with the worker
 * email handler contract.
 */
export const emailPayloadSchema = z.object({
  to: z.string().trim().email('EMAIL job payload requires a valid "to" address.'),
  subject: z.string().trim().min(1, 'EMAIL job payload requires a non-empty "subject".'),
  body: z.string('EMAIL job payload "body" must be a string when provided.').optional(),
});

/**
 * Validates WEBHOOK job payloads at API ingestion, aligned with the worker
 * webhook handler contract.
 */
export const webhookPayloadSchema = z.object({
  url: z
    .string()
    .trim()
    .min(1, 'WEBHOOK job payload requires a non-empty "url".')
    .url('WEBHOOK job payload requires a valid URL.')
    .refine((value) => {
      const protocol = new URL(value).protocol;
      return protocol === 'http:' || protocol === 'https:';
    }, 'WEBHOOK URL must use the HTTP or HTTPS protocol.'),
  method: z
    .preprocess(
      (value) => (typeof value === 'string' ? value.trim().toUpperCase() : value),
      z.enum(WEBHOOK_SUPPORTED_METHODS, {
        message: 'WEBHOOK method is not supported.',
      }),
    )
    .optional(),
  body: z.unknown().optional(),
});

/**
 * Validates REPORT_GENERATION job payloads at API ingestion, aligned with the
 * worker report handler contract.
 */
export const reportGenerationPayloadSchema = z
  .object({
    report: z
      .string()
      .trim()
      .min(1, 'REPORT_GENERATION payload "report" cannot be empty.')
      .optional(),
    reportType: z
      .string()
      .trim()
      .min(1, 'REPORT_GENERATION payload "reportType" cannot be empty.')
      .optional(),
    format: z
      .preprocess(
        (value) => (typeof value === 'string' ? value.trim().toUpperCase() : value),
        z.enum(REPORT_SUPPORTED_FORMATS, {
          message: 'REPORT_GENERATION format is not supported.',
        }),
      )
      .optional(),
    filters: z.unknown().optional(),
  })
  .refine(
    (payload) => Boolean(payload.report || payload.reportType),
    'REPORT_GENERATION payload requires a non-empty "report" or "reportType".',
  );

const baseCreateJobFields = {
  priority: z.enum(JOB_PRIORITIES).default('MEDIUM'),

  idempotencyKey: z
    .string()
    .trim()
    .min(1, 'Idempotency key cannot be empty.')
    .max(255, 'Idempotency key cannot exceed 255 characters.')
    .optional(),

  maxAttempts: z.coerce
    .number()
    .int()
    .min(1, 'maxAttempts must be at least 1.')
    .max(10, 'maxAttempts cannot exceed 10.')
    .default(3),

  availableAt: optionalAvailableAtSchema,
};

/**
 * Validates job creation input with type-specific payload enforcement.
 */
export const createJobSchema = z.discriminatedUnion('type', [
  z.object({
    ...baseCreateJobFields,
    type: z.literal('EMAIL'),
    payload: emailPayloadSchema,
  }),
  z.object({
    ...baseCreateJobFields,
    type: z.literal('WEBHOOK'),
    payload: webhookPayloadSchema,
  }),
  z.object({
    ...baseCreateJobFields,
    type: z.literal('REPORT_GENERATION'),
    payload: reportGenerationPayloadSchema,
  }),
]);

/**
 * Validates filters and pagination for a user's job list.
 */
export const listJobsQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),

  limit: z.coerce.number().int().min(1).max(100).default(20),

  status: z.enum(JOB_STATUSES).optional(),

  type: z.enum(JOB_TYPES).optional(),
});

/**
 * Validates filters and pagination for a user's dead-letter job list.
 */
export const listDeadLetterJobsQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),

  limit: z.coerce.number().int().min(1).max(100).default(20),

  type: z.enum(JOB_TYPES).optional(),
});

/**
 * Validates a job identifier supplied through route parameters.
 */
export const jobIdParamsSchema = z.object({
  jobId: z.uuid('jobId must be a valid UUID.'),
});
