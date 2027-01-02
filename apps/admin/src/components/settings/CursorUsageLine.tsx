/**
 * FILE: apps/admin/src/components/settings/CursorUsageLine.tsx
 * PURPOSE: On a Cursor key, its usage meter and where new fixes stop using it
 *          (ADR 0109). The meter is off until you turn it on: Mushi reads it
 *          with Cursor's own usage call, which Cursor does not document, so it
 *          asks first and keeps your reason in the audit log. With it on, new
 *          fixes go to the key whose account should pay (your order, then the
 *          account that resets first, then the most room) and skip a key at
 *          its cap. The caps are yours to set (default 98%).
 *
 *          CursorMeter    the "Used" cell of a Cursor key: a bar with the stop as its tick
 *          MeterReasonForm  why the meter is turned on, asked before it is
 *          CursorCapsRow  "Stop using a Cursor key at", one line per key
 */

import { useState } from 'react'
import type { PoolKey } from './byokPool'
import { consoleDate } from '../../lib/format'
import { Btn, Input, TargetMeter } from '../ui'
import { BrandName, BrandRow, CURSOR_POOL_BRANDS } from '../ui/titleIcons'
import { SettingsRow } from './SettingsRow'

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

/** "resets 21 Dec", short enough to sit beside the number. */
function resetDay(resetAt: string | null, now: number): string {
  const at = resetAt ? Date.parse(resetAt) : NaN
  if (!Number.isFinite(at)) return 'reset date not read'
  return at <= now ? 'resetting now' : `resets ${consoleDate(at, { timeZone: 'UTC', now: new Date(now) })}`
}

/** What a bar's colour says: past its stop, close to it, or room left. */
function meterFill(used: number, cap: number): string {
  if (used >= cap) return 'bg-st-failed'
  return used >= cap - 10 ? 'bg-st-slow' : 'bg-part-teal-2'
}

/**
 * The meter drawn in the keys table (ADR 0147): a bar per pool with the stop as its tick, and one
 * line of numbers. Both pools at the same percent are one bar. The sentence from cursorUsageLine
 * stays the hover title and the screen-reader text.
 */
export function CursorMeter({ keyRow, now }: { keyRow: PoolKey; now: number }) {
  const line = cursorUsageLine(keyRow, now)
  if (!line) return <span data-nothing="" className="text-fg-faint">—</span>
  const u = keyRow.usage
  const unread = !line.meterOn
    ? 'Usage meter off'
    : !u || now - Date.parse(u.at) > 40 * 60_000
      ? `Not read: ${keyRow.usageReadError ? (READ_ERROR[keyRow.usageReadError] ?? keyRow.usageReadError) : 'first reading within 10 minutes'}`
      : null
  if (unread || !u) {
    return (
      <div className="text-2xs text-fg-faint" title={line.text}>
        <span className="sr-only">{line.text}</span>
        <span aria-hidden="true">{unread}</span>
      </div>
    )
  }
  const capFirst = keyRow.usageCapFirst ?? DEFAULT_CAP
  const capOther = keyRow.usageCapOther ?? DEFAULT_CAP
  const pct = (n: number) => `${Math.round(n)}%`
  const two = u.first !== null && u.other !== null && Math.round(u.first) !== Math.round(u.other)
  const one = u.first ?? u.total ?? 0
  const bars = two
    ? [{ used: u.first!, cap: capFirst, brands: CURSOR_POOL_BRANDS.first }, { used: u.other!, cap: capOther, brands: CURSOR_POOL_BRANDS.other }]
    : [{ used: one, cap: capFirst, brands: null }]
  return (
    <div title={line.text}>
      <span className="sr-only">{line.text}</span>
      <div aria-hidden="true" className="space-y-1">
        {bars.map((b, i) => (
          <div key={i} className="flex h-3 items-center gap-2">
            {b.brands ? <span className="flex w-11 shrink-0"><BrandRow brands={b.brands} /></span> : null}
            <div className="min-w-0 flex-1">
              <TargetMeter value={b.used / 100} target={b.cap / 100} barClass={meterFill(b.used, b.cap)} label={line.text} />
            </div>
          </div>
        ))}
        <p className="text-2xs text-fg-secondary tabular-nums">
          {two ? `${pct(u.first!)} Cursor, ${pct(u.other!)} others, ` : `${pct(one)} used, `}
          {resetDay(u.resetAt, now)}
          {u.onDemand?.enabled ? ', on-demand on' : ''}
        </p>
      </div>
    </div>
  )
}

