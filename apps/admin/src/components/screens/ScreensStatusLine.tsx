/**
 * FILE: apps/admin/src/components/screens/ScreensStatusLine.tsx
 * PURPOSE: One status line between the check's numbers and the Screens map. A check that is out of
 *          date, one whose budget ran out, one that stopped early, and
 *          screens that look like the launch screen share that line and
 *          one main action. The other notices are muted text under it.
 *
 * DEPENDENCIES: ScreensScoreTheRest, screensProvenance, uxScorecard dates
 * USAGE: ScreensPage, under the check's numbers (ADR 0147: numbers, then the notice)
 */

import type { ReactNode } from 'react'
import { Btn } from '../ui'
import { runAddress, screensDate, type UxScorecardRun } from '../../lib/uxScorecard'
import { LAUNCH_ONLY_DOCS, type CheckAgain, type LaunchOnly, type StoppedEarly } from '../../lib/screensProvenance'
import { ScreensScoreAnyway, ScreensScoreTheRest, budgetLeftLine, looksLikeHomeLine, type ScoreScreensProps } from './ScreensScoreTheRest'

export type StatusLead = 'stale' | 'budget' | 'early' | 'alike' | 'launch'

/** Which notice owns the one action. Out of date leads; a launch-only capture has no action of its own. */
export function statusLead(flags: { stale: boolean; budget: boolean; early: boolean; alike: boolean; launch: boolean }): StatusLead | null {
  if (flags.stale) return 'stale'
  if (flags.budget) return 'budget'
  if (flags.early) return 'early'
  if (flags.alike) return 'alike'
  if (flags.launch) return 'launch'
  return null
}

/**
 * Pure: a check made from uploaded screenshots. It has no address and no capture plan, so
 * Set up checks cannot run it again: only new pictures can (report a4076e99).
 */
export function uploadedCheck(run: Partial<Pick<UxScorecardRun, 'siteCheck' | 'appCapture' | 'start_url' | 'env_url'>>): boolean {
  return !run.siteCheck && !run.appCapture && runAddress({ siteCheck: null, start_url: run.start_url ?? null, env_url: run.env_url }) === null
}

/** "mushi.kensaur.us": an address without its scheme or a trailing slash. */
function plainAddress(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/+$/, '')
}

function extraNodes({
  lead,
  early,
  budgetLeft,
  covered,
  alike,
  launch,
}: {
  lead: StatusLead
  early: StoppedEarly | null
  budgetLeft: number
  covered: number
  alike: number
  launch: LaunchOnly | null
}): ReactNode {
  const nodes = [
    lead !== 'early' && early ? (
      <span key="early" data-testid="screens-stopped-early" title={early.detail}>
        {early.line}{' '}
      </span>
    ) : null,
    lead !== 'budget' && budgetLeft > 0 ? (
      <span key="budget" data-testid="screens-budget-left">
        {budgetLeftLine(budgetLeft, covered)}{' '}
      </span>
    ) : null,
    lead !== 'alike' && alike > 0 ? (
      <span key="alike" data-testid="screens-score-anyway">
        {looksLikeHomeLine(alike)}{' '}
      </span>
    ) : null,
    lead !== 'launch' && launch ? (
      <span key="launch" data-testid="screens-launch-only">
        {launch.line} {launch.next}{' '}
        <a href={LAUNCH_ONLY_DOCS} target="_blank" rel="noreferrer" className="font-medium text-brand underline">
          Show the steps
        </a>
      </span>
    ) : null,
  ].filter(Boolean)
  return nodes.length ? <>{nodes}</> : null
}

export function ScreensStatusLine({
  again,
  moved,
  early,
  budgetLeft,
  covered,
  alike,
  launch,
  quiet,
  uploaded = false,
  scoreProps,
  onCheckAgain,
  onCheckMoved,
}: {
  again: CheckAgain | null
  moved: { from: string; to: string; lastSeenFrom: string; lastSeenTo: string } | null
  early: StoppedEarly | null
  budgetLeft: number
  covered: number
  alike: readonly string[]
  launch: LaunchOnly | null
  /** A failed check or a finished check already has the page's filled button. */
  quiet: boolean
  /** A check made from uploaded screenshots: the action asks for new ones instead of "Check again". */
  uploaded?: boolean
  scoreProps: ScoreScreensProps
  onCheckAgain: () => void
  onCheckMoved: (to: string) => void
}) {
  const lead = statusLead({ stale: !!(again || moved), budget: budgetLeft > 0, early: !!early, alike: alike.length > 0, launch: !!launch })
  if (!lead) return null
  const againLabel = uploaded ? 'Upload new screenshots' : 'Check again'
  const extras = extraNodes({ lead, early, budgetLeft, covered, alike: alike.length, launch })
  if (lead === 'budget') return <ScreensScoreTheRest {...scoreProps} left={budgetLeft} covered={covered} primary={!quiet} notes={extras} />
  if (lead === 'alike') return <ScreensScoreAnyway {...scoreProps} keys={alike} line primary={!quiet} notes={extras} />
  if (lead === 'launch' && launch) {
    return (
      <div data-tone="warn" className="notice flex flex-col gap-1" role="status" data-testid="screens-launch-only">
        <p className="text-sm font-medium text-fg">{launch.line}</p>
        <p className="text-sm text-fg-secondary">
          {launch.next}{' '}
          <a href={LAUNCH_ONLY_DOCS} target="_blank" rel="noreferrer" className="font-medium text-brand underline">
            Show the steps
          </a>
        </p>
      </div>
    )
  }
  if (lead === 'early' && early) {
    return (
      <div data-tone="warn" className="notice flex flex-col gap-1" role="status" data-testid="screens-stopped-early">
        <p className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm text-fg">
          <span className="font-medium" title={early.detail}>
            {early.line}
          </span>
          <Btn kind="run" glyph="refresh" size="sm" variant={quiet ? 'ghost' : 'primary'} onClick={onCheckAgain} data-testid="screens-stopped-early-again">
            {againLabel}
          </Btn>
        </p>
        {mutedLine([extras])}
      </div>
    )
  }
  const detail = [
    moved && again ? again.line : null,
    again?.scoresNote ?? null,
    moved ? `Mushi Mushi last heard from your app there on ${screensDate(moved.lastSeenTo)}, and at the old address on ${screensDate(moved.lastSeenFrom)}.` : null,
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <div data-tone="warn" className="notice flex flex-col gap-1" role="status" data-testid="screens-stale">
      <p className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm text-fg">
        <span className="font-medium">{moved ? `This check looked at ${plainAddress(moved.from)}. Your app runs at ${plainAddress(moved.to)} now.` : again!.line}</span>
        <Btn kind="run" glyph="refresh" size="sm" variant={quiet ? 'ghost' : 'primary'} onClick={() => (moved ? onCheckMoved(moved.to) : onCheckAgain())} data-testid="screens-check-again">
          {moved ? `Check ${plainAddress(moved.to)}` : againLabel}
        </Btn>
      </p>
      {mutedLine([detail ? `${detail} ` : null, extras])}
    </div>
  )
}

/** Muted text under the one line. Renders nothing when every part is empty. */
function mutedLine(parts: ReactNode[]) {
  const present = parts.filter((p) => p != null && p !== false && p !== '')
  if (!present.length) return null
  return <p className="text-sm text-fg-secondary">{present}</p>
}
