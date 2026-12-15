/**
 * FILE: apps/admin/src/components/settings/SpendDownSection.tsx
 * PURPOSE: Settings → AI keys → Cursor: "Spend down expiring credits"
 *          (ADR 0028). For each Cursor key: what spend-down is doing now, and
 *          a small form for the credit expiry date, the model (this key's
 *          Cursor list, or a typed spec when that list fails), fixes per day
 *          and how many days ahead to start. The spend-down worker does the
 *          dispatching, inside each app's auto-fix caps; fixes open draft PRs.
 *          Each key also shows what its last 7 days produced (runs → PRs →
 *          mergeable → merged, AI review cost) and the apps the stop-loss
 *          paused, with why. A paused app still gets one probe fix a day;
 *          Resume clears its stop-loss evidence (owner or admin). One line
 *          above the keys shows what review follow-ups (ADR 0032) made of
 *          fix-first PRs in the same period. When a key has credits but no
 *          app has a report left to send, it says so and links to where new
 *          work comes from (reports, a watched live site, QA stories).
 */

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch } from '../../lib/supabase';
import { usePageData } from '../../lib/usePageData';
import { describeByokError } from '../../lib/byokErrors';
import { Btn, Checkbox, InfoHint, Input, ResultChip } from '../ui';
import { CursorModelPicker } from './CursorModelPicker';
import {
  spendDownLine,
  spendDownOutOfWork,
  spendDownPauses,
  spendDownScoreLine,
  spendDownStops,
  type SpendDownKeyStatus,
  type SpendDownResponse,
} from './spendDown'
import { HelpNote } from '../ui/HelpNote'
;
import { followupScoreLine } from './reviewFollowups';

interface Draft {
  enabled: boolean;
  creditsExpireAt: string;
  model: string;
  dailyLimit: string;
  windowDays: string;
}

function draftFrom(k: SpendDownKeyStatus): Draft {
  return {
    enabled: k.enabled,
    creditsExpireAt: k.creditsExpireAt?.slice(0, 10) ?? '',
    model: k.model ?? '',
    dailyLimit: String(k.dailyLimit),
    windowDays: String(k.windowDays),
  };
}

const TONE: Record<'muted' | 'ok' | 'warn', string> = {
  muted: 'text-fg-muted',
  ok: 'text-fg-secondary',
  warn: 'text-warn',
};

interface Props {
  canManageShared: boolean;
  /**
   * The Cursor keys this panel belongs to, as one string. Spend-down is read
   * from its own endpoint, so without this a key removed (or added) in the key
   * list above would stay listed here until the page reloaded.
   */
  keysToken: string;
}

