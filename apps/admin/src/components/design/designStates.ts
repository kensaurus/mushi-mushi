/**
 * FILE: apps/admin/src/components/design/designStates.ts
 * PURPOSE: What each check row of the Design system page says, in the console's four status words:
 *          the drift check, the token files and the contrast pairs. A check that never ran, could not
 *          finish, is over a week old or read only part of the code is "Not checked", never a pass.
 *          Pure: no React.
 */

import { pluralizeWithCount } from '../../lib/format'
import type { DesignPlaneResponse, DevianceRun } from '../../lib/recipeTypes'
import type { StatusWordState } from '../../lib/statusWords'
import { isFormatNote } from '../recipe/recipeIssueLabels'
import { formatRatio } from './designTokens'

export interface CheckState {
  state: StatusWordState
  words: string
}

const DAY = 86_400_000
/** Older than this, a result says nothing about today's code (the server's own limit for this check). */
const STALE_DAYS = 7

/** Whole days since the scan ended, once it is too old to act on; null while it is fresh. */
export function staleDays(run: DevianceRun | null, now = Date.now()): number | null {
  const at = Date.parse(run?.completedAt ?? run?.startedAt ?? '')
  const days = Math.floor((now - at) / DAY)
  return Number.isFinite(days) && days > STALE_DAYS ? days : null
}

/** Every finding the newest scan counted (stored rows are capped; `counts` holds the true numbers). */
export function totalFindings(run: DesignPlaneResponse['deviance']['latest']): number | null {
  if (!run) return null
  const values = Object.values(run.counts ?? {}).filter((v): v is number => typeof v === 'number')
  return values.length ? values.reduce((a, b) => a + b, 0) : run.storedFindings
}

/**
 * "3 places off your design", or why there is no result. Not the score: one colour in a big app rounds to
 * 0, and "Needs you · Score 0 of 100" read as the worst mark (2027-01-02). The pane shows the score.
 */
export function driftState(run: DevianceRun | null, running: boolean, now = Date.now()): CheckState {
  if (running) return { state: 'running', words: 'Scanning your code' }
  if (!run) return { state: 'not_checked', words: 'No check has run yet' }
  if (run.status === 'error') return { state: 'not_checked', words: 'The newest check could not finish' }
  const old = staleDays(run, now)
  if (old !== null) return { state: 'not_checked', words: `The last check was ${pluralizeWithCount(old, 'day')} ago` }
  if (run.score === null) return { state: 'not_checked', words: 'Not scored' }
  const places = totalFindings(run) ?? 0
  const words = places > 0 ? `${pluralizeWithCount(places, 'place')} off your design` : 'Nothing found'
  if (run.status === 'fail') return { state: 'blocks', words }
  if (run.status === 'warn') return { state: 'needs_you', words }
  return run.truncated ? { state: 'not_checked', words: `${words} in the part that was read` } : { state: 'ok', words }
}

/** The files the tokens are read from: what is wrong in them, or why they could not be read. */
export function tokenFilesState(design: Pick<DesignPlaneResponse, 'state' | 'issues' | 'snapshot'>): CheckState {
  const problems = design.issues.filter((i) => !isFormatNote(i))
  const notes = design.issues.length - problems.length
  if (design.state === 'not_connected') return { state: 'not_checked', words: 'They cannot be read now' }
  if (problems.length > 0) return { state: problems.some((i) => i.severity === 'error') ? 'blocks' : 'needs_you', words: `${problems.length} to fix` }
  if (!design.snapshot) return { state: 'not_checked', words: 'Not read yet' }
  return { state: 'ok', words: notes > 0 ? pluralizeWithCount(notes, 'format note') : 'Nothing to fix' }
}

/** The declared colour pairs: how many can be read, and the worst one. */
export function contrastState(pairs: DesignPlaneResponse['contrast']): CheckState {
  if (pairs.length === 0) return { state: 'not_checked', words: 'No pairs declared' }
  const failing = pairs.filter((p) => p.pass === false)
  const passing = pairs.filter((p) => p.pass === true).length
  if (failing.length > 0) {
    const lowest = Math.min(...failing.map((p) => p.ratio ?? Infinity))
    return { state: 'needs_you', words: `${failing.length} of ${pairs.length} too low${Number.isFinite(lowest) ? `, lowest ${formatRatio(lowest)}` : ''}` }
  }
  if (passing < pairs.length) return { state: 'not_checked', words: `${pairs.length - passing} of ${pairs.length} could not be judged` }
  return { state: 'ok', words: `All ${pairs.length} pass` }
}

/**
 * The server's own reason, when it says why the token files cannot be read. It is written for the App
 * blueprint, whose Refresh button this page does not have.
 */
export function readProblem(design: Pick<DesignPlaneResponse, 'state' | 'reason'>): string | null {
  if (design.state !== 'not_connected') return null
  return design.reason.replace(/\s*Press Refresh[^.]*\./, '').trim() || null
}
