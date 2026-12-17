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

/** One token as the person sees it: every app it is saved under, and the key row to copy from (the first). */
interface TokenChoice {
  keyId: string;
  apps: string[];
  label: string | null;
  keyHint: string | null;
}

/** A copy made with this button is named "<label> (from <app>)": the token's own name is the part before. */
const fromSuffix = / \(from [^()]+\)$/;

/**
 * @internal Exported for tests. One choice per token, not per app (P7,
 * 2026-12-05): one token saved under five apps was listed five times, the
 * same name and ending on each line. Rows with the same hint are one choice;
 * the copy is taken from the first, and Mushi still proves that key reaches
 * this app's project before it saves anything. A row with no hint stays its
 * own choice.
 */
export function groupByToken(candidates: readonly ReuseCandidate[]): TokenChoice[] {
  const out: TokenChoice[] = [];
  const byHint = new Map<string, TokenChoice>();
  for (const c of candidates) {
    const label = c.label ? c.label.replace(fromSuffix, '') : null;
    const same = c.keyHint ? byHint.get(c.keyHint) : undefined;
    if (same) {
      if (!same.apps.includes(c.appName)) same.apps.push(c.appName);
      if (!same.label && label) same.label = label;
      continue;
    }
    const choice: TokenChoice = { keyId: c.keyId, apps: [c.appName], label, keyHint: c.keyHint };
    out.push(choice);
    if (c.keyHint) byHint.set(c.keyHint, choice);
  }
  return out;
}

/** "glot.it", "glot.it and lets-talk", "glot.it, lets-talk and yen-yen". */
function appList(apps: readonly string[]): string {
  return apps.length <= 1 ? (apps[0] ?? '') : `${apps.slice(0, -1).join(', ')} and ${apps[apps.length - 1]}`;
}

/** One option line: the apps that share the token, then its name and last characters. */
function choiceLine(t: TokenChoice): string {
  return candidateLine({ keyId: t.keyId, appName: appList(t.apps), label: t.label, keyHint: t.keyHint, expiresAt: null });
}

/** The button: the token by its first app, and how many others have it too. */
function choiceButton(t: TokenChoice): string {
  const others = t.apps.length - 1;
  return `Use the token saved for ${t.apps[0]}${others > 0 ? ` and ${others} other app${others === 1 ? '' : 's'}` : ''}`;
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
  const choices = groupByToken(data.candidates);
  const chosen = choices.find((c) => c.keyId === picked) ?? choices[0]!;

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
        {choices.length === 1
          ? choices[0]!.apps.length === 1
            ? `${choices[0]!.apps[0]} already has a Supabase token. If it can read this app's project too, use it here.`
            : `${appList(choices[0]!.apps)} share one Supabase token. If it can read this app's project too, use it here.`
          : `Other apps in this workspace have ${choices.length} Supabase tokens between them. If one can read this app’s project too, use it here.`}
      </p>
      {choices.length > 1 && (
        <SelectField label="Token" value={chosen.keyId} onChange={(e) => setPicked(e.target.value)}>
          {choices.map((c) => (
            <option key={c.keyId} value={c.keyId}>
              {choiceLine(c)}
            </option>
          ))}
        </SelectField>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Btn kind="save" size="sm" type="button" onClick={() => void reuse()} loading={saving} disabled={!data.refSet}>
          {choiceButton(chosen)}
        </Btn>
        {error && <ResultChip tone="error">{error}</ResultChip>}
      </div>
      <p className="text-2xs text-fg-faint">
        {data.refSet
          ? 'Mushi Mushi first checks that the token can read this app’s Supabase project, and saves it only if it can. You never see the token. The audit log records who used it.'
          : 'Set this app’s Supabase project ref in Settings › General first. Mushi Mushi checks the token against it.'}
      </p>
    </div>
  );
}
