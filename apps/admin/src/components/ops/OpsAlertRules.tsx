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
import { SettingsList, SettingsRow, SettingValue } from '../settings/SettingsRow'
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
      <section data-testid="ops-alert-rules">
        <SettingsList title="Alert rules">
          <p className="py-3 text-sm text-fg-secondary">Available after the next server update.</p>
        </SettingsList>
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

  type Choice = { value: string; label: string }
  /** One choice at the row's right edge; who may not change the rules reads it as words (ADR 0147). */
  const pick = (label: string, value: string, onChange: (v: string) => void, options: readonly Choice[], opts: { off?: boolean; width?: string; testId?: string } = {}) =>
    canEdit ? (
      <SelectField aria-label={label} className={opts.width ?? 'w-64'} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled || opts.off} data-testid={opts.testId}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </SelectField>
    ) : (
      <SettingValue>{options.find((o) => o.value === value)?.label ?? value}</SettingValue>
    )
  const hours: Choice[] = HOURS.map((h) => ({ value: String(h), label: hh(h) }))
  const hoursOrOff: Choice[] = [{ value: '', label: 'Off' }, ...hours]
  const reopen: Choice[] = [
    ...REOPEN_OPTIONS.map((o) => ({ value: String(o.value), label: o.label })),
    ...(REOPEN_OPTIONS.some((o) => o.value === draft.reopenWindowMin)
      ? []
      : [{ value: String(draft.reopenWindowMin), label: `Reopen its message within ${draft.reopenWindowMin} min` }]),
  ]
  return (
    <section data-testid="ops-alert-rules">
      <SettingsList
        title="Alert rules"
        description="One problem is one Slack message: repeats and updates edit it, a fix turns it ✅. Low-priority alerts wait for a digest."
        action={
          <>
            <span className="sr-only" data-testid="ops-alert-rules-summary">Now: {rulesSummary(rules)}</span>
            <Link to="/portfolio?tab=digest" className={`text-sm font-medium ${LINK_ACCENT}`} data-testid="ops-email-digest-link" title="The daily digest across your apps can go to your inbox too (Portfolio → Digest)">
              Email digest →
            </Link>
          </>
        }
      >
        <SettingsRow
          title="Releases"
          action={pick('Releases', draft.releaseMode, (v) => set('releaseMode', v as Rules['releaseMode']), [
            { value: 'daily', label: 'One message per app per day' },
            { value: 'each', label: 'One message per release' },
          ])}
        />
        <SettingsRow
          title="Warnings and info alerts"
          action={pick('Warnings and info alerts', draft.warnDelivery, (v) => set('warnDelivery', v as Rules['warnDelivery']), [
            { value: 'digest', label: 'Wait for the daily digest' },
            { value: 'post', label: 'Post at once' },
          ])}
        />
        <SettingsRow
          title="Daily digest at"
          action={
            <>
              {pick('Digest at', String(draft.digestHour), (v) => set('digestHour', Number(v)), hours, { off: draft.warnDelivery !== 'digest', width: 'w-28' })}
              {canEdit ? (
                <Input aria-label="Time zone" containerClassName="w-40" value={draft.timezone} onChange={(e) => set('timezone', e.target.value)} placeholder="Asia/Tokyo" disabled={disabled} />
              ) : (
                <SettingValue>{draft.timezone}</SettingValue>
              )}
            </>
          }
        />
        <SettingsRow
          title="Quiet hours"
          purpose="Only urgent alerts post in between."
          action={
            <>
              {pick('Quiet from', draft.quietStartHour == null ? '' : String(draft.quietStartHour), (v) => set('quietStartHour', v === '' ? null : Number(v)), hoursOrOff, { width: 'w-28' })}
              <span className="text-sm text-fg-secondary">until</span>
              {pick('Quiet until', draft.quietEndHour == null ? '' : String(draft.quietEndHour), (v) => set('quietEndHour', v === '' ? null : Number(v)), hoursOrOff, { off: draft.quietStartHour == null, width: 'w-28' })}
            </>
          }
        />
        <SettingsRow
          title="Escalate urgent alerts"
          purpose="When nobody has answered one."
          action={
            <>
              {pick('Escalate urgent alerts', draft.escalateAfterMin == null ? '' : String(draft.escalateAfterMin), (v) => set('escalateAfterMin', v === '' ? null : Number(v)), ESCALATE_OPTIONS, { width: 'w-36' })}
              <span className="text-sm text-fg-secondary">to</span>
              {pick('Escalate to', escalateTarget, (v) => set('escalateTo', v === 'member' ? '' : v), [
                { value: 'here', label: '@here' },
                { value: 'channel', label: '@channel' },
                { value: 'member', label: 'A person…' },
              ], { off: draft.escalateAfterMin == null, width: 'w-32' })}
            </>
          }
          below={
            canEdit && escalateTarget === 'member' && draft.escalateAfterMin != null ? (
              <div className="ml-auto max-w-md">
                <Input
                  label="Their Slack member id"
                  value={draft.escalateTo ?? ''}
                  onChange={(e) => set('escalateTo', e.target.value.trim().toUpperCase())}
                  placeholder="U0123ABCD (Slack profile → ⋯ → Copy member ID)"
                  disabled={disabled}
                />
              </div>
            ) : undefined
          }
        />
        <SettingsRow
          title="When a resolved alert happens again"
          action={pick('When a resolved alert happens again', String(draft.reopenWindowMin), (v) => set('reopenWindowMin', Number(v)), reopen, { testId: 'ops-reopen-window' })}
        />
        {canEdit ? (
          <div className="space-y-2 py-3">
            <div className="flex flex-wrap items-center justify-end gap-2">
              {testing && <span className="text-sm text-fg-secondary">Watch #alerts: one message, edited in place, then resolved…</span>}
              <Btn kind="run" size="sm" variant="ghost" onClick={() => void runTest()} loading={testing} disabled={testing} title="Posts one test alert, repeats it, then resolves it, a few seconds apart">
                Run a test incident
              </Btn>
              <Btn kind="save" size="sm" onClick={() => void save()} loading={saving} disabled={disabled || !dirty}>
                Save rules
              </Btn>
            </div>
            {testError && (
              <Callout tone="danger" label="Test incident">
                {testError}
              </Callout>
            )}
            {steps && (
              <ol className="space-y-0.5 text-sm" data-testid="ops-test-incident-steps">
                {steps.map((s) => (
                  <li key={s.step} className={s.ok ? 'text-ok-foreground' : 'text-danger-foreground'}>
                    {s.ok ? '✓' : '✕'} {STEP_LABEL[s.step]}: {s.how}
                    {s.error ? ` (${s.error})` : ''}
                  </li>
                ))}
                {steps.length > 0 && steps.every((s) => s.ok) && steps.length === 3 && <li className="text-fg-secondary">One message in Slack told the whole story.</li>}
              </ol>
            )}
          </div>
        ) : null}
      </SettingsList>
    </section>
  )
}
