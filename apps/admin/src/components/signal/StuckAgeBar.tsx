/**
 * FILE: apps/admin/src/components/signal/StuckAgeBar.tsx
 * PURPOSE: How long the stuck work has waited, as a picture (2026-11-18): one stacked bar per
 *          kind of stuck work ("Stuck", and the backlog "Waiting for a fix"), split into
 *          0–3 d, 3–7 d, 7–30 d and 30 d+, darker = older. "Stuck" is on the red ramp; the
 *          backlog is on the neutral teal ramp, because it is not a person's to-do (2026-11-16).
 *          Each segment prints its count when it has room, the legend always does, and the bar
 *          has an aria-label, so the split never depends on colour. Stuck items with no time in
 *          a stage (intake rejections), and the newer rest of a cut list from a server that sent
 *          no buckets, are counted beside the bar, so the total still matches "Stuck".
 *          Buckets: lib/pipelineSignals.ts `stuckAges`.
 */

import { AGE_BUCKET_LABELS, type AgeBuckets, type StuckAges } from '../../lib/pipelineSignals'

/** Older is darker: validated ramps, black ink on the light steps, white on the dark. */
const RED = ['ci-fail-1', 'ci-fail-2', 'ci-fail-4', 'ci-fail-5'] as const
const TEAL = ['ci-heat-2', 'ci-heat-3', 'ci-heat-5', 'ci-heat-6'] as const

function Row({ label, named, buckets, unaged, unlisted, ramp, testId }: { label: string; /** Two rows: each says which it is. One row: the caption and the page's status line do. */ named: boolean; buckets: AgeBuckets; unaged: number; unlisted: number; ramp: readonly string[]; testId: string }) {
  const aged = buckets.reduce((a, b) => a + b, 0)
  const total = aged + unaged + unlisted
  // Unlisted items are part of the bar's scale, as empty track: their age is unknown, and
  // stretching the listed oldest over the whole bar would paint the backlog older than it is.
  const scale = aged + unlisted
  const extra =
    (unlisted > 0 ? `; ${unlisted} newer ones not listed, so not split by age` : '') +
    (unaged > 0 ? `; ${unaged} more with no time in a stage, such as reports rejected at intake` : '')
  const summary = buckets.map((n, i) => `${AGE_BUCKET_LABELS[i]} ${n}`).join(', ') + extra
  return (
    <li className={`grid min-w-0 grid-cols-1 items-center gap-x-3 gap-y-1 ${named ? '@lg:grid-cols-[9rem_1fr]' : ''}`} data-testid={testId}>
      {named ? (
        <span className="flex items-baseline gap-1.5 text-xs">
          <span className="font-semibold text-fg">{label}</span>
          <span className="font-extrabold tabular-nums text-fg">{total}</span>
        </span>
      ) : null}
      <span className="min-w-0 space-y-0.5">
        <span role="img" aria-label={`${label}, ${total} by time in stage: ${summary}`} className="flex h-4 w-full min-w-0 overflow-hidden rounded-sm bg-surface-overlay">
          {aged > 0 &&
            buckets.map((n, i) =>
              n > 0 ? (
                <span
                  key={i}
                  className={`${ramp[i]} ci-grow-x flex h-full items-center justify-center text-2xs font-semibold tabular-nums`}
                  style={{ width: `${(n / scale) * 100}%`, animationDelay: `${i * 60}ms` }}
                  data-bucket={i}
                >
                  {n / scale >= 0.08 ? n : null}
                </span>
              ) : null,
            )}
        </span>
        <span className="flex flex-wrap gap-x-3 text-2xs text-fg-secondary" aria-hidden="true">
          {buckets.map((n, i) => n === 0 ? null : (
            <span key={i} className="inline-flex items-center gap-1">
              <span className={`${ramp[i]} inline-block h-2 w-2 rounded-xs`} />
              {AGE_BUCKET_LABELS[i]}
              <span className={`font-bold tabular-nums ${n === 0 ? 'text-fg-faint' : 'text-fg'}`}>{n}</span>
            </span>
          ))}
          {unlisted > 0 && (
            <span className="inline-flex items-center gap-1" data-testid={`${testId}-unlisted`}>
              +<span className="font-bold tabular-nums text-fg">{unlisted}</span> newer, not listed
            </span>
          )}
          {unaged > 0 && (
            <span className="inline-flex items-center gap-1" data-testid={`${testId}-unaged`}>
              +<span className="font-bold tabular-nums text-fg">{unaged}</span> with no time in a stage (e.g. rejected at intake)
            </span>
          )}
        </span>
      </span>
    </li>
  )
}

export function StuckAgeBar({ ages }: { ages: StuckAges }) {
  const { needYou, waiting, unaged, unlisted } = ages
  const anyNeed = needYou.some((n) => n > 0) || unaged.needYou > 0 || unlisted.needYou > 0
  const anyWait = waiting.some((n) => n > 0) || unaged.waiting > 0 || unlisted.waiting > 0
  if (!anyNeed && !anyWait) return null
  return (
    <figure className="@container min-w-0" data-testid="pipeline-age-bar">
      <figcaption className="mb-1 text-sm font-medium text-fg-secondary">How long stuck work has waited in its stage</figcaption>
      <ul className="space-y-1.5">
        {anyNeed && <Row label="Stuck" named={anyWait} buckets={needYou} unaged={unaged.needYou} unlisted={unlisted.needYou} ramp={RED} testId="pipeline-age-need-you" />}
        {anyWait && <Row label="Waiting over 3 d" named={anyNeed} buckets={waiting} unaged={unaged.waiting} unlisted={unlisted.waiting} ramp={TEAL} testId="pipeline-age-waiting" />}
      </ul>
    </figure>
  )
}
