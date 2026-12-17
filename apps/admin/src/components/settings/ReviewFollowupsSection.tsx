/**
 * FILE: apps/admin/src/components/settings/ReviewFollowupsSection.tsx
 * PURPOSE: Settings → AI keys → How AI runs: "Review changes" (ADR 0032). When
 *          the AI review of an agent's pull request says "fix first", Mushi
 *          sends the PR back to a new Cursor agent once, with the review's
 *          findings, and AI reviews the push. This row shows what the
 *          follow-ups produced in the last 7 days and lets an organization
 *          owner or admin turn them on or off and pick the Cursor key, the
 *          model (from that key's Cursor model list) and the daily limit.
 *          Re-reads when the Cursor key list above changes (`keysToken`), so
 *          a removed key cannot still be picked here.
 */

import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/supabase';
import { usePageData } from '../../lib/usePageData';
import { describeByokError } from '../../lib/byokErrors';
import { Btn, Checkbox, Input, ResultChip, SelectField } from '../ui';
import { StatusMark } from '../signal/StatusMark';
import { StatusWord } from '../ui/StatusWord';
import { CursorModelPicker } from './CursorModelPicker';
import { ChipLine } from './ChipLine';
import { Details } from '../ui/Details';
import { SettingsRow, SettingValue } from './SettingsRow';
import {
  cursorModelName,
  followupKeyLabel,
  followupRecentMark,
  followupRecentResult,
  followupScoreLine,
  type ReviewFollowupSettings,
  type ReviewFollowupsResponse,
} from './reviewFollowups';

/** Four words on the row, the rule in its (i) (text walls round 3). */
const TAG = 'Fix-first PRs go back once';
const PURPOSE =
  "A fix-first pull request goes back to a new Cursor agent once, with the review's findings. The AI review checks the push. Only pull requests a Mushi Mushi cloud agent opened, at most two per pull request, never on a hold, inside each app's auto-fix limits. Off until you turn it on; turning it on also picks up the last 3 days of fix-first pull requests.";

interface Draft {
  enabled: boolean;
  keyId: string;
  model: string;
  escalationModel: string;
  dailyLimit: string;
}

function draftFrom(s: ReviewFollowupSettings): Draft {
  return {
    enabled: s.enabled,
    keyId: s.keyId ?? '',
    model: s.model ?? '',
    escalationModel: s.escalationModel ?? '',
    dailyLimit: String(s.dailyLimit),
  };
}

interface Props {
  /**
   * The Cursor keys this panel belongs to, as one string. The key picker is
   * read from this section's own endpoint, so without this a key removed (or
   * added) in the key list above would stay selectable until a page reload.
   */
  keysToken: string;
  /** Off when the panel's heading already says who may change it. */
  sayWho?: boolean;
}

