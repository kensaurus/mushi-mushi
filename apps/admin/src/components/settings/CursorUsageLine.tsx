/**
 * FILE: apps/admin/src/components/settings/CursorUsageLine.tsx
 * PURPOSE: On a Cursor key, its usage meter and where new fixes stop using it
 *          (ADR 0109). The meter is off until you turn it on: Mushi reads it
 *          with Cursor's own usage call, which Cursor does not document, so it
 *          asks first and keeps your reason in the audit log. With it on, new
 *          fixes go to the key whose account should pay (your order, then the
 *          account that resets first, then the most room) and skip a key at
 *          its cap. The caps are yours to set (default 98%).
 */

import { useState } from 'react'
import type { PoolKey } from './byokPool'
import { ThresholdBar } from '../signal/BarCell'
import { StatusMark } from '../signal/StatusMark'

export interface UsageLine {
  tone: 'ok' | 'warn' | 'muted'
  text: string
  /** True while Mushi reads this key's usage. */
  meterOn: boolean
}

export interface UsagePatch {
  on?: boolean
  capFirst?: number | null
  capOther?: number | null
  reason?: string
}

const DEFAULT_CAP = 98

function resetWords(resetAt: string | null, now: number): string {
  const at = resetAt ? Date.parse(resetAt) : NaN
  if (!Number.isFinite(at)) return 'reset date not read'
  const ms = at - now
  if (ms <= 0) return 'resetting now'
  if (ms < 36 * 3_600_000) return `resets in ${Math.max(1, Math.round(ms / 3_600_000))} h`
  return `resets in ${Math.round(ms / 86_400_000)} days (${new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })})`
}

const READ_ERROR: Record<string, string> = {
  refused: 'Cursor refused the key',
  rate_limited: 'Cursor asked to wait',
  unavailable: 'Cursor did not answer',
  unreadable: 'Cursor sent nothing Mushi Mushi could read',
  no_secret: 'the key is missing from the vault',
}

/** Pure: the usage line for a Cursor key, or null before the server reports any. @internal Exported for tests. */
export function cursorUsageLine(
  key: Pick<PoolKey, 'usage' | 'usageReadAt' | 'usageReadError' | 'usageMeter' | 'usageCapFirst' | 'usageCapOther'>,
  now: number,
): UsageLine | null {
  if (key.usageMeter === undefined) return null
  if (!key.usageMeter) {
    return {
      tone: 'muted',
      text: 'Usage meter: off. Turn it on to route new fixes by the credit this account has left. Off, this key counts as unknown: keys with a reading go first.',
      meterOn: false,
    }
  }
  const capFirst = key.usageCapFirst ?? DEFAULT_CAP
  const capOther = key.usageCapOther ?? DEFAULT_CAP
  const u = key.usage
  // Say what each number is: "98% / 98%" read as a ratio, not as two caps.
  const stops =
    capFirst === capOther
      ? `New fixes stop using it at ${capFirst}% used`
      : `New fixes stop using it at ${capFirst}% used of Cursor's models and ${capOther}% of other models`
  if (!u || now - Date.parse(u.at) > 40 * 60_000) {
    const why = key.usageReadError ? `: ${READ_ERROR[key.usageReadError] ?? key.usageReadError}` : ' yet (within 10 minutes)'
    return { tone: 'muted', text: `Usage meter: on, not read${why}. Until it is, this key counts as unknown. ${stops}.`, meterOn: true }
  }
  const pct = (n: number) => `${Math.round(n)}%`
  const used = u.first !== null && u.other !== null ? `Cursor's models ${pct(u.first)} used · Other models ${pct(u.other)} used` : `${pct(u.total ?? u.first ?? 0)} of the plan used`
  const margin = u.onDemand?.enabled ? 1 : 0
  const full = (u.first ?? u.total ?? 0) >= capFirst - margin && (u.other ?? u.total ?? 0) >= capOther - margin
  const onDemand = u.onDemand?.enabled ? ' On-demand billing is on, so it stops a point early.' : ''
  return {
    tone: full ? 'warn' : 'ok',
    text: `${used} · ${resetWords(u.resetAt, now)}. ${stops}.${onDemand}${full ? ' At its cap: new fixes use another key until it resets.' : ''}`,
    meterOn: true,
  }
}

const capValue = (v: string): number | null => (v.trim() === '' ? null : Number(v))

/**
 * The meter drawn: one bar per model group with the stop as a tick, the reset as a chip
 * (text walls round 3, owner 2026-12-15: two 24-word sentences per Cursor key). The sentence
 * from cursorUsageLine stays the hover title and screen-reader text.
 */
