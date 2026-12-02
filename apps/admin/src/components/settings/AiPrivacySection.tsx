/**
 * FILE: apps/admin/src/components/settings/AiPrivacySection.tsx
 * PURPOSE: Settings → AI keys → AI privacy (ADR 0096). Which model providers
 *          this app's own OpenRouter keys may reach:
 *            off             — OpenRouter picks any provider.
 *            no_training     — only providers that don't train on your data.
 *            zero_retention  — only providers that keep nothing. Mushi Mushi's
 *                              own AI keys are never used, because they
 *                              can't promise that.
 *          Mushi Mushi's own OpenRouter calls always ask for providers that
 *          don't train, whatever this says. A model with no provider that
 *          meets the setting fails with a clear error; Mushi Mushi never falls
 *          back to a less private route. Each change is audited.
 */

import { useState } from 'react';
import { apiFetch } from '../../lib/supabase';
import { usePageData } from '../../lib/usePageData';
import { describeByokError } from '../../lib/byokErrors';
import { ResultChip, SegmentedControl, type SegmentedControlOption } from '../ui';
import { IconShield } from '../icons';
import { SettingsList, SettingsRow } from './SettingsRow';

export type OpenRouterPrivacy = 'off' | 'no_training' | 'zero_retention';

/** @internal Exported for unit tests. */
export const PRIVACY_OPTIONS: readonly SegmentedControlOption<OpenRouterPrivacy>[] = [
  { id: 'off', label: 'Any provider' },
  { id: 'no_training', label: "Don't train" },
  { id: 'zero_retention', label: 'Keep nothing' },
];

/** One plain line under the control for each level. @internal Exported for unit tests. */
export function privacyLine(level: OpenRouterPrivacy): string {
  switch (level) {
    case 'no_training':
      return 'Your OpenRouter keys only reach providers that don’t train on your data.';
    case 'zero_retention':
      return 'Your OpenRouter keys only reach providers that keep nothing.';
    default:
      return 'OpenRouter may send your requests to any provider for the model.';
  }
}

/**
 * What "Keep nothing" changes, shown under the control (a row's purpose keeps
 * only its first sentence, so this cannot live there).
 * @internal Exported for unit tests.
 */
export const ZERO_RETENTION_NOTE =
  'Claude runs on Amazon Bedrock or Google Vertex and GPT on Microsoft Azure. Some models may be unavailable, and Mushi Mushi’s own AI keys are not used for this app.';

const HINT =
  'Applies to the OpenRouter keys you add here. Mushi Mushi’s own OpenRouter calls always ask for providers that don’t train. If no provider for a model meets the setting, the call fails with a clear error and nothing is sent elsewhere. "Keep nothing" uses OpenRouter’s zero data retention routing; providers may still keep data flagged for abuse review unless you also turn on "ZDR only" in your OpenRouter account.';

export function AiPrivacySection() {
  const { data, loading, error, reload } = usePageData<{ openRouterPrivacy: OpenRouterPrivacy }>(
    '/v1/admin/byok/ai-privacy',
  );
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [draft, setDraft] = useState<OpenRouterPrivacy | null>(null);
  const level = draft ?? data?.openRouterPrivacy ?? 'off';

  async function choose(next: OpenRouterPrivacy) {
    if (next === level) return;
    const previous = level;
    setDraft(next);
    setSaving(true);
    setFeedback(null);
    const res = await apiFetch('/v1/admin/byok/ai-privacy', {
      method: 'PUT',
      body: JSON.stringify({ openRouterPrivacy: next }),
    });
    setSaving(false);
    if (!res.ok) {
      setDraft(previous);
      setFeedback({ ok: false, message: describeByokError(res.error, 'Not saved. Retry in a moment.').message });
      return;
    }
    setFeedback({ ok: true, message: 'Saved.' });
    reload();
  }

  if (loading || error) return null;

  return (
    <SettingsList id="ai-privacy" title="AI privacy" description={HINT}>
      <SettingsRow
        icon={<IconShield size={16} />}
        title="OpenRouter providers"
        purpose={privacyLine(level)}
      >
        <SegmentedControl
          ariaLabel="Which OpenRouter providers your keys may reach"
          size="sm"
          wrap
          value={level}
          options={PRIVACY_OPTIONS}
          disabled={saving}
          onChange={(next) => void choose(next)}
        />
        {level === 'zero_retention' ? <p className="text-2xs text-fg-muted">{ZERO_RETENTION_NOTE}</p> : null}
        {feedback ? <ResultChip tone={feedback.ok ? 'success' : 'error'}>{feedback.message}</ResultChip> : null}
      </SettingsRow>
    </SettingsList>
  );
}
