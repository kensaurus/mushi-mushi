/**
 * FILE: apps/admin/src/components/billing/AllowanceRuler.tsx
 * PURPOSE: "Will I run out?" as a picture: the diagnoses of this period on a ruler that ends at the plan's
 *          limit, with a line for today. A bar that is past the line uses the allowance up faster than
 *          the time goes by. Without a limit there is no ruler, only the count and the reason.
 */

import { resetsIn, type MeterTone } from './billingMeters'

const BAR: Record<MeterTone, string> = { ok: 'bg-part-teal-2', warn: 'bg-warn', danger: 'bg-danger', neutral: 'bg-part-teal-2' }

/** The mails about the allowance go out at these shares of it (usage-alerts). */
const STEPS = [0.5, 0.8] as const

interface AllowanceRulerProps {
  /** Null when it was not counted. */
  used: number | null
  limit: number | null
  unit: 'diagnoses' | 'reports'
  tone: MeterTone
  /** The month, or the paid period, the count belongs to. */
  start: string | null
  end: string | null
  /** Every app runs on its own AI key, so the limit stops none of them. */
  ownKey?: boolean
  now?: number
}

/** @internal Exported for tests. How much of the period is over, 0 to 1; null when its dates are not known. */
export function periodGone(start: string | null, end: string | null, now: number): number | null {
  const from = Date.parse(start ?? '')
  const to = Date.parse(end ?? '')
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || now < from || now > to) return null
  return (now - from) / (to - from)
}

export function AllowanceRuler({ used, limit, unit, tone, start, end, ownKey = false, now = Date.now() }: AllowanceRulerProps) {
  if (used == null) return <p className="text-sm text-fg-secondary">The {unit} of this period were not counted.</p>
  const count = <span className="text-lg leading-none font-semibold tabular-nums text-fg">{used.toLocaleString('en-US')}</span>
  if (limit == null || ownKey) {
    return (
      <p className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1 text-sm text-fg-secondary" data-testid="allowance-count">
        {count} {unit} this period.
        <span>{ownKey ? 'Your own AI key runs them, so there is no limit.' : 'This plan has no limit on them.'}</span>
      </p>
    )
  }

  // Past the limit the ruler is as long as the count, so the limit is a place on it.
  const over = used > limit
  const length = Math.max(used, limit, 1)
  const at = (n: number) => `${Number(((n / length) * 100).toFixed(2))}%`
  const gone = periodGone(start, end, now)
  const reset = resetsIn(end, now)
  const words = `${used.toLocaleString('en-US')} of ${limit.toLocaleString('en-US')} ${unit} used`
  const share = `${Math.floor((used / Math.max(limit, 1)) * 100)}%`
  return (
    <div data-testid="allowance-ruler">
      <p className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1 text-sm text-fg-secondary">
        {count} of {limit.toLocaleString('en-US')} {unit}
        {reset ? <span className="ml-auto text-xs">{reset}</span> : null}
      </p>
      {/* The words over and under the ruler repeat its own name, so only the name is read out. */}
      <div role="img" aria-label={`${words}, ${share}.${gone == null ? '' : ` ${Math.round(gone * 100)}% of the period is over.`}`}>
        <div aria-hidden="true" className="relative h-5 text-xs leading-5 text-fg">
          {gone == null ? null : (
            <span className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `clamp(1rem, ${at(gone * limit)}, calc(100% - 1rem))` }}>
              Today
            </span>
          )}
        </div>
        <div className="relative h-3 rounded-xs bg-surface-overlay">
          <span className={`absolute inset-y-0 left-0 rounded-xs ${BAR[tone]}`} style={{ width: used > 0 ? `max(3px, ${at(used)})` : 0 }} data-used="" />
          {over ? null : STEPS.map((s) => <span key={s} className="absolute inset-y-0 w-px bg-fg-muted" style={{ left: at(s * limit) }} />)}
          {over ? <span className="absolute -inset-y-1 w-0.5 bg-fg" style={{ left: at(limit) }} data-limit="" /> : null}
          {gone == null ? null : <span className="absolute -top-1 bottom-0 w-0.5 bg-fg" style={{ left: `min(${at(gone * limit)}, calc(100% - 2px))` }} data-today="" />}
        </div>
        <div aria-hidden="true" className="relative mt-1 h-5 text-xs leading-5 tabular-nums text-fg-secondary">
          {over ? (
            // Past the limit the steps are behind it; the one place that counts is the limit.
            <span className="absolute -translate-x-1/2" style={{ left: `clamp(1rem, ${at(limit)}, calc(100% - 1rem))` }}>Limit</span>
          ) : (
            <>
              <span className="absolute left-0">0</span>
              {STEPS.map((s) => <span key={s} className="absolute -translate-x-1/2" style={{ left: at(s * limit) }}>{s * 100}%</span>)}
              <span className="absolute right-0">Limit</span>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
