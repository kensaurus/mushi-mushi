/**
 * FILE: apps/admin/src/components/pipeline/PipelineFunnel.tsx
 * PURPOSE: The pipeline as one segmented bar, Reported → … → Deployed (2026-11-18; it was
 *          eight tall cards, six of them pink, so the colour said nothing). Each segment: its
 *          name, how many items sit in it (big mono number), a bar sized against the busiest
 *          stage with the stuck part darker, the stuck count or "flowing", and the oldest age.
 *          Only the jam takes a colour and a shape (lib/pipelineSignals.ts `stageTones`):
 *          ▲ the bottleneck, ◆ a stage nearly as stuck. A segment is a button: it filters the
 *          stuck groups below to that stage.
 */

import { ageLabel, STAGE_PLAIN, type PipelineStage } from '../../lib/pipeline'
import { stageTones } from '../../lib/pipelineSignals'
import { StatusGlyph, TONE_INK, type SignalTone } from '../signal/StatusGlyph'

/**
 * @internal Exported for tests only. The Diagnosed box's stuck words. Only
 * the "no fix in 3 days" group is the backlog waiting over 3 days; the other
 * stuck groups there (a fix PR closed, a run failed, …) date from their last
 * attempt and need a decision. One line said "2 waiting over 3 days" beside
 * "oldest 37 h" (Screens check 2026-12-04): both read as one claim.
 */
export function diagnosedStuckParts(s: Pick<PipelineStage, 'stuck' | 'groups'>): { waiting: number; stuck: number } {
  const waiting = s.groups.filter((g) => g.id === 'no_fix_old' && g.tone === 'stuck').reduce((n, g) => n + g.count, 0)
  return { waiting, stuck: Math.max(0, s.stuck - waiting) }
}

interface Props {
  stages: PipelineStage[]
  /** Apps by who opened a fix in 24 h, shown on the Fix PR stage. */
  openers?: { server: number; local: number; nobody: number; total: number } | null
  selected: string | null
  onSelect: (stageId: string | null) => void
  now: number
}

const CELL: Partial<Record<SignalTone, string>> = {
  danger: 'bg-danger-muted',
  warn: 'bg-warn-muted',
}
const STUCK_BAR: Partial<Record<SignalTone, string>> = {
  danger: 'bg-danger',
  warn: 'bg-warn',
}

/** Grid tracks by how many stages are drawn as boxes (static class names for Tailwind). */
const GRID_COLS: Record<number, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-2 @md:grid-cols-3',
  4: 'grid-cols-2 @md:grid-cols-4',
  5: 'grid-cols-2 @md:grid-cols-5',
  6: 'grid-cols-2 @md:grid-cols-3 @4xl:grid-cols-6',
  7: 'grid-cols-2 @md:grid-cols-4 @4xl:grid-cols-7',
  8: 'grid-cols-2 @md:grid-cols-4 @4xl:grid-cols-8',
}

/**
 * Which stages get a box. An empty stage was a full box reading "0 · empty" (7 of 8 on a quiet
 * app, round-2 review 2026-11-18): when at least two stages are empty they fold into one line
 * under the boxes. A selected stage keeps its box.
 */
function splitEmptyStages<T extends { id: string; count: number }>(stages: readonly T[], selected: string | null): { boxes: T[]; empty: T[] } {
  const empty = stages.filter((s) => s.count === 0 && s.id !== selected)
  if (empty.length < 2) return { boxes: [...stages], empty: [] }
  return { boxes: stages.filter((s) => !empty.includes(s)), empty }
}

