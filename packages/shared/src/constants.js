/**
 * Shared HTTP and pagination constants used across DispatchIQ.
 */

export const HTTP_STATUS = Object.freeze({
  OK: 200,
  CREATED: 201,
  NO_CONTENT: 204,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  UNPROCESSABLE_ENTITY: 422,
  TOO_MANY_REQUESTS: 429,
  INTERNAL_SERVER_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
});

export const PAGINATION_DEFAULTS = Object.freeze({
  PAGE: 1,
  LIMIT: 20,
  MAX_LIMIT: 100,
});

export const JOB_TYPES = Object.freeze(['EMAIL', 'WEBHOOK', 'REPORT_GENERATION']);

export const JOB_PRIORITIES = Object.freeze(['LOW', 'MEDIUM', 'HIGH']);

export const JOB_STATUSES = Object.freeze([
  'SCHEDULED',
  'QUEUED',
  'PROCESSING',
  'RETRYING',
  'COMPLETED',
  'FAILED',
  'DEAD_LETTER',
  'CANCELLED',
]);

export const WEBHOOK_SUPPORTED_METHODS = Object.freeze(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

export const REPORT_SUPPORTED_FORMATS = Object.freeze(['PDF', 'CSV', 'JSON']);

export const WORKER_HEALTH_DEFAULTS = Object.freeze({
  HEARTBEAT_INTERVAL_MS: 10_000,
  STALE_AFTER_MS: 30_000,
  RECOVERY_INTERVAL_MS: 15_000,
  EXECUTION_TIMEOUT_MS: 30_000,
});
