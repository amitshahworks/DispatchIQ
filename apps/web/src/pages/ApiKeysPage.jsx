import { useCallback, useEffect, useState } from 'react';

import { ConfirmDialog } from '../components/ConfirmDialog.jsx';
import { IconCopy, IconPlus, IconRefresh } from '../components/Icons.jsx';
import { Modal } from '../components/Modal.jsx';
import { EmptyState, ErrorAlert, LoadingSkeleton, PageHeader } from '../components/StateViews.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { apiKeysApi } from '../lib/api-client.js';
import { formatDateTime, formatRelativeTime, truncateId } from '../lib/formatters.js';

export function ApiKeysPage() {
  const toast = useToast();

  const [keys, setKeys] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [createOpen, setCreateOpen] = useState(false);
  const [keyName, setKeyName] = useState('');
  const [nameError, setNameError] = useState('');
  const [creating, setCreating] = useState(false);

  // Ephemeral one-time secret shown ONLY inside creation modal until closed
  const [createdSecret, setCreatedSecret] = useState(null);

  const [revokeTarget, setRevokeTarget] = useState(null);
  const [revoking, setRevoking] = useState(false);

  const loadKeys = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await apiKeysApi.list();
      setKeys(Array.isArray(response) ? response : []);
    } catch (err) {
      setError(err?.message || 'Failed to load API keys.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadKeys();
  }, [loadKeys]);

  function handleCloseCreate() {
    if (creating) {
      return;
    }
    setCreateOpen(false);
    setKeyName('');
    setNameError('');
    setCreatedSecret(null);
  }

  async function handleCreateSubmit(event) {
    event.preventDefault();
    const trimmed = keyName.trim();

    if (!trimmed) {
      setNameError('API key name is required.');
      return;
    }
    if (trimmed.length > 100) {
      setNameError('API key name cannot exceed 100 characters.');
      return;
    }

    setNameError('');
    setCreating(true);
    try {
      const result = await apiKeysApi.create({ name: trimmed });
      setCreatedSecret(result.key);
      setKeyName('');
      toast.success('API key created', 'Copy your secret now—it will not be shown again.');
      await loadKeys();
    } catch (err) {
      setNameError(err?.message || 'Failed to create API key.');
    } finally {
      setCreating(false);
    }
  }

  async function handleCopySecret() {
    if (!createdSecret) {
      return;
    }
    try {
      await navigator.clipboard.writeText(createdSecret);
      toast.success('Copied to clipboard', 'API key secret copied.');
    } catch {
      toast.error('Copy failed', 'Please copy the API key manually.');
    }
  }

  async function handleConfirmRevoke() {
    if (!revokeTarget) {
      return;
    }
    setRevoking(true);
    try {
      await apiKeysApi.revoke(revokeTarget.id);
      toast.success('API key revoked', `"${revokeTarget.name}" can no longer submit jobs.`);
      setRevokeTarget(null);
      await loadKeys();
    } catch (err) {
      toast.error('Revocation failed', err?.message || 'Unable to revoke API key.');
    } finally {
      setRevoking(false);
    }
  }

  return (
    <div>
      <PageHeader
        title="API Keys"
        description="Programmatic credentials (`X-API-Key`) scoped to submitting jobs via POST /api/v1/jobs."
        actions={
          <>
            <button
              type="button"
              onClick={() => void loadKeys()}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700/90 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
            >
              <IconRefresh className="h-3.5 w-3.5" />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-indigo-500"
            >
              <IconPlus className="h-3.5 w-3.5" />
              Create API Key
            </button>
          </>
        }
      />

      {error ? <ErrorAlert message={error} onRetry={loadKeys} /> : null}

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : keys.length === 0 ? (
        <EmptyState
          title="No API keys created"
          description="Create an API key for CI pipelines or backend services to enqueue jobs programmatically."
          action={
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500"
            >
              Create API Key
            </button>
          }
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-800/80 bg-[#0d1017]">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800/80 bg-[#10141d] text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-medium">Name</th>
                  <th className="px-4 py-3 font-medium">Key ID</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Last Used</th>
                  <th className="px-4 py-3 font-medium">Created</th>
                  <th className="px-4 py-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {keys.map((apiKey) => {
                  const isRevoked = Boolean(apiKey.revokedAt);
                  return (
                    <tr key={apiKey.id} className="hover:bg-slate-900/50">
                      <td className="px-4 py-3 font-medium text-slate-200">{apiKey.name}</td>
                      <td className="px-4 py-3 font-mono text-slate-400">
                        {truncateId(apiKey.id)}
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge value={isRevoked ? 'REVOKED' : 'ACTIVE'} />
                      </td>
                      <td
                        className="px-4 py-3 text-slate-400"
                        title={formatDateTime(apiKey.lastUsedAt)}
                      >
                        {apiKey.lastUsedAt ? formatRelativeTime(apiKey.lastUsedAt) : 'Never used'}
                      </td>
                      <td
                        className="px-4 py-3 text-slate-400"
                        title={formatDateTime(apiKey.createdAt)}
                      >
                        {formatDateTime(apiKey.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {isRevoked ? (
                          <span className="text-[11px] text-slate-500">
                            Revoked {formatRelativeTime(apiKey.revokedAt)}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setRevokeTarget(apiKey)}
                            className="rounded border border-rose-500/35 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-300 transition hover:bg-rose-500/20"
                          >
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Create / One-time Secret Modal */}
      <Modal
        open={createOpen}
        onClose={handleCloseCreate}
        title={createdSecret ? 'API Key Created' : 'Create API Key'}
        description={
          createdSecret
            ? 'Store this secret securely now. For security, it cannot be displayed again once this dialog closes.'
            : 'Give this key a descriptive name (1–100 characters).'
        }
      >
        {createdSecret ? (
          <div className="space-y-4">
            <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
              <strong>One-time reveal:</strong> Raw API keys are hashed with SHA-256 on the server
              and cleared from browser memory when you close this dialog.
            </div>
            <div className="flex items-center gap-2 rounded-lg border border-slate-700 bg-[#090b10] p-3">
              <code className="min-w-0 flex-1 break-all font-mono text-xs text-emerald-300">
                {createdSecret}
              </code>
              <button
                type="button"
                onClick={handleCopySecret}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
              >
                <IconCopy className="h-3.5 w-3.5" />
                Copy
              </button>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleCloseCreate}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleCreateSubmit} className="space-y-4" noValidate>
            <div>
              <label
                htmlFor="api-key-name"
                className="mb-1.5 block text-xs font-medium text-slate-300"
              >
                Key Name
              </label>
              <input
                id="api-key-name"
                type="text"
                maxLength={100}
                value={keyName}
                onChange={(e) => setKeyName(e.target.value)}
                placeholder="Production billing service"
                className="w-full rounded-lg border border-slate-700 bg-[#090b10] px-3 py-2 text-sm text-slate-100"
              />
              {nameError ? <p className="mt-1 text-xs text-rose-400">{nameError}</p> : null}
            </div>
            <div className="flex justify-end gap-3">
              <button
                type="button"
                onClick={handleCloseCreate}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                {creating ? 'Generating...' : 'Generate Key'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onClose={() => setRevokeTarget(null)}
        onConfirm={handleConfirmRevoke}
        loading={revoking}
        title="Revoke API Key"
        message={
          revokeTarget
            ? `Revoke "${revokeTarget.name}" (${truncateId(revokeTarget.id)})? Clients using this key will immediately receive 401 Unauthorized.`
            : ''
        }
        confirmLabel="Revoke Key"
      />
    </div>
  );
}