export function ReviewFollowupsSection({ keysToken, sayWho = true }: Props) {
  const status = usePageData<ReviewFollowupsResponse | null>('/v1/admin/byok/review-followups', {
    deps: [keysToken],
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null);
  // /pipeline links straight here (#review-followups) when follow-ups being off holds PRs.
  const loaded = !!status.data?.settings;
  useEffect(() => {
    if (!loaded || typeof window === 'undefined' || window.location.hash !== '#review-followups') return;
    document.getElementById('review-followups')?.scrollIntoView({ block: 'start' });
  }, [loaded]);

  const data = status.data;
  if (status.loading) return null;
  // The review status used to vanish with this section: since round 3 it is said only here, so a
  // read that failed says so as a mark instead of leaving AI keys silent about it (text walls round 5).
  if ((!data && status.error) || (data?.available && !data.settings)) {
    return (
      <SettingsRow
        id="review-followups"
        title="Review changes"
        tag={TAG}
        purpose={PURPOSE}
        action={
          <span className="flex flex-wrap items-center gap-2 text-2xs" data-testid="review-followups-unread">
            <span className="sr-only">Review changes</span>
            <StatusWord state="not_checked" />
            <span className="text-fg-secondary">could not be read</span>
          </span>
        }
      />
    );
  }
  if (!data || !data.available || !data.settings) return null;
  const settings = data.settings;
  const keys = data.keys ?? [];
  const score = followupScoreLine(data.scoreboard);
  const board = data.scoreboard ?? null;
  const recent = (data.recent ?? []).slice(0, 5);
  const chosen = keys.find((k) => k.id === settings.keyId);

  async function save() {
    if (!draft) return;
    setSaving(true);
    const res = await apiFetch('/v1/admin/byok/review-followups', {
      method: 'PATCH',
      body: JSON.stringify({
        enabled: draft.enabled,
        keyId: draft.keyId || null,
        model: draft.model.trim() || null,
        escalationModel: draft.escalationModel.trim() || null,
        dailyLimit: Number(draft.dailyLimit),
      }),
    });
    setSaving(false);
    if (res.ok) {
      setDraft(null);
      setNotice({ ok: true, message: draft.enabled ? 'Review changes saved and on.' : 'Review changes saved and off.' });
      status.reload();
    } else {
      setNotice({ ok: false, message: describeByokError(res.error, 'Review changes were not saved. Retry in a moment.').message });
    }
  }

  return (
    <SettingsRow
      id="review-followups"
      title="Review changes"
      tag={TAG}
      purpose={PURPOSE}
      note={
        <>
          {/* Why it is off stays on the row; what it is set to is in the fold below. */}
          {!settings.enabled ? (
            <>Off. {settings.offReason ? <span className="text-warn">{settings.offReason}</span> : null}</>
          ) : null}
          {!data.canManage && !draft && sayWho ? <span className="block">An organization owner or admin can change these settings.</span> : null}
        </>
      }
      action={
        !data.canManage ? (
          <SettingValue>{settings.enabled ? `On, up to ${settings.dailyLimit} a day` : 'Off'}</SettingValue>
        ) : !draft ? (
          <Btn kind="open"
            size="sm"
            variant="ghost"
            type="button"
            aria-label="Change review changes"
            onClick={() => {
              setDraft(draftFrom(settings));
              setNotice(null);
            }}
          >
            Change
          </Btn>
        ) : null
      }
      below={
        draft || notice || recent.length > 0 || score || settings.enabled ? (
          <>
            {/* No follow-up in the window is a state, not silence (text walls round 5). */}
            {!score && settings.enabled ? (
              <p className="flex items-center gap-1.5 text-2xs text-fg-secondary" data-testid="review-followups-none">
                <StatusMark status="idle" size={10} />
                <span>None sent in {board?.days ?? 7} days</span>
              </p>
            ) : null}
            {/* What the last days produced, one line until asked: eight chips and five rows stood here. */}
            {score || recent.length > 0 || settings.enabled ? (
              <Details
                summary={score && board ? `Last ${board.days} days: ${board.dispatched} sent, ${board.pushed} pushed, ${board.verdictsAfter.merge} ready to merge` : 'How it is set'}
              >
                {settings.enabled ? (
                  <div className="mb-1.5 max-w-md text-2xs text-fg-secondary" data-testid="review-followups-settings">
                    On: up to {settings.dailyLimit} a day, on {chosen ? followupKeyLabel(chosen) : "the key each app's fixes use"}
                    {settings.model ? `, model ${cursorModelName(settings.model)}` : ''}
                    {settings.escalationModel ? `, last round on ${cursorModelName(settings.escalationModel)}` : ''}.
                  </div>
                ) : null}
                {score && board ? (
                  <ChipLine
                    text={score}
                    chips={[
                      `${board.noChange} no change`,
                      board.inFlight > 0 ? `${board.inFlight} running` : null,
                      board.verdictsAfter.fix_first > 0 ? `${board.verdictsAfter.fix_first} still fix first` : null,
                      board.verdictsAfter.hold > 0 ? `${board.verdictsAfter.hold} on hold` : null,
                      board.conversionRate != null ? `${Math.round(board.conversionRate * 100)}% → merge` : null,
                      board.awaitingReview > 0 ? `${board.awaitingReview} awaiting review` : null,
                      board.findingsDropped ? `${board.findingsDropped} unsafe not sent` : null,
                    ]}
                  />
                ) : null}
                {recent.length > 0 && (
                  <ul className="mt-1.5 space-y-0.5" aria-label="Latest review changes">
                    {recent.map((r) => (
                      <li key={r.id} className="flex items-start gap-1.5 text-2xs text-fg-faint">
                        <StatusMark status={followupRecentMark(r)} size={12} className="mt-0.5 shrink-0" />
                        {/* One line each; a skipped row's server error is the title (text walls round 3). */}
                        <span className="line-clamp-1 min-w-0" title={`${r.appName ?? 'An app'}: ${followupRecentResult(r)}`}>
                          <span className="font-medium text-fg-secondary">{r.appName ?? 'An app'}</span>: {followupRecentResult(r)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Details>
            ) : null}
            {draft && (
              <form
                className="max-w-3xl space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void save();
                }}
              >
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <SelectField
                    label="Cursor key"
                    helpId="byok.review_followups"
                    value={draft.keyId}
                    // Keep the chosen models: one the new key's account lacks shows as
                    // "Other" with its id, so nothing changes without the user seeing it.
                    // Clearing them reset the model silently on a key switch (2026-10-31).
                    onChange={(e) => setDraft({ ...draft, keyId: e.target.value })}
                  >
                    <option value="">The key each app&apos;s fixes use</option>
                    {keys.map((k) => (
                      <option key={k.id} value={k.id}>
                        {followupKeyLabel(k)}
                      </option>
                    ))}
                  </SelectField>
                  <CursorModelPicker
                    value={draft.model}
                    onChange={(model) => setDraft({ ...draft, model })}
                    keyId={draft.keyId || undefined}
                    label="Model"
                    emptyLabel="Each app's Cursor model"
                    tooltip="Checked against this key's Cursor model list before every round of review changes."
                  />
                  <CursorModelPicker
                    value={draft.escalationModel}
                    onChange={(escalationModel) => setDraft({ ...draft, escalationModel })}
                    keyId={draft.keyId || undefined}
                    label="Last round model"
                    emptyLabel="Same as Model"
                    tooltip="A pull request gets at most two rounds of review changes. The second runs only after the first did not satisfy the reviewer, so a stronger model (for example Opus) can take it while the first stays on the cheaper one."
                  />
                  <Input
                    label="Review changes per day"
                    type="number"
                    min={1}
                    max={200}
                    value={draft.dailyLimit}
                    onChange={(e) => setDraft({ ...draft, dailyLimit: e.target.value })}
                    tooltip="Across every app in the organization. Each app's auto-fix limits apply too."
                  />
                </div>
                <Checkbox
                  label="Send fix-first pull requests back to an agent"
                  checked={draft.enabled}
                  onChange={(v) => setDraft({ ...draft, enabled: v })}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Btn kind="save" type="submit" size="sm" loading={saving}>
                    Save
                  </Btn>
                  <Btn kind="quiet" type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>
                    Cancel
                  </Btn>
                </div>
              </form>
            )}
            {notice && <ResultChip tone={notice.ok ? 'success' : 'error'}>{notice.message}</ResultChip>}
          </>
        ) : null
      }
    />
  );
}
