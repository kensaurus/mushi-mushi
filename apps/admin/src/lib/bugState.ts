/**
 * FILE: apps/admin/src/lib/bugState.ts
 * PURPOSE: The console's view of a bug's one status (ADR 0075 §4). The server
 *          computes it (`packages/server/supabase/functions/_shared/bug-state.ts`)
 *          and returns it as `bug_state` on GET /v1/admin/reports and
 *          GET /v1/admin/reports/:id. Nothing here derives a state: this file
 *          only types the field and picks a chip colour for each state.
 */

import { CONFIRMED_WORD } from './doneWords'
import type { WayStep } from './bugWay'
import { CHIP_TONE } from './chipTone'

type BugStateName =
  | 'new'
  | 'diagnosed'
  | 'needs_you'
  | 'drafting'
  | 'ready_to_review'
  | 'fix_failed'
  | 'merged'
  | 'live'
  | 'closed'

type BugActionKind = 'fix' | 'retry' | 'review_pr' | 'triage' | 'retry_diagnosis' | 'connect_key' | 'promote' | 'link_shipped' | 'none'

interface BugAction {
  kind: BugActionKind
  label: string
  url?: string | null
  provider?: 'openai' | 'anthropic' | 'cursor' | 'github'
}

export interface BugState {
  state: BugStateName
  label: string
  line: string
  action: BugAction
  fix_offered: boolean
  /** When it does not: why, in one sentence (ADR 0134). Never a number. */
  fix_offer_reason?: string
  /** An agent's whole answer to "Ask for changes" when `line` had to be shortened (bug page, on request). */
  answer?: string
  /** The coding agent's own answer (needs_human, already_fixed, …): the queue row offers the decision inline. */
  agent_verdict?: string
  /** `live`: when the first production deploy containing the fix ran (ISO), from fix-live.ts. */
  live_since?: string
  /**
   * `merged`, and no deploy is waited for (server live-observation.ts noGoLiveReason): the app has no live
   * site, the fix is older than the go-live dates, or 30 days of looking found no deploy with it.
   */
  no_go_live?: 'no_site' | 'not_recorded' | 'gave_up'
  /** The agent's reason in one sentence, quoted beside the decision on the bug page (R19). */
  agent_reason?: string | null
  /** The agent gave the same answer twice in a row, so Mushi Mushi stopped retrying (server repeated-verdict.ts). */
  agent_repeated?: boolean
  /** Its fix PR closed unmerged: the bar offers "Close as fixed" beside its main button (P-SBC2). */
  close_offered?: boolean
  /**
   * Fixes queue and bug page (server fix-queue.ts withSentryQuiet, F8): the agent answered without a PR, and
   * every linked Sentry issue is archived (or resolved) and has not been seen since. The close leads.
   */
  sentry_quiet?: { state: 'archived' | 'resolved'; since: string } | null
  /**
   * ADR 0131 N3/N4: the repo's own git hook check refused this fix and other bugs' fixes too
   * (server repo-hook-check.ts). The bar keeps Try again as a second control; the Fixes queue
   * groups the rows that share `checks`. `since` is the earliest refusal in the last 14 days (ISO).
   */
  repo_check?: RepoCheckBlock
  /**
   * The bug came back after its fix shipped (server bug-state.ts, review r3 P1-1): the earlier fix
   * as history. Never on Live, Merged or Closed.
   */
  reopened?: { pr_number: number | null; shipped_at: string | null; reopened_at: string | null; line: string }
}

interface RepoCheckBlock {
  checks: string[]
  others: number
  since: string
}

/**
 * The chip's words: "Live since 22 Nov" in the viewer's own day once a deploy
 * proved the fix live (re-check 2026-12-01 night, R10: a fix shipped on 22 Nov
 * still said "not seen in production" on 1 Dec), else the server's label.
 */
export function bugStateLabel(state: Pick<BugState, 'state' | 'label' | 'live_since'>, timeZone?: string): string {
  // A Confirmed chip (E4, ADR 0139) keeps its word: "Live since" is the chip below E4.
  if (state.state !== 'live' || !state.live_since || state.label !== 'Live') return state.label
  const d = new Date(state.live_since)
  if (Number.isNaN(d.getTime())) return state.label
  return `Live since ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone })}`
}

