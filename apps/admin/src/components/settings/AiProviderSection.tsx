/**
 * FILE: apps/admin/src/components/settings/AiProviderSection.tsx
 * PURPOSE: Settings → AI keys → "Run AI on": Claude or OpenAI, for every app in
 *          the organization (ADR 0039 amendment, 2026-10-31). The owner's
 *          Claude credits ran low and the OpenAI key was already stored, but
 *          pausing the Claude key alone still left the platform Claude key in
 *          use. On OpenAI, triage, judging and the pull request review all run
 *          on the organization's OpenAI keys and no Claude key is used.
 *          Choosing OpenAI with no OpenAI key opens the add-key form for
 *          OpenAI (`onNeedOpenAiKey`) instead of refusing: the user wants
 *          OpenAI, so the next step is the key. Re-reads when the OpenAI key
 *          list changes (`keysToken`), so the switch can be made right after.
 */

import { useEffect, useState, type ReactNode } from 'react';
import { apiFetch } from '../../lib/supabase';
import { usePageData } from '../../lib/usePageData';
import { describeByokError } from '../../lib/byokErrors';
import { Btn, InfoHint, ResultChip, SegmentedControl, Skeleton } from '../ui';
import { StatusPill } from '../signal/StatusMark';
import { BrandIcon } from '../ui/BrandIcon';
import { BrandName } from '../ui/titleIcons';
import { SettingsRow, SettingValue } from './SettingsRow';

export type AiProvider = 'anthropic' | 'openai';

interface AiProviderResponse {
  organizationId: string;
  aiProvider: AiProvider;
  canManage: boolean;
  hasOpenAiKey: boolean;
}

const OPTIONS: Array<{ id: AiProvider; label: string; icon: ReactNode }> = [
  { id: 'anthropic', label: 'Claude', icon: <BrandIcon brand="claude" size={14} decorative /> },
  { id: 'openai', label: 'OpenAI', icon: <BrandIcon brand="openai" size={14} decorative /> },
];

/**
 * The line under the switch: one short sentence, with the model names behind
 * the (i). At 390 px the full sentence ran to six lines of model ids
 * (round-2 review 2026-11-18).
 */
function aiProviderLine(provider: AiProvider): { line: string; models: string | null } {
  return provider === 'openai'
    ? {
        line: 'Every step uses OpenAI keys. No Claude key is used.',
        models: 'Fixes and pull request reviews: GPT-6.1 Sol. Sorting bugs and Review: GPT-6.1 Terra. Chat and summaries: GPT-6 Luna.',
      }
    : { line: 'Your Claude keys first; OpenAI only when Claude has no working key.', models: null };
}

interface Props {
  keysToken: string;
  /** Opens the add-key form for OpenAI; called when OpenAI is chosen with no OpenAI key. */
  onNeedOpenAiKey: () => void;
  /** The saved choice, so the key cards below can say what each key is used for under it. */
  onProvider?: (provider: AiProvider) => void;
  /** Off when the panel's heading already says who may change it. */
  sayWho?: boolean;
}

export function AiProviderSection({ keysToken, onNeedOpenAiKey, onProvider, sayWho = true }: Props) {
  const status = usePageData<AiProviderResponse | null>('/v1/admin/byok/ai-provider', { deps: [keysToken] });
  const savedProvider = status.data?.aiProvider;
  useEffect(() => {
    if (savedProvider) onProvider?.(savedProvider);
  }, [savedProvider, onProvider]);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'info'; message: string } | null>(null);

  const data = status.data;
  // Never vanish: at 1440 the switch was missing while 390 showed it, because
  // a slow or failed read rendered nothing (round-2 review 2026-11-18).
  if (status.loading && !data) {
    return (
      <div aria-busy="true" data-testid="ai-provider-loading">
        <SettingsRow id="ai-provider" title="Run AI on" purpose="Reading the setting…" action={<Skeleton className="h-8 w-40" />} />
      </div>
    );
  }
  if (!data) {
    return (
      <div data-testid="ai-provider-error">
        <SettingsRow
          id="ai-provider"
          title="Run AI on"
          action={
            <>
              <StatusPill status="failed" label="Could not load" />
              <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={() => status.reload()}>
                Retry
              </Btn>
            </>
          }
        />
      </div>
    );
  }
  const copy = aiProviderLine(data.aiProvider);

  async function choose(next: AiProvider) {
    if (!data || next === data.aiProvider) return;
    if (next === 'openai' && !data.hasOpenAiKey) {
      setNotice({ tone: 'info', message: 'Add an OpenAI key, then choose OpenAI again.' });
      onNeedOpenAiKey();
      return;
    }
    setSaving(true);
    setNotice(null);
    const res = await apiFetch('/v1/admin/byok/ai-provider', {
      method: 'PATCH',
      body: JSON.stringify({ aiProvider: next }),
    });
    setSaving(false);
    if (res.ok) {
      setNotice({ tone: 'success', message: next === 'openai' ? 'Your apps now run AI on OpenAI.' : 'Your apps now run AI on Claude.' });
      status.reload();
    } else {
      setNotice({ tone: 'error', message: describeByokError(res.error, 'The AI provider was not changed. Retry in a moment.').message });
    }
  }

  return (
    <SettingsRow
      id="ai-provider"
      title="Run AI on"
      purpose={
        <span className="inline-flex items-center gap-1">
          <span>{copy.line}</span>
          {copy.models ? <InfoHint content={copy.models} /> : null}
        </span>
      }
      note={data.canManage || !sayWho ? undefined : 'An organization owner or admin can change this.'}
      action={
        // Who may not change it reads the choice; a dimmed switch looked broken (ADR 0147).
        data.canManage ? (
          <SegmentedControl
            ariaLabel="Run AI on"
            value={data.aiProvider}
            options={OPTIONS}
            onChange={(next) => void choose(next)}
            disabled={saving}
          />
        ) : (
          <SettingValue>
            <BrandName brand={data.aiProvider === 'anthropic' ? 'claude' : data.aiProvider}>{OPTIONS.find((o) => o.id === data.aiProvider)?.label}</BrandName>
          </SettingValue>
        )
      }
      below={notice ? <ResultChip tone={notice.tone}>{notice.message}</ResultChip> : undefined}
    />
  );
}
