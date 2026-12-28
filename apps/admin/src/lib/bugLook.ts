/**
 * FILE: apps/admin/src/lib/bugLook.ts
 * PURPOSE: The one word and the one picture for where a bug is (ADR 0169). The Bugs row, the open bug, its page
 *          and its phone card all ask `bugLook`, so a bug never says "Likely cause" in one place and "Not
 *          checked" in the next.
 *
 *          The server's state wins: a fix that is written, a question for you, a live fix. Only a bug that
 *          waits with no fix is told apart by its cause (`causeOf`), from fields both answers carry: the list
 *          sends the second read as flat fields, the bug itself as an object.
 */

import type { BugState } from './bugState'
import { CONFIRMED_WORD, LIVE_WORD } from './doneWords'
import { LOW_CONFIDENCE } from './reportDiagnosisModel'
import { isCodeAudit, type ReportSourceInput } from './reportSourceKind'

export type BugPlace = 'new' | 'no_cause' | 'weak' | 'likely' | 'check' | 'you' | 'fixing' | 'failed' | 'review' | 'merged' | 'live' | 'confirmed' | 'closed'

export interface BugLook {
  place: BugPlace
  word: string
  /** The next move is yours. */
  mine: boolean
}

export interface BugLookInput extends ReportSourceInput {
  status: string
  bug_state?: Pick<BugState, 'state' | 'label'> | null
  /** The list's flat fields of the second read. */
  stage2_model?: string | null
  stage2_category?: string | null
  stage2_confidence?: number | string | null
  /** The bug's own answer. */
  stage2_analysis?: object | null
  confidence?: number | null
}

/** Checks whose finding is its own cause: it names the package, the table or the setting. No model reads these. */
const NAMES_ITS_CAUSE: ReadonlySet<string> = new Set(['library_modernizer', 'security_advisory', 'security_scan', 'security_check', 'native_config', 'sdk_health'])

export type BugCauseWord = 'none' | 'weak' | 'likely' | 'check'

/**
 * How well the cause is known. The second read always names one, so its presence is the test, never the
 * confidence alone: a first read is often sure of the severity and knows no cause.
 */
export function causeOf(row: Omit<BugLookInput, 'status' | 'bug_state'>): BugCauseWord {
  if (row.stage2_analysis || row.stage2_model || row.stage2_category || row.stage2_confidence != null) {
    return row.confidence != null && row.confidence < LOW_CONFIDENCE ? 'weak' : 'likely'
  }
  // An audit read the code: its report names the file, the line and the change.
  return (row.source && NAMES_ITS_CAUSE.has(row.source)) || isCodeAudit(row) ? 'check' : 'none'
}

/** The place an audit's finding names ("app/chat.tsx:575"), or null. */
export function auditPlace(report: ReportSourceInput & { description?: string | null }): string | null {
  if (!isCodeAudit(report)) return null
  const said = /(?:^|\s)Where:\s*([^\s:]+\.\w+(?::\d+)?)/i.exec(report.description ?? '')?.[1]
  const file = (report.custom_metadata as { file?: unknown } | null | undefined)?.file
  return said ?? (typeof file === 'string' && file ? file : null)
}

const CAUSE_LOOK: Readonly<Record<BugCauseWord, BugLook>> = {
  none: { place: 'no_cause', word: 'No cause yet', mine: false },
  weak: { place: 'weak', word: 'Weak clue', mine: false },
  likely: { place: 'likely', word: 'Likely cause', mine: false },
  check: { place: 'check', word: 'From a check', mine: false },
}

/** For a server that sends no state. */
const PLACE_OF_STATUS: Readonly<Record<string, BugPlace>> = {
  new: 'new', submitted: 'new', pending: 'new', queued: 'new',
  dispatched: 'fixing', fixing: 'fixing',
  fixed: 'live', resolved: 'live', completed: 'live', verified: 'confirmed', dismissed: 'closed',
}

const WORD: Readonly<Record<Exclude<BugPlace, 'no_cause' | 'weak' | 'likely' | 'check'>, string>> = {
  new: 'New',
  you: 'Your call',
  fixing: 'Being fixed',
  failed: 'Fix failed',
  review: 'Fix to review',
  merged: 'Merged',
  live: LIVE_WORD,
  confirmed: CONFIRMED_WORD,
  closed: 'Closed',
}

export function bugLook(row: BugLookInput): BugLook {
  const at = (place: keyof typeof WORD, word = WORD[place], mine = false): BugLook => ({ place, word, mine })
  const state = row.bug_state
  switch (state?.state) {
    case 'needs_you':
      return at('you', WORD.you, true)
    case 'ready_to_review':
      return at('review', WORD.review, true)
    case 'fix_failed':
      return at('failed', WORD.failed, true)
    case 'drafting':
      return at('fixing')
    case 'new':
      return at('new')
    case 'merged':
    case 'live':
    case 'closed':
      if (state.label === CONFIRMED_WORD) return at('confirmed')
      // "Shipped": the change went out in another pull request.
      if (state.state === 'merged') return at('merged', state.label || WORD.merged)
      if (state.state === 'live') return at('live')
      return at('closed', row.status === 'dismissed' ? 'Dismissed' : WORD.closed)
    case 'diagnosed':
      return CAUSE_LOOK[causeOf(row)]
    default: {
      const place = Object.hasOwn(PLACE_OF_STATUS, row.status) ? PLACE_OF_STATUS[row.status] : undefined
      if (!place) return CAUSE_LOOK[causeOf(row)]
      return at(place as keyof typeof WORD, row.status === 'dismissed' ? 'Dismissed' : undefined)
    }
  }
}

const DAY = 86_400_000

/** How old a bug is in four steps: today, this week, this month, longer. Null for a date nobody can read. */
export function ageStep(createdAt: string | null | undefined, now = Date.now()): 1 | 2 | 3 | 4 | null {
  const at = createdAt ? Date.parse(createdAt) : Number.NaN
  if (Number.isNaN(at)) return null
  const days = (now - at) / DAY
  return days < 1 ? 1 : days < 7 ? 2 : days < 30 ? 3 : 4
}