export function SpendDownSection({ canManageShared, keysToken }: Props) {
  const status = usePageData<SpendDownResponse>('/v1/admin/byok/spend-down', { deps: [keysToken] });
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ id: string; ok: boolean; message: string } | null>(null);
  const [resuming, setResuming] = useState<string | null>(null);

  const keys = status.data?.keys ?? [];
  // What the review follow-ups (ADR 0032) turned fix-first PRs into.
  const followups = followupScoreLine(status.data?.reviewFollowups);
  if (status.loading || keys.length === 0) return null;

  async function save(k: SpendDownKeyStatus) {
    if (!draft) return;
    setSaving(true);
    const res = await apiFetch(`/v1/admin/byok/keys/${k.id}/spend-down`, {
      method: 'PATCH',
      body: JSON.stringify({
        enabled: draft.enabled,
        creditsExpireAt: draft.creditsExpireAt || null,
        model: draft.model.trim() || null,
        dailyLimit: Number(draft.dailyLimit),
        windowDays: Number(draft.windowDays),
      }),
    });
    setSaving(false);
    if (res.ok) {
      setEditing(null);
      setNotice({ id: k.id, ok: true, message: draft.enabled ? 'Spend-down saved and on.' : 'Spend-down saved and off.' });
      status.reload();
    } else {
      setNotice({
        id: k.id,
        ok: false,
        message: describeByokError(res.error, 'Spend-down was not saved. Retry in a moment.').message,
      });
    }
  }

  async function resume(keyId: string, projectId: string) {
    setResuming(projectId);
    const res = await apiFetch(`/v1/admin/byok/spend-down/projects/${projectId}/resume`, { method: 'POST' });
    setResuming(null);
    if (res.ok) {
      setNotice({ id: keyId, ok: true, message: 'Resumed. The app starts again with fresh evidence.' });
      status.reload();
    } else {
      setNotice({
        id: keyId,
        ok: false,
        message: describeByokError(res.error, 'Spend-down was not resumed. Retry in a moment.').message,
      });
    }
  }

  return (
    <section aria-label="Spend down expiring credits" className="space-y-2 border-t border-edge-subtle pt-3">
      <h4 className="text-sm font-medium text-fg">Spend down expiring credits</h4>
      {/* One line + (i); the paragraph ran three lines with a link dangling at its end (round-3 review 2026-11-19). */}
      <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-fg-muted">
        <span>Before credits expire, send open bugs to Cursor, best first.</span>
        <InfoHint content="Mushi Mushi only uses the apps this key already pays for, never goes past their auto-fix limits, and every fix opens a draft pull request for you to review." />
        <Link className="text-brand underline-offset-2 hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center" to="/credits">
          Other ways to use credits →
        </Link>
      </p>
      {followups && <p className="text-xs tabular-nums text-fg-secondary">{followups}</p>}
      <ul className="divide-y divide-edge-subtle">
        {keys.map((k) => {
          const line = spendDownLine(k);
          const stops = spendDownStops(k);
          const score = spendDownScoreLine(k);
          const pauses = spendDownPauses(k);
          const readOnly =
            (k.scope === 'organization' && !canManageShared) || (k.scope === 'universal' && !k.ownedByMe);
          const open = editing === k.id && draft;
          return (
            <li key={k.id} className="space-y-1.5 py-2">
              <p className="flex flex-wrap items-center gap-x-2 text-sm">
                <span className="font-mono text-fg-secondary">{k.keyHint ?? '…****'}</span>
                {k.label && <span className="text-fg-muted">{k.label}</span>}
              </p>
              <p className={`text-xs ${TONE[line.tone]}`}>{line.text}</p>
              {score && <p className="text-xs tabular-nums text-fg-secondary">{score}</p>}
              {k.projectsNote && <p className="text-xs text-fg-muted">{k.projectsNote}</p>}
              {k.scoreboardNote && <p className="text-xs text-fg-muted">{k.scoreboardNote}</p>}
              {k.stopLossNote && <p className="text-xs text-fg-muted">{k.stopLossNote}</p>}
              {pauses.map((p) => (
                <p key={p.projectId} className="flex flex-wrap items-center gap-x-2 text-xs text-warn">
                  <span>{p.text}</span>
                  <span className="text-fg-muted">· probing 1/day{p.canResume ? ' ·' : ''}</span>
                  {p.canResume && (
                    <Btn kind="save"
                      size="sm"
                      variant="ghost"
                      type="button"
                      loading={resuming === p.projectId}
                      onClick={() => void resume(k.id, p.projectId)}
                    >
                      Resume
                    </Btn>
                  )}
                </p>
              ))}
              {stops.map((s) => (
                <p key={s} className="text-xs text-fg-muted">
                  {s}
                </p>
              ))}
              {spendDownOutOfWork(k) && (
                <div className="space-y-1 rounded-sm border border-edge-subtle bg-surface-raised/40 px-2.5 py-2 text-xs">
                  <HelpNote>
                    Nothing left to send: every open report was tried in the last 7 days or the agent said it needs a
                    person. These credits wait until new bugs come in.
                  </HelpNote>
                  <p className="flex flex-wrap gap-x-3 gap-y-1">
                    <Link className="text-brand underline-offset-2 hover:underline" to="/reports">
                      See open reports
                    </Link>
                    <Link className="text-brand underline-offset-2 hover:underline" to="/inventory?tab=discovery">
                      Watch a live site for broken pages
                    </Link>
                    <Link className="text-brand underline-offset-2 hover:underline" to="/qa-coverage">
                      Add QA stories
                    </Link>
                  </p>
                </div>
              )}
              {readOnly && !open && (
                <p className="text-xs text-fg-muted">
                  {k.scope === 'universal'
                    ? "Another owner's key for all of their apps. Only they can change it."
                    : 'Shared by your organization. An owner or admin can change it.'}
                </p>
              )}
              {!readOnly && !open && (
                <Btn kind="save" glyph="edit"
                  size="sm"
                  variant="ghost"
                  type="button"
                  onClick={() => {
                    setEditing(k.id);
                    setDraft(draftFrom(k));
                    setNotice(null);
                  }}
                >
                  {k.enabled ? 'Change spend-down' : 'Set up spend-down'}
                </Btn>
              )}
              {open && draft && (
                <form
                  className="space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void save(k);
                  }}
                >
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Input
                      label="Credits expire on"
                      type="date"
                      value={draft.creditsExpireAt}
                      onChange={(e) => setDraft({ ...draft, creditsExpireAt: e.target.value })}
                      tooltip="From the credits card on the Cursor dashboard."
                    />
                    <CursorModelPicker
                      value={draft.model}
                      onChange={(model) => setDraft({ ...draft, model })}
                      keyId={k.id}
                      label="Model (optional)"
                      emptyLabel="Each app's Cursor model"
                      tooltip="Empty uses each app's Cursor model."
                    />
                    <Input
                      label="Fixes per day"
                      type="number"
                      min={1}
                      max={200}
                      value={draft.dailyLimit}
                      onChange={(e) => setDraft({ ...draft, dailyLimit: e.target.value })}
                      tooltip="Across every app this key pays for."
                    />
                    <Input
                      label="Start this many days before expiry"
                      type="number"
                      min={1}
                      max={90}
                      value={draft.windowDays}
                      onChange={(e) => setDraft({ ...draft, windowDays: e.target.value })}
                    />
                  </div>
                  <Checkbox
                    label="Spend down this key's credits"
                    helpId="byok.spend_down"
                    checked={draft.enabled}
                    onChange={(v) => setDraft({ ...draft, enabled: v })}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <Btn kind="save" type="submit" size="sm" loading={saving}>
                      Save
                    </Btn>
                    <Btn kind="quiet" type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>
                      Cancel
                    </Btn>
                  </div>
                </form>
              )}
              {notice?.id === k.id && <ResultChip tone={notice.ok ? 'success' : 'error'}>{notice.message}</ResultChip>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