export function PipelineFunnel({ stages, openers, selected, onSelect, now }: Props) {
  const max = Math.max(1, ...stages.map((s) => s.count))
  const tones = stageTones(stages)
  const { boxes, empty } = splitEmptyStages(stages, selected)
  const order = new Map(stages.map((s, i) => [s.id, i]))
  return (
    <div className="@container space-y-1">
      {boxes.length > 0 && (
      <ol
        className={`grid gap-px overflow-hidden rounded-md border border-edge bg-edge ${GRID_COLS[boxes.length] ?? GRID_COLS[8]}`}
        aria-label="Pipeline stages, left to right"
        data-testid="pipeline-funnel"
      >
        {boxes.map((s) => {
          const i = order.get(s.id) ?? 0
          const tone = tones[s.id]
          const active = selected === s.id
          // Square-root width: one busy stage (the backlog) must not shrink every other bar to nothing.
          const width = s.count > 0 ? Math.max(4, Math.sqrt(s.count / max) * 100) : 0
          const stuckShare = s.count > 0 ? Math.min(100, (s.stuck / s.count) * 100) : 0
          return (
            <li key={s.id} className="min-w-0" data-tone={tone ?? 'neutral'}>
              <button
                type="button"
                onClick={() => onSelect(active ? null : s.id)}
                aria-pressed={active}
                data-testid={`pipeline-stage-${s.id}`}
                title={STAGE_PLAIN[s.id]}
                className={`ci-rise flex h-full w-full flex-col gap-0.5 px-2 py-1.5 text-left motion-safe:transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset ${
                  active ? 'bg-accent-muted ring-2 ring-accent ring-inset' : `${(tone && CELL[tone]) || 'bg-surface-raised'} hover:bg-surface-overlay`
                }`}
                style={{ animationDelay: `${i * 40}ms` }}
              >
                <span className="flex min-w-0 items-center gap-1">
                  {tone && <StatusGlyph tone={tone} className="h-2.5 w-2.5" />}
                  <span className={`text-3xs leading-tight font-bold tracking-wider uppercase wrap-break-word ${tone ? TONE_INK[tone] : 'text-fg-secondary'}`}>
                    {/* A step marker, not a number beside the count: "4 IN REVIEW" over "12" read as two counts (2026-12-04). */}
                    <span
                      className="mr-0.5 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border border-edge align-middle tabular-nums font-semibold tracking-normal text-fg-faint"
                      aria-label={`Step ${i + 1}`}
                      data-testid={`pipeline-stage-${s.id}-step`}
                    >
                      {i + 1}
                    </span>
                    {s.label}
                  </span>
                </span>
                <span className="line-clamp-2 text-3xs leading-tight text-fg-secondary" data-testid={`pipeline-stage-${s.id}-plain`}>
                  {STAGE_PLAIN[s.id]}
                </span>
                <span className={`font-mono text-lg leading-none font-extrabold tabular-nums ${s.count === 0 ? 'text-fg-faint' : 'text-fg'}`} data-testid={`pipeline-stage-${s.id}-count`}>
                  {s.count}
                </span>
                <span className="block h-1.5 w-full overflow-hidden rounded-full bg-surface-overlay" aria-hidden="true">
                  <span className="ci-grow-x flex h-full overflow-hidden rounded-full bg-fg-faint" style={{ width: `${width}%`, animationDelay: `${i * 40}ms` }}>
                    <span className={`h-full ${(tone && STUCK_BAR[tone]) || 'bg-fg-secondary'}`} style={{ width: `${stuckShare}%` }} />
                  </span>
                </span>
                <span className="flex min-h-4 flex-wrap items-center gap-x-1.5 text-3xs">
                  {s.stuck > 0 && s.id === 'triaged' ? (
                    <span className="flex flex-wrap items-center gap-x-1.5" data-testid={`pipeline-stage-${s.id}-stuck`}>
                      {diagnosedStuckParts(s).stuck > 0 ? <span className={`font-bold ${tone ? TONE_INK[tone] : 'text-fg'}`}>{diagnosedStuckParts(s).stuck} stuck</span> : null}
                      {/* The backlog: bugs no fix has started on. Waiting, not a person's to-do: never coloured. */}
                      {diagnosedStuckParts(s).waiting > 0 ? <span className="font-semibold text-fg-secondary">{diagnosedStuckParts(s).waiting} waiting over 3 days</span> : null}
                    </span>
                  ) : s.stuck > 0 ? (
                    <span className={`font-bold ${tone ? TONE_INK[tone] : 'text-fg'}`} data-testid={`pipeline-stage-${s.id}-stuck`}>
                      {s.stuck} stuck
                    </span>
                  ) : s.count > 0 ? (
                    <span className="text-fg-secondary">flowing</span>
                  ) : (
                    <span className="text-fg-faint">empty</span>
                  )}
                  {s.oldestAt && (
                    <span className="font-mono text-fg-secondary tabular-nums" title={`Oldest since ${new Date(s.oldestAt).toLocaleString()}`}>
                      oldest {ageLabel(s.oldestAt, now)}
                    </span>
                  )}
                </span>
                {s.id === 'pr' && openers && (
                  <span className="text-3xs text-fg-secondary" data-testid="pipeline-stage-pr-openers">
                    {/* Apps, not fixes: the pace line counts fixes. "cloud 0 · your worker 8"
                        beside "97 fixes started" read as one count (2026-11-16). */}
                    Apps that started a fix in 24 h:{' '}
                    <span className="font-semibold text-fg">
                      {openers.total - openers.nobody} of {openers.total}
                    </span>{' '}
                    (cloud <span className="font-semibold text-fg">{openers.server}</span>, your worker{' '}
                    <span className="font-semibold text-fg">{openers.local}</span>)
                  </span>
                )}
              </button>
            </li>
          )
        })}
      </ol>
      )}
      {empty.length > 0 && (
        <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 px-1 text-2xs text-fg-muted" data-testid="pipeline-stages-empty">
          <span className="font-semibold text-fg-secondary">Empty now:</span>
          {empty.map((s) => (
            <span key={s.id} className="whitespace-nowrap" data-testid={`pipeline-stage-${s.id}-empty`} title={STAGE_PLAIN[s.id]}>
              <span className="tabular-nums text-fg-faint">{(order.get(s.id) ?? 0) + 1}</span> {s.label}
            </span>
          ))}
        </p>
      )}
    </div>
  )
}

/**
 * The bar's key, once under the stages: only the marks on screen. It explained ▲ and ◆ and a
 * square-root scale beside one stage box with neither mark (round-3 review, 2026-11-19); with one
 * box or none there is nothing to compare, so no key.
 */
export function FunnelLegend({ stages, selected = null }: { stages: PipelineStage[]; selected?: string | null }) {
  const { boxes } = splitEmptyStages(stages, selected)
  if (boxes.length < 2) return null
  const tones = Object.values(stageTones(stages))
  const anyStuck = boxes.some((s) => s.stuck > 0)
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-fg-secondary" data-testid="pipeline-funnel-legend">
      {tones.includes('danger') && (
        <span className="inline-flex items-center gap-1">
          <StatusGlyph tone="danger" />
          the bottleneck
        </span>
      )}
      {tones.includes('warn') && (
        <span className="inline-flex items-center gap-1">
          <StatusGlyph tone="warn" />
          nearly as stuck
        </span>
      )}
      {anyStuck && (
      <span className="inline-flex items-center gap-1">
        <span className="inline-flex h-1.5 w-6 overflow-hidden rounded-full bg-fg-faint" aria-hidden="true">
          <span className="h-full w-1/2 bg-fg-secondary" />
        </span>
        darker part = stuck
      </span>
      )}
      <span>Bar width: items in the stage (square-root scale). Click a stage to see only its groups.</span>
    </p>
  )
}
