/**
 * FILE: apps/admin/src/components/settings/CursorUsageLine.tsx
 * PURPOSE: On a Cursor key, what its account has used and when that resets
 *          (ADR 0109). Mushi starts each new cloud fix on the key whose account
 *          should pay: the order you set, then the account that resets first,
 *          then the most room. A key at its cap is skipped until it resets.
 *          One plain line and one switch: stop reading this key's usage (then
 *          it counts as unknown and keys with a reading go first).
 */

import type { PoolKey } from './byokPool'

export interface UsageLine {
  tone: 'ok' | 'warn' | 'muted'
  text: string
  /** The switch: true while Mushi reads this key's usage. */
  meterOn: boolean
}

const CAP = 98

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
export function cursorUsageLine(key: Pick<PoolKey, 'usage' | 'usageReadAt' | 'usageReadError' | 'usageMeter'>, now: number): UsageLine | null {
  if (key.usageMeter === undefined) return null
  if (!key.usageMeter) return { tone: 'muted', text: 'Usage not read (turned off here). New fixes try keys with a reading first.', meterOn: false }
  const u = key.usage
  const stale = !u || now - Date.parse(u.at) > 40 * 60_000
  if (!u || stale) {
    const why = key.usageReadError ? `: ${READ_ERROR[key.usageReadError] ?? key.usageReadError}` : ' yet'
    return { tone: 'muted', text: `Usage not read${why}. Until it is, this key counts as unknown and keys with a reading go first.`, meterOn: true }
  }
  const pct = (n: number) => `${Math.round(n)}%`
  const used = u.first !== null && u.other !== null ? `Cursor's models ${pct(u.first)} used · Other models ${pct(u.other)} used` : `${pct((u.total ?? u.first ?? 0))} of the plan used`
  const full = (u.first ?? u.total ?? 0) >= CAP && (u.other ?? u.total ?? 0) >= CAP
  const onDemand = u.onDemand?.enabled ? ' · on-demand billing is on, so new fixes stop a point early' : ''
  return {
    tone: full ? 'warn' : 'ok',
    text: `${used} · ${resetWords(u.resetAt, now)}${onDemand}.${full ? ' At its cap: new fixes use another key until it resets.' : ''}`,
    meterOn: true,
  }
}

export function CursorUsageLine({ keyRow, now, canEdit, saving, onToggle }: { keyRow: PoolKey; now: number; canEdit: boolean; saving: boolean; onToggle: (on: boolean) => void }) {
  const line = cursorUsageLine(keyRow, now)
  if (!line) return null
  const tone = line.tone === 'warn' ? 'text-warn' : line.tone === 'ok' ? 'text-fg-secondary' : 'text-fg-muted'
  return (
    <p className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-xs ${tone}`} data-testid="byok-cursor-usage">
      <span>{line.text}</span>
      {canEdit && (
        <button
          type="button"
          className="font-medium underline disabled:opacity-50 max-sm:inline-flex max-sm:min-h-10 max-sm:items-center"
          disabled={saving}
          onClick={() => onToggle(!line.meterOn)}
          data-testid="byok-cursor-usage-toggle"
        >
          {line.meterOn ? 'Stop reading its usage' : 'Read its usage'}
        </button>
      )}
      <span className="text-fg-faint">Read with Cursor&apos;s own usage call, which Cursor does not document; a failed read counts as unknown, never as room.</span>
    </p>
  )
}
