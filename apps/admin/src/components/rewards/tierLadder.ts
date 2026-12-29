/**
 * FILE: apps/admin/src/components/rewards/tierLadder.ts
 * PURPOSE: The tier ladder from low to high with the people on each step, as PointsGround draws it. A tier that is
 *          off shows only while somebody holds it.
 */

import type { RewardTier } from './tabs/panelShared'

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
