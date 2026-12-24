/**
 * FILE: apps/admin/src/components/credits/CursorLevers.tsx
 * PURPOSE: /credits, Cursor half: each Cursor key's expiry and spend-down
 *          (ADR 0028) as one switch, naming the model it runs on, and review
 *          follow-ups (ADR 0032) with the model each round uses. The forms
 *          with every field stay in Settings → AI keys; this is the on/off view.
 */

import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { useEntitlements } from '../../lib/useEntitlements'
import { Link } from 'react-router-dom'
import { useState } from 'react'
import { ResultChip, Toggle } from '../ui'
import { StatusPill } from '../signal/StatusMark'
import { spendDownSwitchLocked, spendDownUnused } from '../../lib/creditsView'
import { apiFetch, type ApiResult } from '../../lib/supabase'
import { describeByokError } from '../../lib/byokErrors'
import { expiryLabel, shortKeyHint, creditsEnd } from '../../lib/creditPlan'
import { cursorModelLabel } from '../../lib/cursorModelLabel'
import { spendDownLine, spendDownOutOfWork, type SpendDownKeyStatus, type SpendDownResponse } from '../settings/spendDown'
import { HelpNote } from '../ui/HelpNote'
import type { ReviewFollowupsResponse } from '../settings/reviewFollowups'

interface Props {
  spendDown: SpendDownResponse | null
  followups: ReviewFollowupsResponse | null
  now: Date
  onChanged: () => void
}

/** Who may flip a key's spend-down: its owner (universal), an org admin (shared), an owner or admin of the app (app key), as byok-spend-down.ts checks. */
export function canChangeSpendDown(k: Pick<SpendDownKeyStatus, 'scope' | 'ownedByMe'>, canManageOrg: boolean, appRole: string | null): boolean {
  if (k.scope === 'universal') return k.ownedByMe === true
  if (k.scope === 'organization') return canManageOrg
  return mayManageActiveOrg(appRole)
}

export function CursorLevers({ spendDown, followups, now, onChanged }: Props) {
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null)
  const keys = spendDown?.keys ?? []
  const canManageOrg = followups?.canManage === true
  const { projectRole } = useEntitlements()
  const fu = followups?.available ? followups.settings : undefined

  async function save(id: string, request: () => Promise<ApiResult<unknown>>, done: string) {
    setBusy(id)
    const res = await request()
    setBusy(null)
    setNotice(
      res.ok
        ? { ok: true, message: done }
        : { ok: false, message: describeByokError(res.error, 'Not saved. Retry in a moment.').message },
    )
    if (res.ok) onChanged()
  }

  if (keys.length === 0 && !fu) {
    return (
      <p className="text-sm text-fg-muted">
        No Cursor key yet. <Link className="text-brand underline underline-offset-2" to="/settings?tab=byok">Add one in Settings → AI keys</Link>{' '}
        and Mushi Mushi can send open bugs to Cursor before its credits expire.
      </p>
    )
  }

  return (
    <div className="space-y-3">
      {keys.length > 0 && (
        <p className="text-xs text-fg-muted">The Cursor keys the open app can use. Another app&apos;s keys show when you switch to it.</p>
      )}
      <ul className="divide-y divide-edge-subtle">
        {keys.map((k) => {
          const line = spendDownLine(k)
          const modelName = cursorModelLabel(k.model) ?? "each app's Cursor model"
          const expiry = expiryLabel(creditsEnd(k), now)
          const editable = canChangeSpendDown(k, canManageOrg, projectRole)
          const unused = spendDownUnused(k)
          // Expired credits can't be spent: no switch at all, not a dead one (2026-11-19).
          const gone = spendDownSwitchLocked(k) && (k.state === 'expired' || expiry === 'expired')
          // Off is a pill on the row; the sentence "Spend-down is off" was said 4 times a page.
          const off = !gone && k.state === 'off'
          return (
            <li key={k.id} className="space-y-1 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm">
                  <span className="text-fg-secondary">{k.keyHint ? shortKeyHint(k.keyHint) : '…'}</span>
                  {k.label && <span className="ml-2 text-fg-muted">{k.label}</span>}
                  {/* The credits ended, not the key: Integrations can still say this key works (2026-12-01). */}
                  {expiry && <span className="ml-2 text-xs text-fg-muted">· {expiry === 'expired' ? 'credits ended' : expiry}</span>}
                  {/* On but no app sends bugs through it: a state, drawn as a pill (round-2 review). */}
                  {unused && <StatusPill status="waiting" label="Unused" className="ml-2 align-middle" />}
                  {off && <StatusPill status="idle" label="Off" className="ml-2 align-middle" />}
                </p>
                {!gone && (
                <Toggle
                  label="Fix open bugs before the credits expire"
                  checked={k.enabled}
                  // Expired credits cannot be spent: no live switch for them (round-2 review).
                  disabled={!editable || busy === k.id || spendDownSwitchLocked(k)}
                  onChange={(v) =>
                    void save(
                      k.id,
                      () => apiFetch(`/v1/admin/byok/keys/${k.id}/spend-down`, { method: 'PATCH', body: JSON.stringify({ enabled: v }) }),
                      v ? 'Spend-down on.' : 'Spend-down off.',
                    )
                  }
                />
                )}
              </div>
              <p className="text-xs text-fg-secondary">
                {unused ? 'No app sends bugs through it: each app has its own Cursor key, auto-fix is off, or no repo is linked. ' : off || gone ? '' : `${line.text} `}Runs on {modelName}.{' '}
                <Link className="text-brand underline underline-offset-2" to="/settings?tab=byok">Change</Link>
              </p>
              {!k.enabled && !k.creditsExpireAt && (
                <p className="text-xs text-fg-muted">
                  Set the expiry date first in{' '}
                  <Link className="text-brand underline underline-offset-2" to="/settings?tab=byok">Settings → AI keys</Link>.
                </p>
              )}
              {!editable && <p className="text-xs text-fg-muted">An owner or admin of this key can change it.</p>}
              {spendDownOutOfWork(k) && (
                <p className="text-xs text-fg-muted">
                  Nothing left to send right now. Watch more of your sites below to find more bugs.
                </p>
              )}
            </li>
          )
        })}
      </ul>

      {fu && (
        <div className="space-y-1 border-t border-edge-subtle pt-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-fg">Review changes</p>
            <Toggle
              label="Send fix-first pull requests back to an agent"
              checked={fu.enabled}
              disabled={!canManageOrg || busy === 'followups'}
              onChange={(v) =>
                void save(
                  'followups',
                  () => apiFetch('/v1/admin/byok/review-followups', { method: 'PATCH', body: JSON.stringify({ enabled: v }) }),
                  v ? 'Review changes on.' : 'Review changes off.',
                )
              }
            />
          </div>
          <HelpNote
            className="text-xs text-fg-muted"
            lead={
              <>
                Models, key and daily limit:{' '}
                <Link className="text-brand underline underline-offset-2" to="/settings?tab=byok">Settings → AI keys</Link>.
              </>
            }
          >
            When the AI review says &ldquo;fix first&rdquo;, a new agent fixes exactly its findings on the same pull request (two rounds at most).
            {' '}Rounds run on {cursorModelLabel(fu.model) ?? "each app's model"}
            {fu.escalationModel ? `; the last round on ${cursorModelLabel(fu.escalationModel)}` : ''}.
          </HelpNote>
        </div>
      )}
      {notice && <ResultChip tone={notice.ok ? 'success' : 'error'}>{notice.message}</ResultChip>}
    </div>
  )
}