/** Turning the meter on reads a call Cursor does not document, so it asks first and keeps the reason. */
export function MeterReasonForm({ saving, onSave, onCancel }: { saving: boolean; onSave: (patch: UsagePatch) => void; onCancel: () => void }) {
  const [reason, setReason] = useState('')
  return (
    <form
      className="max-w-md space-y-2"
      onSubmit={(e) => {
        e.preventDefault()
        onSave({ on: true, reason: reason.trim() })
      }}
    >
      <Input
        label="Why turn the usage meter on?"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="e.g. route fixes to the account with credit left"
        autoFocus
        data-testid="byok-cursor-usage-reason"
      />
      {/* Consent copy before the action: on screen (text walls round 3, regression fix). */}
      <p className="text-xs text-fg-faint">Reads usage every 10 minutes with a call Cursor does not document. The audit log keeps your reason.</p>
      <div className="flex gap-2">
        <Btn kind="save" size="sm" type="submit" loading={saving} disabled={reason.trim().length < 5} data-testid="byok-cursor-usage-on-save">
          Turn on
        </Btn>
        <Btn kind="quiet" size="sm" variant="ghost" type="button" onClick={onCancel}>
          Cancel
        </Btn>
      </div>
    </form>
  )
}

interface CapsProps {
  keyRow: PoolKey
  name: string
  saving: boolean
  onSave: (patch: UsagePatch) => void
}

function CapsFields({ keyRow, name, saving, onSave }: CapsProps) {
  const [capFirst, setCapFirst] = useState(String(keyRow.usageCapFirst ?? ''))
  const [capOther, setCapOther] = useState(String(keyRow.usageCapOther ?? ''))
  const changed = capFirst !== String(keyRow.usageCapFirst ?? '') || capOther !== String(keyRow.usageCapOther ?? '')
  const input = 'h-8 w-16 rounded-sm border border-edge bg-surface px-2 text-right text-sm text-fg tabular-nums max-sm:h-10 focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none'
  const field = (label: string, value: string, set: (v: string) => void, testId: string) => (
    <label className="inline-flex items-center gap-1.5 text-fg-secondary max-sm:gap-1">
      {label}
      <input
        className={input}
        type="number"
        min={50}
        max={100}
        placeholder={String(DEFAULT_CAP)}
        aria-label={`${label}: stop ${name} at this percent used`}
        value={value}
        onChange={(e) => set(e.target.value)}
        data-testid={testId}
      />
      %
    </label>
  )
  return (
    <form
      className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm"
      onSubmit={(e) => {
        e.preventDefault()
        onSave({ capFirst: capValue(capFirst), capOther: capValue(capOther) })
      }}
    >
      {field('Cursor models', capFirst, setCapFirst, 'byok-cursor-usage-cap-first')}
      {field('others', capOther, setCapOther, 'byok-cursor-usage-cap-other')}
      {changed ? (
        <Btn kind="save" size="sm" type="submit" loading={saving} data-testid="byok-cursor-usage-caps-save">
          Save
        </Btn>
      ) : null}
    </form>
  )
}

/**
 * "Stop using a Cursor key at": each key keeps its own two percents (empty = 98), so each key has its
 * own line. A key someone else manages shows its percents as words.
 */
export function CursorCapsRow({
  keys,
  nameOf,
  canEdit,
  savingId,
  sayWho = true,
  onSave,
}: {
  keys: readonly PoolKey[]
  nameOf: (k: PoolKey) => string
  canEdit: (k: PoolKey) => boolean
  savingId: string | null
  /** Off when the panel's heading already says who may change it. */
  sayWho?: boolean
  onSave: (k: PoolKey, patch: UsagePatch) => void
}) {
  // The server sends the meter's fields only where it can keep a cap.
  const capped = keys.filter((k) => k.usageMeter !== undefined)
  if (capped.length === 0) return null
  return (
    <SettingsRow
      id="cursor-caps"
      title="Stop using a Cursor key at"
      purpose="So one account never runs out in the middle of a fix."
      note={!sayWho || capped.every(canEdit) ? undefined : 'An owner or admin can change a shared key.'}
      action={
        <ul className="space-y-2" data-testid="byok-cursor-caps">
          {capped.map((k) => (
            <li key={k.id} data-key-id={k.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm sm:justify-end">
              {capped.length > 1 ? <span className="text-fg-secondary"><BrandName brand="cursor" size={14}>{nameOf(k)}</BrandName></span> : null}
              {canEdit(k) ? (
                <CapsFields
                  // Remounts after a save, so the fields start again from what is stored.
                  key={`${k.usageCapFirst ?? ''}:${k.usageCapOther ?? ''}`}
                  keyRow={k}
                  name={nameOf(k)}
                  saving={savingId === k.id}
                  onSave={(patch) => onSave(k, patch)}
                />
              ) : (
                <span className="font-medium text-fg tabular-nums">
                  Cursor models {k.usageCapFirst ?? DEFAULT_CAP}%, others {k.usageCapOther ?? DEFAULT_CAP}%
                </span>
              )}
            </li>
          ))}
        </ul>
      }
    />
  )
}
