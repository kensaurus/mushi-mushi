/**
 * FILE: apps/admin/src/components/settings/SupabaseTokenReuse.tsx
 * PURPOSE: Settings → AI keys, Supabase row (ADR 0115): "Use the Supabase
 *          token saved for <other app>". Shown when this app has no working
 *          Supabase token and another app in the workspace has one. One
 *          choice, one button. Mushi proves the token reaches this app's
 *          project before saving it; the value never reaches the browser.
 */

import { useState } from 'react';
import { apiFetch } from '../../lib/supabase';
import { usePageData } from '../../lib/usePageData';
import { useActiveProjectId } from '../ProjectSwitcher';
import { Btn, ResultChip, SelectField } from '../ui';

interface ReuseCandidate {
  keyId: string;
  appName: string;
  label: string | null;
  keyHint: string | null;
  expiresAt: string | null;
}

export interface ReuseCandidates {
  refSet: boolean;
  hasWorkingToken: boolean;
  canReuse: boolean;
  candidates: ReuseCandidate[];
}

interface ReuseReply {
  keyHint: string | null;
  sourceApp: string;
  ref: string;
}

/** @internal Exported for tests. One option line: the app, then the key's own name and its last characters. */
export function candidateLine(c: ReuseCandidate): string {
  const parts = [c.label, c.keyHint ? `ending ${c.keyHint.replace(/^[….]+/, '')}` : null].filter(Boolean);
  return parts.length ? `${c.appName} (${parts.join(', ')})` : c.appName;
}

export function SupabaseTokenReuse({
  onSaved,
}: {
  /** The token is saved and in use: the panel shows the sentence and reloads its keys. */
  onSaved: (message: string) => void;
}) {
  const projectId = useActiveProjectId();
  // Owners and admins get the list; anyone else gets a refusal and sees nothing here.
  const list = usePageData<ReuseCandidates>(projectId ? `/v1/admin/projects/${projectId}/supabase-token/reuse` : null, { deps: [projectId] });
  const [picked, setPicked] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const data = list.data;
  if (!data || data.hasWorkingToken || !Array.isArray(data.candidates) || data.candidates.length === 0) return null;
  const chosen = data.candidates.find((c) => c.keyId === picked) ?? data.candidates[0]!;

  async function reuse() {
    setSaving(true);
    setError(null);
    const res = await apiFetch<ReuseReply>(`/v1/admin/projects/${projectId}/supabase-token/reuse`, {
      method: 'POST',
      body: JSON.stringify({ sourceKeyId: chosen.keyId }),
    });
    setSaving(false);
    if (res.ok && res.data) {
      onSaved(`Token from ${res.data.sourceApp} checked against project ${res.data.ref} and in use here.`);
      list.reload();
    } else {
      setError(res.error?.message ?? 'The token was not saved. Retry in a moment.');
    }
  }

  return (
    <div className="space-y-2 border-t border-edge-subtle pt-3" data-testid="supabase-token-reuse">
      <p className="text-sm text-fg">
        {data.candidates.length === 1
          ? `${data.candidates[0]!.appName} already has a Supabase token. If it can read this app's project too, use it here.`
          : 'Other apps in this workspace already have a Supabase token. If one can read this app’s project too, use it here.'}
      </p>
      {data.candidates.length > 1 && (
        <SelectField label="Token from" value={chosen.keyId} onChange={(e) => setPicked(e.target.value)}>
          {data.candidates.map((c) => (
            <option key={c.keyId} value={c.keyId}>
              {candidateLine(c)}
            </option>
          ))}
        </SelectField>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Btn size="sm" type="button" onClick={() => void reuse()} loading={saving} disabled={!data.refSet}>
          Use the token saved for {chosen.appName}
        </Btn>
        {error && <ResultChip tone="error">{error}</ResultChip>}
      </div>
      <p className="text-xs text-fg-muted">
        {data.refSet
          ? 'Mushi first checks that the token can read this app’s Supabase project, and saves it only if it can. You never see the token. The audit log records who used it.'
          : 'Set this app’s Supabase project ref in Settings › General first. Mushi checks the token against it.'}
      </p>
    </div>
  );
}
