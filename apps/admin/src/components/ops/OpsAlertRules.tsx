/**
 * FILE: apps/admin/src/components/ops/OpsAlertRules.tsx
 * PURPOSE: Ops → Slack bot → "Alert rules" (ADR 0120). What reaches Slack and
 *          when, set by the team as an end user would:
 *            - releases: one message per app per day, edited as releases land,
 *              or one per release;
 *            - warnings and info alerts: the daily digest, or at once;
 *            - the digest hour and the time zone it (and quiet hours) use;
 *            - quiet hours: non-urgent alerts wait until they end;
 *            - escalation: an urgent alert nobody acknowledged gets one
 *              reply that mentions someone, after N minutes;
 *            - comes back after it resolved: within the window it reopens its
 *              own message instead of posting a new one (ADR 0120 pt 2; G1,
 *              2026-12-06: the API took it, the console had no field).
 *          "Run a test incident" shows the rules working in the team's own
 *          Slack: one message, edited in place, then resolved.
 *
 * Data: PUT /v1/admin/ops/slack-settings?org=  { rules }
 *       POST /v1/admin/ops/slack-settings/test-incident?org=
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Btn, Callout, Input, SelectField } from '../ui'
import { apiFetchMutate } from '../../lib/supabase'
import { LINK_ACCENT } from '../../lib/chipTone'
import { useToast } from '../../lib/toast'
import { HelpNote } from '../ui/HelpNote'
import type { OpsAlertRules as Rules, OpsTestIncidentStep } from '../../lib/opsTypes'

const HOURS = Array.from({ length: 24 }, (_, h) => h)
const ESCALATE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '', label: 'Never' },
  { value: '15', label: 'After 15 min' },
  { value: '30', label: 'After 30 min' },
  { value: '60', label: 'After 1 hour' },
  { value: '120', label: 'After 2 hours' },
]

/** A resolved alert that happens again within this many minutes reopens its own message. */
const REOPEN_OPTIONS: ReadonlyArray<{ value: number; label: string; words: string }> = [
  { value: 0, label: 'Post a new message', words: '' },
  { value: 60, label: 'Reopen its message within 1 hour', words: '1 hour' },
  { value: 360, label: 'Reopen its message within 6 hours', words: '6 hours' },
  { value: 1440, label: 'Reopen its message within 1 day', words: '1 day' },
]

/** "6 hours", or minutes for a window set outside the console. */
function reopenWords(min: number): string {
  return REOPEN_OPTIONS.find((o) => o.value === min)?.words || `${min} min`
}

/** "09:00". */
function hh(h: number): string {
  return `${String(h).padStart(2, '0')}:00`
}

/** @internal Exported for tests. What the rules do, in one sentence a person can check. */
export function rulesSummary(r: Rules): string {
  const parts = [
    r.releaseMode === 'daily' ? 'one release message per app per day' : 'one message per release',
    r.warnDelivery === 'digest' ? `warnings in a digest at ${hh(r.digestHour)}` : 'warnings posted at once',
  ]
  if (r.quietStartHour != null && r.quietEndHour != null && r.quietStartHour !== r.quietEndHour) parts.push(`quiet ${hh(r.quietStartHour)}–${hh(r.quietEndHour)}`)
  // G3 (2026-12-06): the line said when, not to whom.
  const to = r.escalateTo === 'channel' ? '@channel' : r.escalateTo && r.escalateTo !== 'here' ? 'a person' : '@here'
  parts.push(r.escalateAfterMin ? `unacknowledged urgent alerts escalate to ${to} after ${r.escalateAfterMin} min` : 'no escalation')
  parts.push(r.reopenWindowMin > 0 ? `an alert back within ${reopenWords(r.reopenWindowMin)} of resolving reopens its message` : 'an alert that comes back is a new message')
  return `${parts.join(' · ')} (${r.timezone})`
}

/**
 * The same rules as short chips (text walls round 3, owner
 * 2026-12-15): the 32-word "Now: …" sentence moved to the chips' tooltip and screen-reader text.
 */
