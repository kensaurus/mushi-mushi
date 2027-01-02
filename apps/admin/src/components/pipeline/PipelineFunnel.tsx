/**
 * FILE: apps/admin/src/components/pipeline/PipelineFunnel.tsx
 * PURPOSE: Where the bugs are, as one line from "Reported" to "Deployed" (ADR 0163; it was a row of
 *          boxes). A stop holds how many items stand there, then its name, how many are stuck and the
 *          oldest one's age. An empty stop is a small ring. Only the jam (lib/pipelineSignals.ts
 *          `stageTones`) takes a colour, with ▲, and the line after it is broken; with nothing stuck the
 *          line has no colour at all. Pressing a stop lists all of its groups.
 */

import { ageLabel, STAGE_PLAIN, type PipelineStage } from '../../lib/pipeline'
import { diagnosedStuckParts, stageTones } from '../../lib/pipelineSignals'
import { StatusGlyph } from '../signal/StatusGlyph'
import { consoleDate } from '../../lib/format'

/**
 * @internal Exported for tests. A stage's stuck words: the lead is always the stage's whole stuck
 * count, so the boxes add up to the page's "Stuck" total and to "What's stuck" (needsYouCount, one
 * stuck definition: every group with tone stuck). The part says what kind some of them are.
 * The Diagnosed box read "8 stuck · 1 waiting over 3 days" while What's stuck listed 5 + 3 + 1 there
 * and Home said "9 stuck" (console walk r8, 2026-12-11, #4).
 *   - `decide`: some need a decision (coloured); false when every one is the waiting backlog.
 *   - `part`: "1 of them waiting over 3 days for a fix" (Diagnosed), "1 of them a revert to decide"
 *     (a held revert, counted at Merged but stuck: server stuckApart).
 */
export function stageStuckWords(s: Pick<PipelineStage, 'id' | 'stuck' | 'stuckApart' | 'groups'>): { lead: string; part: string | null; decide: boolean } | null {
  if (s.stuck <= 0) return null
  const lead = `${s.stuck} stuck`
  if (s.id === 'triaged') {
    const { waiting } = diagnosedStuckParts(s)
    if (waiting <= 0) return { lead, part: null, decide: true }
    return { lead, part: waiting === s.stuck ? 'all waiting over 3 days for a fix' : `${waiting} of them waiting over 3 days for a fix`, decide: waiting < s.stuck }
  }
  const apart = Math.min(s.stuck, s.stuckApart ?? 0)
  if (apart <= 0) return { lead, part: null, decide: true }
  const reverts = apart === 1 ? 'a revert' : 'reverts'
  // Review r9 NEW 6: "MERGED 0 · 1 stuck · a revert to decide" read as one stuck item out of none.
  // A held revert is listed here but its bug counts at another stage: the part says so.
  const elsewhere = apart === 1 ? 'its bug counts in another stage' : 'their bugs count in other stages'
  return { lead, part: apart === s.stuck ? `${apart === 1 ? 'a revert' : 'all reverts'} to decide, ${elsewhere}` : `${apart} of them ${reverts} to decide, ${elsewhere}`, decide: true }
}

interface Props {
  stages: PipelineStage[]
  selected: string | null
  onSelect: (stageId: string | null) => void
  now: number
}

