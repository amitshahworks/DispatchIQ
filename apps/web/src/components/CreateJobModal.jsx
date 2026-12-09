import { useState } from 'react';

import { Modal } from './Modal.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { jobsApi } from '../lib/api-client.js';
import { toLocalDateTimeInputValue } from '../lib/formatters.js';
import {
  JOB_PRIORITIES,
  JOB_TYPES,
  REPORT_FORMATS,
  WEBHOOK_METHODS,
  validateCreateJobForm,
} from '../lib/job-validation.js';

function createInitialFormState() {
  const defaultSchedule = new Date(Date.now() + 15 * 60_000);
  return {
    type: 'EMAIL',
    priority: 'MEDIUM',
    maxAttempts: 3,
    idempotencyKey: '',
    scheduleEnabled: false,
    availableAt: toLocalDateTimeInputValue(defaultSchedule),
    emailTo: '',
    emailSubject: '',
    emailBody: '',
    webhookUrl: '',
    webhookMethod: 'POST',
    webhookBody: '',
    reportName: '',
    reportFormat: 'PDF',
    reportFilters: '',
  };
}

export function CreateJobModal({ open, onClose, onCreated }) {
  const toast = useToast();
  const [values, setValues] = useState(createInitialFormState);
  const [fieldErrors, setFieldErrors] = useState({});
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  function updateField(name, value) {
    setValues((prev) => ({ ...prev, [name]: value }));
    setFieldErrors((prev) => {
      if (!prev[name]) {
        return prev;
      }
      const next = { ...prev };
      delete next[name];
      return next;
    });
  }

  function handleClose() {
    if (submitting) {
      return;
    }
    setFieldErrors({});
    setSubmitError('');
    onClose?.();
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setSubmitError('');

    const validation = validateCreateJobForm(values);
    if (!validation.isValid) {
      setFieldErrors(validation.errors);
      return;
    }

    setSubmitting(true);
    try {
      const createdJob = await jobsApi.create(validation.input);
      toast.success(
        createdJob.status === 'SCHEDULED' ? 'Job scheduled' : 'Job queued',
        `${createdJob.type} job ${createdJob.id.slice(0, 8)} submitted.`,
      );
      setValues(createInitialFormState());
      setFieldErrors({});
      onCreated?.(createdJob);
      onClose?.();
    } catch (err) {
      setSubmitError(err?.message || 'Failed to submit job.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title="Submit Background Job"
      description="Worker execution is simulated for MVP EMAIL, WEBHOOK, and REPORT_GENERATION handlers."
      maxWidth="max-w-xl"
    >
      <div className="mb-4 rounded-lg border border-indigo-500/25 bg-indigo-500/10 px-3.5 py-2.5 text-xs text-indigo-200">
        <strong>Simulated MVP Execution:</strong> Workers validate payloads, track attempts,
        retries, and audit logs in PostgreSQL without sending real external emails, HTTP webhooks,
        or files.
      </div>

      {submitError ? (
        <div
          role="alert"
          className="mb-4 rounded-lg border border-rose-500/35 bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-200"
        >
          {submitError}
        </div>
      ) : null}

      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label htmlFor="job-type" className="mb-1.5 block text-xs font-medium text-slate-300">
              Job Type
            </label>
            <select
              id="job-type"
              value={values.type}
              onChange={(e) => updateField('type', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#090b10] px-3 py-2 text-sm text-slate-100"
            >
              {JOB_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="job-priority"
              className="mb-1.5 block text-xs font-medium text-slate-300"
            >
              Priority
            </label>
            <select
              id="job-priority"
              value={values.priority}
              onChange={(e) => updateField('priority', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#090b10] px-3 py-2 text-sm text-slate-100"
            >
              {JOB_PRIORITIES.map((priority) => (
                <option key={priority} value={priority}>
                  {priority}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="job-max-attempts"
              className="mb-1.5 block text-xs font-medium text-slate-300"
            >
              Max Attempts (1–10)
            </label>
            <input
              id="job-max-attempts"
              type="number"
              min={1}
              max={10}
              value={values.maxAttempts}
              onChange={(e) => updateField('maxAttempts', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#090b10] px-3 py-2 text-sm text-slate-100"
            />
            {fieldErrors.maxAttempts ? (
              <p className="mt-1 text-xs text-rose-400">{fieldErrors.maxAttempts}</p>
            ) : null}
          </div>
        </div>

        {/* Dynamic type-specific payload fields */}
        {values.type === 'EMAIL' ? (
          <div className="space-y-3 rounded-lg border border-slate-800 bg-[#090b10]/70 p-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Email Payload (Simulated)
            </p>
            <div>
              <label htmlFor="email-to" className="mb-1 block text-xs font-medium text-slate-300">
                Recipient (to)
              </label>
              <input
                id="email-to"
                type="email"
                value={values.emailTo}
                onChange={(e) => updateField('emailTo', e.target.value)}
                placeholder="recipient@example.com"
                className="w-full rounded-lg border border-slate-700 bg-[#090b10] px-3 py-2 text-sm text-slate-100"
              />
              {fieldErrors.emailTo ? (
                <p className="mt-1 text-xs text-rose-400">{fieldErrors.emailTo}</p>
              ) : null}
            </div>
            <div>
              <label
                htmlFor="email-subject"
                className="mb-1 block text-xs font-medium text-slate-300"
              >
                Subject
              </label>
              <input
                id="email-subject"
                type="text"
                value={values.emailSubject}
                onChange={(e) => updateField('emailSubject', e.target.value)}
                placeholder="Welcome to DispatchIQ"
                className="w-full rounded-lg border border-slate-700 bg-[#090b10] px-3 py-2 text-sm text-slate-100"
              />
              {fieldErrors.emailSubject ? (
                <p className="mt-1 text-xs text-rose-400">{fieldErrors.emailSubject}</p>
              ) : null}
            </div>
            <div>
              <label htmlFor="email-body" className="mb-1 block text-xs font-medium text-slate-300">
                Body (optional)
              </label>
              <textarea
                id="email-body"
                rows={2}
                value={values.emailBody}
                onChange={(e) => updateField('emailBody', e.target.value)}
                placeholder="Optional plain-text message..."
                className="w-full rounded-lg border border-slate-700 bg-[#090b10] px-3 py-2 text-sm text-slate-100"
              />
            </div>
          </div>
        ) : null}

        {values.type === 'WEBHOOK' ? (
          <div className="space-y-3 rounded-lg border border-slate-800 bg-[#090b10]/70 p-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Webhook Payload (Simulated)
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label
                  htmlFor="webhook-url"
                  className="mb-1 block text-xs font-medium text-slate-300"
                >
                  Target URL
                </label>
                <input
                  id="webhook-url"
                  type="url"
                  value={values.webhookUrl}
                  onChange={(e) => updateField('webhookUrl', e.target.value)}
                  placeholder="https://example.com/webhooks/events"
                  className="w-full rounded-lg border border-slate-700 bg-[#090b10] px-3 py-2 text-sm text-slate-100"
                />
                {fieldErrors.webhookUrl ? (
                  <p className="mt-1 text-xs text-rose-400">{fieldErrors.webhookUrl}</p>
                ) : null}
              </div>
              <div>
                <label
                  htmlFor="webhook-method"
                  className="mb-1 block text-xs font-medium text-slate-300"
                >
                  HTTP Method
                </label>
                <select
                  id="webhook-method"
                  value={values.webhookMethod}
                  onChange={(e) => updateField('webhookMethod', e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#090b10] px-3 py-2 text-sm text-slate-100"
                >
                  {WEBHOOK_METHODS.map((method) => (
                    <option key={method} value={method}>
                      {method}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label
                htmlFor="webhook-body"
                className="mb-1 block text-xs font-medium text-slate-300"
              >
                JSON Body (optional)
              </label>
              <textarea
                id="webhook-body"
                rows={2}
                value={values.webhookBody}
                onChange={(e) => updateField('webhookBody', e.target.value)}
                placeholder='{"event": "order.created"}'
                className="w-full rounded-lg border border-slate-700 bg-[#090b10] px-3 py-2 font-mono text-xs text-slate-100"
              />
              {fieldErrors.webhookBody ? (
                <p className="mt-1 text-xs text-rose-400">{fieldErrors.webhookBody}</p>
              ) : null}
            </div>
          </div>
        ) : null}

        {values.type === 'REPORT_GENERATION' ? (
          <div className="space-y-3 rounded-lg border border-slate-800 bg-[#090b10]/70 p-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Report Payload (Simulated)
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label
                  htmlFor="report-name"
                  className="mb-1 block text-xs font-medium text-slate-300"
                >
                  Report Identifier
                </label>
                <input
                  id="report-name"
                  type="text"
                  value={values.reportName}
                  onChange={(e) => updateField('reportName', e.target.value)}
                  placeholder="monthly-usage-summary"
                  className="w-full rounded-lg border border-slate-700 bg-[#090b10] px-3 py-2 text-sm text-slate-100"
                />
                {fieldErrors.reportName ? (
                  <p className="mt-1 text-xs text-rose-400">{fieldErrors.reportName}</p>
                ) : null}
              </div>
              <div>
                <label
                  htmlFor="report-format"
                  className="mb-1 block text-xs font-medium text-slate-300"
                >
                  Format
                </label>
                <select
                  id="report-format"
                  value={values.reportFormat}
                  onChange={(e) => updateField('reportFormat', e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#090b10] px-3 py-2 text-sm text-slate-100"
                >
                  {REPORT_FORMATS.map((fmt) => (
                    <option key={fmt} value={fmt}>
                      {fmt}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label
                htmlFor="report-filters"
                className="mb-1 block text-xs font-medium text-slate-300"
              >
                Filters JSON (optional)
              </label>
              <textarea
                id="report-filters"
                rows={2}
                value={values.reportFilters}
                onChange={(e) => updateField('reportFilters', e.target.value)}
                placeholder='{"status": "COMPLETED"}'
                className="w-full rounded-lg border border-slate-700 bg-[#090b10] px-3 py-2 font-mono text-xs text-slate-100"
              />
              {fieldErrors.reportFilters ? (
                <p className="mt-1 text-xs text-rose-400">{fieldErrors.reportFilters}</p>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Optional scheduling & idempotency */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="job-idempotency"
              className="mb-1.5 block text-xs font-medium text-slate-300"
            >
              Idempotency Key (optional)
            </label>
            <input
              id="job-idempotency"
              type="text"
              value={values.idempotencyKey}
              onChange={(e) => updateField('idempotencyKey', e.target.value)}
              placeholder="order-123-confirmation"
              className="w-full rounded-lg border border-slate-700 bg-[#090b10] px-3 py-2 font-mono text-xs text-slate-100"
            />
            {fieldErrors.idempotencyKey ? (
              <p className="mt-1 text-xs text-rose-400">{fieldErrors.idempotencyKey}</p>
            ) : null}
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label htmlFor="job-available-at" className="text-xs font-medium text-slate-300">
                Schedule for later
              </label>
              <input
                id="job-schedule-toggle"
                type="checkbox"
                checked={values.scheduleEnabled}
                onChange={(e) => updateField('scheduleEnabled', e.target.checked)}
                className="h-4 w-4 rounded border-slate-700 bg-[#090b10] text-indigo-600"
              />
            </div>
            <input
              id="job-available-at"
              type="datetime-local"
              disabled={!values.scheduleEnabled}
              value={values.availableAt}
              onChange={(e) => updateField('availableAt', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#090b10] px-3 py-1.5 text-sm text-slate-100 disabled:opacity-40"
            />
            {fieldErrors.availableAt ? (
              <p className="mt-1 text-xs text-rose-400">{fieldErrors.availableAt}</p>
            ) : null}
          </div>
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-slate-800/80 pt-4">
          <button
            type="button"
            onClick={handleClose}
            disabled={submitting}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-sm font-medium text-slate-300 transition hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:opacity-50"
          >
            {submitting ? 'Submitting...' : values.scheduleEnabled ? 'Schedule Job' : 'Submit Job'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