function rulesChips(r: Rules): string[] {
  const chips = [
    r.releaseMode === 'daily' ? 'Releases: daily' : 'Releases: each',
    r.warnDelivery === 'digest' ? `Warnings: digest ${hh(r.digestHour)}` : 'Warnings: at once',
  ]
  if (r.quietStartHour != null && r.quietEndHour != null && r.quietStartHour !== r.quietEndHour) chips.push(`Quiet ${hh(r.quietStartHour)}–${hh(r.quietEndHour)}`)
  const to = r.escalateTo === 'channel' ? '@channel' : r.escalateTo && r.escalateTo !== 'here' ? 'a person' : '@here'
  chips.push(r.escalateAfterMin ? `Escalate → ${to}, ${r.escalateAfterMin} min` : 'No escalation')
  chips.push(r.reopenWindowMin > 0 ? `Reopen within ${reopenWords(r.reopenWindowMin)}` : 'Repeat = new message')
  chips.push(r.timezone)
  return chips
}

const STEP_LABEL: Record<OpsTestIncidentStep['step'], string> = { opened: 'Opened', repeated: 'Happened again', resolved: 'Resolved' }

export function OpsAlertRules({ rules, orgId, canEdit, onSaved }: { rules: Rules; orgId: string; canEdit: boolean; onSaved: () => void }) {
  const toast = useToast()
  const [draft, setDraft] = useState<Rules>(rules)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [steps, setSteps] = useState<OpsTestIncidentStep[] | null>(null)
  const [testError, setTestError] = useState<string | null>(null)

  if (!rules.available) {
    return (
      <section className="space-y-1 border-t border-edge-subtle pt-3" data-testid="ops-alert-rules">
        <h3 className="text-xs font-semibold text-fg">Alert rules</h3>
        <p className="text-xs text-fg-muted">Available once database update 20261205600000_ops_alert_rules is applied.</p>
      </section>
    )
  }

  const dirty = JSON.stringify(draft) !== JSON.stringify(rules)
  const disabled = !canEdit || saving
  const set = <K extends keyof Rules>(k: K, v: Rules[K]) => setDraft((d) => ({ ...d, [k]: v }))
  const escalateTarget = draft.escalateTo === 'channel' || draft.escalateTo === 'here' ? draft.escalateTo : draft.escalateTo ? 'member' : 'here'

  async function save() {
    setSaving(true)
    const { available: _available, ...rest } = draft
    // An empty member id means "not chosen yet": the server mentions @here then.
    const body = { ...rest, escalateTo: rest.escalateTo ? rest.escalateTo : null, timezone: rest.timezone.trim() || 'UTC' }
    const res = await apiFetchMutate(`/v1/admin/ops/slack-settings?org=${encodeURIComponent(orgId)}`, { method: 'PUT', scope: 'enumeration', body: JSON.stringify({ rules: body }), headers: { 'Content-Type': 'application/json' } })
    setSaving(false)
    if (!res.ok) {
      toast.error('Alert rules not saved', res.error?.message)
      return
    }
    toast.success('Alert rules saved')
    onSaved()
  }

  async function runTest() {
    setTesting(true)
    setSteps(null)
    setTestError(null)
    const res = await apiFetchMutate<{ run: string; steps: OpsTestIncidentStep[] }>(`/v1/admin/ops/slack-settings/test-incident?org=${encodeURIComponent(orgId)}`, { method: 'POST', scope: 'enumeration' })
    setTesting(false)
    if (!res.ok) {
      setTestError(res.error?.message ?? 'The test incident did not run.')
      return
    }
    setSteps(res.data?.steps ?? [])
  }

  return (
    <section className="space-y-3 border-t border-edge-subtle pt-3" data-testid="ops-alert-rules">
      <div>
        <h3 className="text-xs font-semibold text-fg">Alert rules</h3>
        <HelpNote>
          One problem is one Slack message: repeats and updates edit it, a fix turns it ✅. Low-priority alerts wait for a digest.
        </HelpNote>
        <p className="mt-1 flex flex-wrap items-center gap-1 text-2xs text-fg-secondary" data-testid="ops-alert-rules-summary" title={`Now: ${rulesSummary(rules)}`}>
          <span className="sr-only">Now: {rulesSummary(rules)}</span>
          {rulesChips(rules).map((c) => (
            <span key={c} aria-hidden className="rounded-sm border border-edge-subtle px-1 tabular-nums">{c}</span>
          ))}
          <Link to="/portfolio?tab=digest" className={`ml-1 font-medium ${LINK_ACCENT}`} data-testid="ops-email-digest-link" title="The daily digest across your apps can go to your inbox too (Portfolio → Digest)">
            Email digest →
          </Link>
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <SelectField label="Releases" value={draft.releaseMode} onChange={(e) => set('releaseMode', e.target.value as Rules['releaseMode'])} disabled={disabled}>
          <option value="daily">One message per app per day</option>
          <option value="each">One message per release</option>
        </SelectField>
        <SelectField label="Warnings and info alerts" value={draft.warnDelivery} onChange={(e) => set('warnDelivery', e.target.value as Rules['warnDelivery'])} disabled={disabled}>
          <option value="digest">Wait for the daily digest</option>
          <option value="post">Post at once</option>
        </SelectField>
        <SelectField label="Digest at" value={String(draft.digestHour)} onChange={(e) => set('digestHour', Number(e.target.value))} disabled={disabled || draft.warnDelivery !== 'digest'}>
          {HOURS.map((h) => (
            <option key={h} value={h}>
              {hh(h)}
            </option>
          ))}
        </SelectField>
        <Input label="Time zone" value={draft.timezone} onChange={(e) => set('timezone', e.target.value)} placeholder="Asia/Tokyo" disabled={disabled} />
        <div className="flex gap-2">
          <SelectField label="Quiet from" value={draft.quietStartHour == null ? '' : String(draft.quietStartHour)} onChange={(e) => set('quietStartHour', e.target.value === '' ? null : Number(e.target.value))} disabled={disabled}>
            <option value="">Off</option>
            {HOURS.map((h) => (
              <option key={h} value={h}>
                {hh(h)}
              </option>
            ))}
          </SelectField>
          <SelectField label="until" value={draft.quietEndHour == null ? '' : String(draft.quietEndHour)} onChange={(e) => set('quietEndHour', e.target.value === '' ? null : Number(e.target.value))} disabled={disabled || draft.quietStartHour == null}>
            <option value="">Off</option>
            {HOURS.map((h) => (
              <option key={h} value={h}>
                {hh(h)}
              </option>
            ))}
          </SelectField>
        </div>
        <div className="flex gap-2">
          <SelectField label="Escalate urgent alerts" value={draft.escalateAfterMin == null ? '' : String(draft.escalateAfterMin)} onChange={(e) => set('escalateAfterMin', e.target.value === '' ? null : Number(e.target.value))} disabled={disabled}>
            {ESCALATE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </SelectField>
          <SelectField
            label="to"
            value={escalateTarget}
            onChange={(e) => set('escalateTo', e.target.value === 'member' ? '' : e.target.value)}
            disabled={disabled || draft.escalateAfterMin == null}
          >
            <option value="here">@here</option>
            <option value="channel">@channel</option>
            <option value="member">A person…</option>
          </SelectField>
        </div>
        <SelectField
          label="When a resolved alert happens again"
          value={String(draft.reopenWindowMin)}
          onChange={(e) => set('reopenWindowMin', Number(e.target.value))}
          disabled={disabled}
          data-testid="ops-reopen-window"
        >
          {REOPEN_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
          {!REOPEN_OPTIONS.some((o) => o.value === draft.reopenWindowMin) && (
            <option value={draft.reopenWindowMin}>Reopen its message within {draft.reopenWindowMin} min</option>
          )}
        </SelectField>
        {escalateTarget === 'member' && draft.escalateAfterMin != null && (
          <Input
            label="Their Slack member id"
            value={draft.escalateTo ?? ''}
            onChange={(e) => set('escalateTo', e.target.value.trim().toUpperCase())}
            placeholder="U0123ABCD (Slack profile → ⋯ → Copy member ID)"
            disabled={disabled}
          />
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Btn kind="save" size="sm" onClick={() => void save()} loading={saving} disabled={disabled || !dirty}>
          Save rules
        </Btn>
        <Btn kind="run" size="sm" variant="ghost" onClick={() => void runTest()} loading={testing} disabled={!canEdit || testing} title="Posts one test alert, repeats it, then resolves it, a few seconds apart">
          Run a test incident
        </Btn>
        {testing && <span className="text-2xs text-fg-secondary">Watch #alerts: one message, edited in place, then resolved…</span>}
      </div>
      {testError && (
        <Callout tone="danger" label="Test incident">
          {testError}
        </Callout>
      )}
      {steps && (
        <ol className="space-y-0.5 text-2xs" data-testid="ops-test-incident-steps">
          {steps.map((s) => (
            <li key={s.step} className={s.ok ? 'text-ok-foreground' : 'text-danger-foreground'}>
              {s.ok ? '✓' : '✕'} {STEP_LABEL[s.step]}: {s.how}
              {s.error ? ` (${s.error})` : ''}
            </li>
          ))}
          {steps.length > 0 && steps.every((s) => s.ok) && steps.length === 3 && <li className="text-fg-secondary">One message in Slack told the whole story.</li>}
        </ol>
      )}
    </section>
  )
}