export function PipelineFunnel({ stages, selected, onSelect, now }: Props) {
  const tones = stageTones(stages)
  return (
    // Across where eight names fit, down where they don't: the same line, turned.
    <div className="@container">
      <ol className="flex flex-col phone:@max-3xl:-mx-4 @3xl:flex-row" aria-label="Pipeline stages, first to last" data-testid="pipeline-funnel">
        {stages.map((s, i) => {
          const jam = tones[s.id] != null
          const active = selected === s.id
          const words = stageStuckWords(s)
          const empty = s.count === 0 && !words
          const stop = (
            <>
              <span className="flex shrink-0 flex-col items-start @3xl:w-full @3xl:flex-row @3xl:items-center">
                {/* Down a phone the marks start where the page's words do, and the line under them keeps one place. */}
                <span className="flex h-7 min-w-10 shrink-0 items-center @3xl:min-w-0">
                  {empty ? (
                    <span className="mx-2 size-3 rounded-full border-2 border-edge @3xl:mx-0" aria-hidden="true" />
                  ) : (
                    <span
                      className={`inline-flex h-7 min-w-7 items-center justify-center rounded-full border-2 px-1.5 text-sm font-bold tabular-nums ${jam ? 'border-danger bg-danger-muted text-danger-foreground' : 'border-fg-secondary bg-surface-raised text-fg'}`}
                      data-testid={`pipeline-stage-${s.id}-count`}
                    >
                      {s.count}
                    </span>
                  )}
                </span>
                {i < stages.length - 1 ? (
                  <span
                    aria-hidden="true"
                    data-joint={jam ? 'broken' : 'open'}
                    className={`-mb-2 ml-3.25 flex-1 border-l-2 @3xl:-mr-2 @3xl:mb-0 @3xl:ml-0 @3xl:border-t-2 @3xl:border-l-0 ${jam ? 'border-dotted border-danger' : 'border-solid border-edge'}`}
                  />
                ) : null}
              </span>
              <span className="min-w-0 pt-1 text-xs text-fg-secondary @3xl:pt-0">
                <span className={`flex items-center gap-1 text-sm leading-tight ${jam ? 'font-semibold text-danger-foreground' : empty ? 'text-fg-secondary' : 'font-semibold text-fg'}`}>
                  {jam ? <StatusGlyph tone="danger" className="h-2.5 w-2.5" /> : null}
                  <span className="min-w-0 wrap-break-word">{s.label}</span>
                </span>
                {empty ? (
                  <span className="sr-only">empty</span>
                ) : (
                  <span className="flex flex-wrap items-baseline gap-x-1.5">
                    {words ? (
                      <span data-testid={`pipeline-stage-${s.id}-stuck`}>
                        {/* Only work that needs a decision takes the colour; the waiting backlog stays plain. */}
                        <span className={`font-bold ${jam ? 'text-danger-foreground' : words.decide ? 'text-fg' : 'text-fg-secondary'}`}>{words.lead}</span>
                        {words.part ? ` · ${words.part}` : null}
                      </span>
                    ) : null}
                    {/* Everything else here waits; this one is done work, so it says over which days and never how
                        long something waits ("last 7 days, oldest 32 days" contradicted itself). */}
                    {s.id === 'deployed' ? <span>last 7 days</span> : null}
                    {s.oldestAt && s.id !== 'deployed' ? (
                      <span className="tabular-nums" title={`Oldest since ${consoleDate(s.oldestAt, { time: true })}`}>
                        oldest {ageLabel(s.oldestAt, now)}
                      </span>
                    ) : null}
                  </span>
                )}
              </span>
            </>
          )
          const box = 'flex h-full w-full min-w-0 gap-2 px-1 py-1 text-left phone:@max-3xl:px-4 @3xl:flex-col @3xl:gap-1'
          return (
            <li key={s.id} className="min-w-0 @3xl:flex-1" data-tone={jam ? 'danger' : 'neutral'}>
              {empty && !active ? (
                <div className={box} title={STAGE_PLAIN[s.id]} data-testid={`pipeline-stage-${s.id}-empty`}>
                  {stop}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => onSelect(active ? null : s.id)}
                  aria-pressed={active}
                  title={STAGE_PLAIN[s.id]}
                  data-testid={`pipeline-stage-${s.id}`}
                  className={`${box} max-sm:min-h-11 motion-safe:transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset ${active ? 'row-chosen' : 'hover:bg-surface-overlay'}`}
                >
                  {stop}
                </button>
              )}
            </li>
          )
        })}
      </ol>
    </div>
  )
}
