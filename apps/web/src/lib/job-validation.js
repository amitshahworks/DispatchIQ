/**
 * @file job-validation.js
 * @description Client-side job validation aligned directly with backend
 * `apps/api/src/jobs/job.validation.js` rules.
 */

export const JOB_TYPES = ['EMAIL', 'WEBHOOK', 'REPORT_GENERATION'];
export const JOB_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH'];
export const JOB_STATUSES = [
  'SCHEDULED',
  'QUEUED',
  'PROCESSING',
  'RETRYING',
  'COMPLETED',
  'FAILED',
  'DEAD_LETTER',
  'CANCELLED',
];
export const CANCELLABLE_JOB_STATUSES = ['SCHEDULED', 'QUEUED', 'RETRYING'];
export const WEBHOOK_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
export const REPORT_FORMATS = ['PDF', 'CSV', 'JSON'];

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateCreateJobForm(values) {
  const errors = {};

  if (!JOB_TYPES.includes(values.type)) {
    errors.type = 'Select a supported job type.';
  }

  if (!JOB_PRIORITIES.includes(values.priority)) {
    errors.priority = 'Select a valid priority.';
  }

  const maxAttempts = Number(values.maxAttempts);
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) {
    errors.maxAttempts = 'Max attempts must be an integer between 1 and 10.';
  }

  if (values.idempotencyKey && values.idempotencyKey.trim().length > 255) {
    errors.idempotencyKey = 'Idempotency key cannot exceed 255 characters.';
  }

  let parsedAvailableAt;
  if (values.scheduleEnabled) {
    if (!values.availableAt) {
      errors.availableAt = 'Select a scheduled execution date and time.';
    } else {
      const date = new Date(values.availableAt);
      if (Number.isNaN(date.getTime())) {
        errors.availableAt = 'Scheduled time must be a valid date and time.';
      } else {
        parsedAvailableAt = date.toISOString();
      }
    }
  }

  let payload = {};

  if (values.type === 'EMAIL') {
    const to = (values.emailTo ?? '').trim();
    const subject = (values.emailSubject ?? '').trim();
    const body = values.emailBody ?? '';

    if (!to || !EMAIL_PATTERN.test(to)) {
      errors.emailTo = 'Enter a valid recipient email address.';
    }
    if (!subject) {
      errors.emailSubject = 'Subject is required.';
    }

    payload = {
      to,
      subject,
      ...(body.trim().length > 0 ? { body } : {}),
    };
  } else if (values.type === 'WEBHOOK') {
    const rawUrl = (values.webhookUrl ?? '').trim();
    const method = (values.webhookMethod ?? 'POST').trim().toUpperCase();

    if (!rawUrl) {
      errors.webhookUrl = 'Webhook URL is required.';
    } else {
      try {
        const parsedUrl = new URL(rawUrl);
        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
          errors.webhookUrl = 'Webhook URL must use http:// or https://.';
        }
      } catch {
        errors.webhookUrl = 'Enter a valid HTTP or HTTPS URL.';
      }
    }

    if (!WEBHOOK_METHODS.includes(method)) {
      errors.webhookMethod = 'Select a supported HTTP method.';
    }

    let parsedBody;
    if (values.webhookBody && values.webhookBody.trim().length > 0) {
      try {
        parsedBody = JSON.parse(values.webhookBody);
      } catch {
        errors.webhookBody = 'Webhook JSON body must be valid JSON.';
      }
    }

    payload = {
      url: rawUrl,
      method,
      ...(parsedBody !== undefined ? { body: parsedBody } : {}),
    };
  } else if (values.type === 'REPORT_GENERATION') {
    const report = (values.reportName ?? '').trim();
    const format = (values.reportFormat ?? 'PDF').trim().toUpperCase();

    if (!report) {
      errors.reportName = 'Report identifier is required.';
    }

    if (!REPORT_FORMATS.includes(format)) {
      errors.reportFormat = 'Select PDF, CSV, or JSON.';
    }

    let parsedFilters;
    if (values.reportFilters && values.reportFilters.trim().length > 0) {
      try {
        parsedFilters = JSON.parse(values.reportFilters);
      } catch {
        errors.reportFilters = 'Filters must be valid JSON.';
      }
    }

    payload = {
      report,
      format,
      ...(parsedFilters !== undefined ? { filters: parsedFilters } : {}),
    };
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors,
    input: {
      type: values.type,
      priority: values.priority,
      maxAttempts,
      payload,
      ...(values.idempotencyKey && values.idempotencyKey.trim()
        ? { idempotencyKey: values.idempotencyKey.trim() }
        : {}),
      ...(parsedAvailableAt ? { availableAt: parsedAvailableAt } : {}),
    },
  };
}
