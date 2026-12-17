/**
 * FILE: apps/admin/src/components/release/ReleaseStations.tsx
 * PURPOSE: The release-train picture shared by Home and Fixes: five stations
 *          (fix ready → CI → in train → merged → deployed) with the count at
 *          each and how many are stuck, then the train on the tracks (or the
 *          last one). The same stages and counts as /pipeline.
 */

import { Link } from 'react-router-dom'
import { stationShown, type ReleaseStation, type ReleaseTrainNow } from '../../lib/releaseStations'

const TRAIN_STATE: Record<string, string> = {
  building: 'is being built',
  testing: 'is running CI',
  merged: 'merged',
  failed: 'failed CI',
}

/**
 * A station's `stuck` counts pipeline items (PRs) held up at that step: a
 * review hold, a failed agent, red CI. It is the Pipeline's "Stuck" measure,
 * so it says "stuck", never "need you": "Needs you" is one number, the bugs
 * in the Fixes queue's Needs you (live walk 2026-12-01: "51 all need you"
 * here beside "230 bugs need you" in Needs you on the same Home).
 * "all" when every one is: "39" over "39" said the number twice.
 */
function stuckLabel(s: Pick<ReleaseStation, 'count' | 'stuck' | 'failed'>): string {
  const shown = stationShown(s)
  // "all" only when there is something to be all of: "0 · all stuck" was one held revert counted
  // elsewhere (lead's walk, 2026-12-10). The server never sends stuck above the number; an older one may.
  return shown > 0 && s.stuck >= shown ? 'all stuck' : `${s.stuck} stuck`
}

/** A held or open revert is listed here but counted as a fix elsewhere: its own words, never "all stuck". */
function revertsLabel(n: number): string {
  return `${n} ${n === 1 ? 'revert' : 'reverts'} stuck`
}

/** A fix run that ended without a PR is failed, not stuck work (J8b): its own word beside "stuck". */
function failedLabel(n: number): string {
  return `${n} failed`
}

/** "2 stuck · 1 failed · 1 revert stuck", or some of them, or nothing. */
function attentionLabel(s: Pick<ReleaseStation, 'count' | 'stuck' | 'failed' | 'reverts'>): string {
  const failed = s.failed ?? 0
  const reverts = s.reverts ?? 0
  return [s.stuck > 0 ? stuckLabel(s) : null, failed > 0 ? failedLabel(failed) : null, reverts > 0 ? revertsLabel(reverts) : null].filter(Boolean).join(' · ')
}

/**
 * `stuckHref`: where a station with stuck items opens ("What's stuck", lib/stuckCauses.ts
 * stuckViewHref), so "3 stuck" lands on the causes and their one-click fixes.
 */
export function ReleaseStations({ stations, href, stuckHref, testId = 'home-release-stations' }: { stations: ReleaseStation[]; href: string; stuckHref?: string; testId?: string }) {
  return (
    <ol className="flex flex-wrap gap-x-5 gap-y-1.5" aria-label="Fixes on their way to a release" data-testid={testId}>
      {stations.map((s) => {
        const attention = attentionLabel(s)
        // The number is the work at this step; failed fix runs are named apart ("18 failed"), so
        // "19 Being written or reviewed" no longer counts 18 that stopped (ADR 0131 N4).
        const shown = stationShown(s)
        return (
        // One line per station (2026-11-16, owner: keep it dense): the count,
        // then the name and how many are stuck. The tall circles-on-a-track
        // took 80px for five numbers. Stations wrap on narrow screens.
        <li key={s.id} className="flex items-center gap-1.5">
          <Link
            to={(s.stuck > 0 || (s.reverts ?? 0) > 0) && stuckHref ? stuckHref : href}
            aria-label={`${s.label}: ${shown}${attention ? `, ${attention}` : ''}`}
            // An outlined number on the panel colour; the edge and ink carry the state, never a tint (ADR 0077).
            className={`flex h-6 min-w-6 max-sm:h-10 max-sm:min-w-10 shrink-0 items-center justify-center rounded-sm border bg-surface-raised px-1 text-xs font-semibold tabular-nums hover:bg-surface-overlay ${
              attention
                ? 'border-danger-edge text-danger-foreground'
                : shown === 0
                  ? 'border-edge-subtle text-fg-faint'
                  : s.id === 'merged' || s.id === 'deployed'
                    ? 'border-ok-edge text-ok-foreground'
                    : 'border-edge-subtle text-fg'
            }`}
          >
            {shown}
          </Link>
          {/* The station's name and its state chip: labels, not sentences (ADR 0078 metadata). */}
          <span className="leading-tight" data-meta>
            <span className="block whitespace-nowrap text-2xs font-medium text-fg-secondary">{s.label}</span>
            {attention && <span className="block whitespace-nowrap text-2xs font-semibold text-danger-foreground">{attention}</span>}
          </span>
        </li>
        )
      })}
    </ol>
  )
}

/** "Train (PR 902) with 3 fixes is running CI", or the last one, or none this week. */
export function ReleaseTrainLine({ train, href }: { train: ReleaseTrainNow | null; href: string }) {
  if (!train) return <span className="text-fg-muted">No release batch this week.</span>
  return (
    <Link to={href} className="hover:underline">
      {train.active ? 'Release batch' : 'Last release batch'}
      {train.prNumber ? ` #${train.prNumber}` : ''} with {train.members} {train.members === 1 ? 'fix' : 'fixes'} {TRAIN_STATE[train.state] ?? train.state}
    </Link>
  )
}
