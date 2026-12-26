/**
 * FILE: apps/admin/src/components/rewards/TierSteps.tsx
 * PURPOSE: The tier ladder as steps: each step is as high as the points it takes, and the people who stand on it
 *          are dots over it, with their number in words. A tier that is off shows only while somebody holds it.
 */

import type { RewardTier } from './tabs/panelShared'

/** Dots over the fullest step at most; past that one dot stands for several people, and the key says so. */
const MOST_DOTS = 20

export interface TierStep {
  slug: string
  name: string
  /** Null when the ladder does not know this tier (any more). */
  points: number | null
  people: number
}

/** The steps from low to high, with the people on each. @internal Exported for tests. */
export function tierSteps(tiers: readonly RewardTier[], held: Readonly<Record<string, number>>): TierStep[] {
  const known = [...tiers]
    .filter((t) => t.enabled || (held[t.slug] ?? 0) > 0)
    .sort((a, b) => a.points_threshold - b.points_threshold)
    .map((t) => ({ slug: t.slug, name: t.display_name, points: t.points_threshold, people: held[t.slug] ?? 0 }))
  const names = new Set(tiers.map((t) => t.slug))
  return [...known, ...Object.entries(held).filter(([slug]) => !names.has(slug)).map(([slug, people]) => ({ slug, name: slug, points: null, people }))]
}

export function TierSteps({ steps }: { steps: readonly TierStep[] }) {
  const top = Math.max(1, ...steps.map((s) => s.points ?? 0))
  const most = Math.max(0, ...steps.map((s) => s.people))
  const perDot = Math.max(1, Math.ceil(most / MOST_DOTS))
  return (
    <div className="min-w-0" data-testid="rewards-tier-steps">
      <ol className="flex min-w-0 items-end gap-1 overflow-x-auto">
        {steps.map((s) => (
          <li key={s.slug} className="min-w-20 flex-1 text-sm" data-testid="rewards-tier-step" aria-label={`${s.name}: ${s.people} ${s.people === 1 ? 'person' : 'people'}, from ${s.points == null ? 'an unknown number of' : s.points.toLocaleString('en-US')} points`}>
            <span aria-hidden="true" className="mb-1 flex flex-wrap-reverse content-end gap-1">
              {Array.from({ length: Math.ceil(s.people / perDot) }, (_, i) => <span key={i} className="size-2 rounded-full bg-info" data-dot="" />)}
            </span>
            <span className="block font-semibold tabular-nums text-fg">{s.people} {s.people === 1 ? 'person' : 'people'}</span>
            <span aria-hidden="true" className="mt-1 block bg-fg-secondary" style={{ height: `${4 + Math.round(((s.points ?? 0) / top) * 56)}px` }} />
            <span className="mt-1 block truncate font-medium text-fg" title={s.name}>{s.name}</span>
            <span className="block whitespace-nowrap tabular-nums text-fg-secondary">{s.points == null ? 'no longer set' : `${s.points.toLocaleString('en-US')} points`}</span>
          </li>
        ))}
      </ol>
      {perDot > 1 && <p className="mt-2 text-sm text-fg-secondary">One dot is up to {perDot} people.</p>}
    </div>
  )
}