/**
 * The earlier fix as history, in the viewer's own day: "Shipped in #1418 on 7 Dec, then reopened."
 * The server's `line` (no date) when the ship time is unknown.
 */
export function reopenedHistoryLine(reopened: NonNullable<BugState['reopened']>, timeZone?: string): string {
  const d = reopened.shipped_at ? new Date(reopened.shipped_at) : null
  if (!d || Number.isNaN(d.getTime())) return reopened.line
  const day = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone })
  return reopened.pr_number != null ? `Shipped in #${reopened.pr_number} on ${day}, then reopened.` : `Its fix shipped on ${day}, then the bug was reopened.`
}

const CLOSED_STATUSES: ReadonlySet<string> = new Set(['fixed', 'verified', 'resolved', 'dismissed'])

/**
 * A closed bug offers no fix: no "Fix it with your coding agent", no "Start a fix
 * anyway", only Reopen (re-check 2026-12-01, R18). The server's `bug_state` says
 * Closed, Merged or Live for the same statuses (`_shared/bug-state.ts`).
 */
export function reportIsClosed(status: string | null | undefined): boolean {
  return status != null && CLOSED_STATUSES.has(status)
}

/** Chip colour per state. Colour is never the only signal: the chip carries the label. */
export const BUG_STATE_TONE: Readonly<Record<BugStateName, string>> = {
  new: CHIP_TONE.neutral,
  diagnosed: CHIP_TONE.info,
  needs_you: CHIP_TONE.warn,
  drafting: CHIP_TONE.info,
  ready_to_review: CHIP_TONE.info,
  fix_failed: CHIP_TONE.danger,
  // GitHub's own colour for a merge, as on Pull requests (PR_STATE_TONE_KEY).
  merged: CHIP_TONE.accent,
  live: CHIP_TONE.ok,
  closed: CHIP_TONE.neutral,
}

/** @internal Exported for tests. The chip and line of a report only the first check read (server SORTED_LABEL / SORTED_LINE, F15). */
export const SORTED_LABEL = 'Sorted'
const SORTED_LINE = 'Mushi Mushi sorted this report but has not diagnosed its cause. Read the evidence, then copy the fix prompt into your editor or send it to a coding agent below.'

/**
 * The header's status when the page knows the cause was not diagnosed (`causeNotDiagnosed`, the
 * same answer "Why Mushi Mushi thinks this" gives): never "Diagnosed · found the likely cause"
 * above "Sorted; cause not diagnosed" (F15). The state and its action stay the server's; only the
 * words follow the fact, for a server older than its own `stage1_only` rule too.
 */
export function bugStateForPage(state: BugState, causeMissing: boolean): BugState {
  if (state.state !== 'diagnosed' || !causeMissing) return state
  const line = /found the likely cause/i.test(state.line) ? SORTED_LINE : state.line
  // A reopened bug keeps its Came back chip (review r3 P1-1); only the words follow the fact.
  const label = state.reopened ? state.label : SORTED_LABEL
  return state.label === label && line === state.line ? state : { ...state, label, line }
}

/** Where `connect_key` sends a person: AI keys live under Settings → keys, GitHub under Integrations. */
/** The words on a bug's main button. Running a failed fix again is "Retry" on every page; the server's own text says "Try again". */
export function bugActionWords(action: Pick<BugAction, 'kind' | 'label'>): string {
  return action.kind === 'retry' ? 'Retry' : action.label
}

export function connectKeyHref(provider: BugAction['provider']): string {
  return provider === 'github' ? '/integrations' : '/settings?tab=byok'
}

/**
 * The agent's question to a person, or null when it asked for nothing. The server says "needs your
 * decision" only for a real request (server agent-request.ts); its other lines hold findings.
 */
