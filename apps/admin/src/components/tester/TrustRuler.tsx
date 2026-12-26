/**
 * FILE: apps/admin/src/components/tester/TrustRuler.tsx
 * PURPOSE: A tester's reputation on one ruler with the four tiers at their own points (REP_TIERS), so the
 *          distance to the next one is a length. Past the last tier the ruler is full; the words keep the number.
 */

import { TargetMeter } from '../ui/kpi-tile'
import { REP_TIERS, reputationTier } from '../../lib/useTesterStatus'

const STEPS = [...REP_TIERS].reverse()
const TOP = STEPS[STEPS.length - 1]!.min
/** What one accepted report adds (tester-marketplace.ts, repMap). */
const PER_ACCEPTED = 7

/** The tier, and how far the next one is. */
export function trustSentence(reputation: number): string {
  const tier = reputationTier(reputation)
  const next = STEPS.find((s) => s.min > reputation)
  const has = `${tier.name} tester with ${reputation} reputation`
  return next ? `${has}. ${next.name} starts at ${next.min}: ${next.min - reputation} to go, and each accepted report adds ${PER_ACCEPTED}.` : `${has}, the top tier.`
}

export function TrustRuler({ reputation }: { reputation: number }) {
  const at = (n: number) => `${(n / TOP) * 100}%`
  const tier = reputationTier(reputation)
  return (
    <figure className="min-w-0" data-testid="trust-ruler">
      <TargetMeter
        value={reputation / TOP}
        marks={STEPS.map((s) => s.min / TOP)}
        barClass="bg-brand"
        label={`${reputation} reputation. ${STEPS.map((s) => `${s.name} from ${s.min}`).join(', ')}.`}
      />
      {/* On a phone the first two names would touch, so every second one stands a line lower. */}
      <figcaption aria-hidden="true" className="relative mt-2 h-11 text-sm sm:h-5">
        {STEPS.map((s, i) => (
          <span
            key={s.name}
            className={`absolute top-0 whitespace-nowrap ${i % 2 ? 'max-sm:top-5' : ''} ${s.min === TOP ? 'right-0' : ''} ${s.name === tier.name ? 'font-semibold text-fg' : 'text-fg-secondary'}`}
            style={s.min === TOP ? undefined : { left: at(s.min) }}
          >
            {s.name} <span className="tabular-nums">{s.min}</span>
          </span>
        ))}
      </figcaption>
    </figure>
  )
}