function UsageMarks({ keyRow, line, now }: { keyRow: PoolKey; line: UsageLine; now: number }) {
  const chip = 'rounded-sm border border-edge-subtle px-1 text-2xs whitespace-nowrap'
  const u = keyRow.usage
  if (!line.meterOn) {
    return (
      <span aria-hidden="true" className="inline-flex items-center gap-1">
        <StatusMark status="idle" size={10} />
        <span className="font-semibold">Usage meter off</span>
        <span className={chip}>counts as unknown</span>
      </span>
    )
  }
  if (!u || now - Date.parse(u.at) > 40 * 60_000) {
    return (
      <span aria-hidden="true" className="inline-flex flex-wrap items-center gap-1">
        <StatusMark status="waiting" size={10} />
        <span className="font-semibold">Meter on, not read</span>
        <span className={chip}>{keyRow.usageReadError ? (READ_ERROR[keyRow.usageReadError] ?? keyRow.usageReadError) : 'within 10 minutes'}</span>
      </span>
    )
  }
  const capFirst = keyRow.usageCapFirst ?? DEFAULT_CAP
  const capOther = keyRow.usageCapOther ?? DEFAULT_CAP
  const level = (used: number, cap: number) => (used >= cap ? 'crit' : used >= cap - 10 ? 'warn' : 'ok') as 'ok' | 'warn' | 'crit'
  const bars: Array<{ name: string; used: number; cap: number }> =
    u.first !== null && u.other !== null
      ? [
          { name: "Cursor's", used: u.first, cap: capFirst },
          { name: 'Other', used: u.other, cap: capOther },
        ]
      : [{ name: 'Plan', used: u.total ?? u.first ?? 0, cap: capFirst }]
  return (
    <span aria-hidden="true" className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      {bars.map((b) => (
        <span key={b.name} className="inline-flex items-center gap-1">
          <span className="text-2xs text-fg-muted">{b.name}</span>
          <ThresholdBar fill={b.used / 100} warn={null} crit={b.cap / 100} level={level(b.used, b.cap)} label={`${Math.round(b.used)}%`} />
        </span>
      ))}
      <span className={chip}>{resetWords(u.resetAt, now)}</span>
      <span className={chip}>stops at {capFirst === capOther ? `${capFirst}%` : `${capFirst}% / ${capOther}%`}</span>
      {u.onDemand?.enabled ? <span className={chip}>on-demand on</span> : null}
    </span>
  )
}

export function CursorUsageLine({
  keyRow,
  now,
  canEdit,
  saving,
  onSave,
}: {
  keyRow: PoolKey
  now: number
  canEdit: boolean
  saving: boolean
  onSave: (patch: UsagePatch) => void
}) {
  const [form, setForm] = useState<'none' | 'turn_on' | 'caps'>('none')
  const [reason, setReason] = useState('')
  const [capFirst, setCapFirst] = useState(String(keyRow.usageCapFirst ?? ''))
  const [capOther, setCapOther] = useState(String(keyRow.usageCapOther ?? ''))
  const line = cursorUsageLine(keyRow, now)
  if (!line) return null
  const tone = line.tone === 'warn' ? 'text-warn' : line.tone === 'ok' ? 'text-fg-secondary' : 'text-fg-muted'
  const link = 'font-medium underline disabled:opacity-50 max-sm:inline-flex max-sm:min-h-10 max-sm:items-center'
  const input = 'w-20 rounded border border-edge bg-surface px-1.5 py-0.5 text-xs text-fg'
  return (
    <div className={`space-y-1 text-xs ${tone}`} data-testid="byok-cursor-usage">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="sr-only">{line.text}</span>
        <span title={line.text} className="inline-flex">
          <UsageMarks keyRow={keyRow} line={line} now={now} />
        </span>
        {canEdit && form === 'none' && (
          <>
            {line.meterOn ? (
              <button type="button" className={link} disabled={saving} onClick={() => onSave({ on: false })} data-testid="byok-cursor-usage-off">
                Turn the meter off
              </button>
            ) : (
              <button type="button" className={link} disabled={saving} onClick={() => setForm('turn_on')} data-testid="byok-cursor-usage-on">
                Turn on…
              </button>
            )}
            <button type="button" className={link} disabled={saving} onClick={() => setForm('caps')} data-testid="byok-cursor-usage-caps">
              Where it stops
            </button>
          </>
        )}
      </p>
      {form === 'turn_on' && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            onSave({ on: true, reason: reason.trim() })
            setForm('none')
          }}
        >
          {/* Consent copy before the action: on screen (text walls round 3, regression fix). */}
          <span>
            Reads usage every 10 min with Cursor&apos;s undocumented usage call. Why turn it on? (kept in the audit log)
          </span>
          <input className={`${input} w-56`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. route fixes to the account with credit left" aria-label="Why turn the usage meter on" data-testid="byok-cursor-usage-reason" />
          <button type="submit" className={link} disabled={saving || reason.trim().length < 5} data-testid="byok-cursor-usage-on-save">
            Turn on
          </button>
          <button type="button" className={link} onClick={() => setForm('none')}>
            Cancel
          </button>
        </form>
      )}
      {form === 'caps' && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            onSave({ capFirst: capValue(capFirst), capOther: capValue(capOther) })
            setForm('none')
          }}
        >
          <span className="text-fg-faint">New fixes stop using this key at this used percent (50–100; empty = 98):</span>
          <label className="inline-flex items-center gap-1">
            Cursor&apos;s models
            <input className={input} type="number" min={50} max={100} value={capFirst} onChange={(e) => setCapFirst(e.target.value)} data-testid="byok-cursor-usage-cap-first" />
          </label>
          <label className="inline-flex items-center gap-1">
            Other models
            <input className={input} type="number" min={50} max={100} value={capOther} onChange={(e) => setCapOther(e.target.value)} data-testid="byok-cursor-usage-cap-other" />
          </label>
          <button type="submit" className={link} disabled={saving} data-testid="byok-cursor-usage-caps-save">
            Save
          </button>
          <button type="button" className={link} onClick={() => setForm('none')}>
            Cancel
          </button>
        </form>
      )}
    </div>
  )
}