export function agentQuestion(state: Pick<BugState, 'line' | 'agent_verdict' | 'agent_reason' | 'agent_repeated'>): string | null {
  if (!state.agent_verdict || !state.agent_reason) return null
  const asked = `The coding agent needs your decision: "${state.agent_reason}"`
  return state.line === asked || (state.agent_repeated === true && state.line.startsWith(`${asked} `)) ? state.agent_reason : null
}

/**
 * The step to draw for this bug, as a stored status STATUS_TO_STEP knows; null for a closed bug, and for a
 * merged one that waits for no deploy: they are on no step. The server's state decides, so the steps never say Live for a fix that only merged, or
 * Classified while one is being written. Where the state does not say (a decision is waiting), the
 * stored status does.
 */
export function bugStepStatus(state: BugState | null | undefined, status: string): string | null {
  switch (state?.state) {
    case 'closed':
      return state.label === CONFIRMED_WORD ? 'verified' : null
    case 'new':
      return 'new'
    case 'diagnosed':
      return 'classified'
    case 'drafting':
    case 'ready_to_review':
    case 'fix_failed':
      return 'fixing'
    // Shipped, and no go-live date will come: nobody is fixing it, and nothing shows it live.
    case 'merged':
      return state.no_go_live ? null : 'fixing'
    case 'live':
      return status === 'verified' || state.label === CONFIRMED_WORD ? 'verified' : 'fixed'
    default:
      return status
  }
}

/** Every stored status on the bug's way; an unknown one reads as just received. */
const STATUS_TO_STEP: Record<string, WayStep> = {
  classified: 'classified',
  triaged: 'classified',
  grouped: 'classified',
  dispatched: 'classified',
  // It came back: classified, and waiting for a new fix.
  reopened: 'classified',
  fixing: 'fixing',
  fixed: 'live',
  resolved: 'live',
  completed: 'live',
  verified: 'confirmed',
}

export interface BugOnItsWay {
  step: WayStep
  /** What stops it there: a fix run that failed, or a decision only a person can take. */
  hold: 'failed' | 'person' | null
  /** It was live once and came back. */
  back: boolean
}

/**
 * Where the bug stands on its way (lib/bugWay.ts); null for one that was closed and nothing shows that a fix
 * shipped. The stored status "fixed" is not that proof: it read "Live" beside "fix PR closed, not merged".
 */
export function wayOfBug(state: BugState | null | undefined, status: string): BugOnItsWay | null {
  const at = bugStepStatus(state, status)
  if (at === null || at === 'dismissed') return null
  return {
    step: STATUS_TO_STEP[at] ?? 'received',
    hold: state?.state === 'fix_failed' ? 'failed' : state?.state === 'needs_you' || state?.state === 'ready_to_review' ? 'person' : null,
    back: status === 'reopened' || Boolean(state?.reopened),
  }
}

/** Whether "Fix it" stands beside the prompt in the bug page's What now (ADR 0163 §7: second on a wide screen, first on a phone). The triage row then leaves its own out. */
export function fixInHeader({ bugState, hasCodeLocation = true, fixOffered, githubConnected, blocked }: { bugState: BugState; hasCodeLocation?: boolean; fixOffered?: boolean; githubConnected: boolean; blocked: boolean }): boolean {
  return bugState.action.kind === 'fix' && hasCodeLocation && Boolean(fixOffered) && githubConnected && !blocked
}

/** The steps already say it: a chip with the same word beside them would be a second status. */
export function stepsSayIt(state: BugState, shownLabel: string): boolean {
  return (state.state === 'new' || state.state === 'diagnosed' || state.state === 'drafting') && !state.reopened && shownLabel === state.label
}

/** A merged fix below Live, in a few words: "not live yet" only while a deploy can still be found. */
export function mergedWords(state: Pick<BugState, 'no_go_live'> & { label?: string }): string {
  const word = state.label || 'Merged'
  switch (state.no_go_live) {
    case 'no_site': return `${word}, and done: no live site`
    case 'not_recorded': return `${word}, go-live date not recorded`
    case 'gave_up': return `${word}, no deploy seen with it`
    default: return `${word}, not live yet`
  }
}
