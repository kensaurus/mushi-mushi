/**
 * FILE: apps/admin/src/components/report-detail/BugStateBar.tsx
 * PURPOSE: Under the bug's title: how far it is (the steps of the panel beside the list), one plain
 *          sentence, and ONE main button (ADR 0075 §4). State, sentence and button come from the server
 *          (`bug_state`, `_shared/bug-state.ts`). The state is a chip only when the steps do not say it.
 *
 * REGRESSION (2026-11-30, live bug page): one report read "Failed at Fix",
 * "Not started" and "CI NOT STARTED" at once. The chips that could disagree
 * with this bar are gone or folded below it.
 *
 * The server says what the action is; this bar only adapts it to what the
 * page knows right now:
 *   - `fix` copies the fix prompt (ADR 0069: the prompt is the main path;
 *     ADR 0075 §5: diagnose only by default). Sending it to an agent stays
 *     the triage bar's secondary Dispatch. With no stack trace or file to
 *     change, the button points at the evidence instead and the line keeps
 *     the server's first sentence, then says why;
 *   - `retry` goes through the page's dispatch gate (`onDispatch`,
 *     useConfirmedDispatch: confirm, preflight, repo choice, open-PR check);
 *   - while this page's own dispatch is running, the bar says Drafting;
 *   - in-page targets scroll to their section, or to the evidence when that
 *     section is not on the page;
 *   - `promote` (a machine guess, ADR 0075 §7) promotes it to a bug
 *     (`onPromote`, POST /v1/admin/reports/:id/promote).
 *   - the chip is the bug's one status as one sentence (North Star R3/G2, the owner's spec
 *     2026-12-14): the state's words, then what happened to its fix PR, "Diagnosed · fix PR #1442
 *     closed, not merged" (statusSentence.ts, from the page's `prClause`);
 *   - a failed fix (ADR 0131 N3/N4, live walk 2026-12-08): the server's line says the reason in
 *     plain words; "See the details" opens the closed Details with the full output. When the repo's
 *     own check refused other bugs' fixes too (`repo_check`), the main button opens that check and
 *     Retry stays beside it as the second control.
 */

import { useLayoutEffect, useState, type ReactNode, type ComponentProps } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { Btn, btnClassName } from '../ui'
import { IconCopy } from '../icons'
import { OPEN_BUG_FOOT_ID, type BugDecision } from '../../lib/bugPane'
import { usePhone } from '../../lib/phone'
import { AgentVerdictChoices } from '../fixes/AgentVerdictChoices'
import { BugStateBadge } from '../fixes/BugStateBadge'
import { CloseAsFixedButton } from './CloseAsFixedButton'
import { ReopenButton } from './ReopenButton'
import { agentSaysFixed, sentryQuietClose } from '../../lib/fixQueue'
import { agentQuestion, bugStateLabel, bugStepStatus, bugActionWords, connectKeyHref, stepsSayIt, reopenedHistoryLine, type BugState } from '../../lib/bugState'
import { NO_CODE_LOCATION_REASON } from '../../lib/reportCodeLocation'
import { consoleDate } from '../../lib/format'
import { statusSentence } from '../../lib/statusSentence'
import { StatusStepper } from '../reports/StatusStepper'
import { StopFixButton, type StopTarget } from './StopFixButton'
import { AgentQuestion, agentQuestionParts, RepeatedAnswer, repeatedAnswerText } from '../fixes/AgentQuestion'
import { BUG_VIEWER_LINE, type FixGate } from '../../lib/fixGate'

interface Props {
  bugState: BugState
  /** The page's gated dispatch (useConfirmedDispatch.request). */
  onDispatch: () => void
  /** The report's stored status: draws the steps, with the state's own (bugStepStatus). */
  status?: string
  /** This report's app role (lib/fixGate): a viewer is told who can change the bug, in the place of every button that does; 'loading' shows neither. */
  fixGate?: FixGate
  /** Copy the fix prompt (useCopyFixPrompt). */
  onCopyPrompt: () => void
  /** The prompt was just copied. */
  copied?: boolean
  /** A dispatch from this page is queueing or running. */
  dispatchBusy: boolean
  /** Why Dispatch cannot run right now (the gate's reason), if it cannot. */
  dispatchBlockedReason?: string | null
  /** Autofix opens a PR, so it needs GitHub (ADR 0069). */
  githubConnected: boolean
  /** The page shows the open PR's review bar (#report-fix-actions: checks, Merge). */
  hasFixActions?: boolean
  /** An automatic fix may be started for this bug (bug_state.fix_offered). */
  fixOffered?: boolean
  /** The report has a stack trace, file or failed request an agent can act on. */
  hasCodeLocation?: boolean
  /** The cause has low confidence (bugCause.unsure): the line then asks to check it first, never that a fix can go. */
  unsure?: boolean
  /** Promote this machine guess to a bug (usePromoteSignal). */
  onPromote?: () => void
  /** A promote from this page is running. */
  promoteBusy?: boolean
  /**
   * The coding agent answered instead of opening a PR (`agent_verdict`): the
   * Queue row's three decision buttons sit here too (R19), for this report.
   */
  /** source: a security finding's verdict menu also offers "Accept the risk" (F14), as the page menu does. */
  decide?: { reportId: string; projectId: string | null; onDone: () => void; source?: string | null; hasReporter?: boolean }
  /** The server took a decision made here. True: the phone goes on to the next bug, so nothing is said or read again. */
  onDecided?: (decision: Pick<BugDecision, 'kind' | 'line' | 'dispatchId'>) => boolean
  /** On a phone, for a pull request that can be merged now: Merge and Ask for changes, at the foot instead of further down the page. */
  mergeAtFoot?: ReactNode
  /**
   * The bug is closed: Reopen is its one button (R18). Reopening tells the reporter, so it asks first.
   * The optional reason is kept as a team note with the reopen, never sent to the reporter.
   */
  onReopen?: (reason?: string) => void
  /** A fix nobody confirmed (fixes/TriedIt): the question, and the button that says it works, beside Reopen. */
  tried?: { line: string; button: ReactNode } | null
  /** The run a coding agent has on this bug now (StopFixButton stopTargetOf); null when none. */
  stop?: { target: StopTarget; onDone: () => void } | null
  /** Why it broke and what fixes it, between the bug's way and its next step. */
  heart?: ReactNode
  /** When each step of its way was reached. */
  when?: ComponentProps<typeof StatusStepper>['when']
  /** What happened to the bug's fix PR ("fix PR #1442 closed, not merged", fixPrClause); null without one. */
  prClause?: string | null
  /** A pull request merged and did not close this bug: why (notInMergeReason). The bar then offers to close it as fixed. */
  notInMerge?: string | null
}

/** Main actions that send a change, or need one to be of use: the server refuses a viewer all of them. */
const CHANGES: ReadonlySet<BugState['action']['kind']> = new Set(['fix', 'retry', 'promote', 'link_shipped', 'connect_key'])

/** On a phone, "Not a code bug" stands at the foot in these. The other states wait for a merge, for an agent, or for nobody. */
const OPEN_STATES: ReadonlySet<BugState['state']> = new Set(['new', 'diagnosed', 'needs_you', 'fix_failed'])
/** Their own second button is a close already, or the pull request decides. */
const CLOSES_ITSELF: ReadonlySet<BugState['action']['kind']> = new Set(['link_shipped', 'review_pr', 'promote'])

const EVIDENCE_ID = 'report-why-fold'
/** The closed "Details" under the fix (RecommendationDetails): the failed run's whole output. */
const DETAILS_ID = 'report-next-step'

const NO_CODE_LINE = `${NO_CODE_LOCATION_REASON} If it is config, an outage or expected behaviour, close it with Not a code bug below.`

/** "PR #9 was closed without merging." from the server's line. */
function firstSentence(line: string): string {
  const m = /^.*?[.!?](?=\s|$)/.exec(line.trim())
  return m ? m[0] : line.trim()
}

/**
 * The server's line without its first sentence when that sentence names the PR the status sentence
 * already names ("PR #1442 was closed without merging." beside "Diagnosed · fix PR #1442 closed, not
 * merged"): the fact stays on the bar once. A line that is only that sentence is kept.
 */
function withoutPrSentence(line: string, sentence: string, clause: string | null): string {
  // Every PR the clause names counts: "fix PR #28 closed, folded into #30 (merged)" beside "The fix
  // shipped in PR #30 and is running in production." said #30 twice (text walls round 3).
  const prs = clause ? [...clause.matchAll(/#(\d+)/g)].map((m) => m[1]!) : []
  if (!prs.some((pr) => new RegExp(`#${pr}(?!\\d)`).test(sentence))) return line
  const rest = line.trim().slice(firstSentence(line).length).trim()
  return rest || line
}

const FOUND = 'Mushi Mushi found the likely cause.'
/** "Why it broke · low confidence" and a line that says how to start the fix contradict each other. */
function likelyCauseLine(line: string, unsure: boolean): string {
  if (!unsure || !line.startsWith(FOUND)) return line
  // What follows the two sentences (why no fix was drafted) stays.
  const rest = line.slice(FOUND.length).trim()
  return ['This is the likely cause. Check it before you start a fix.', rest.slice(firstSentence(rest).length).trim()].filter(Boolean).join(' ')
}

/** Scroll to a section of the page (a closed <details> opens first); the evidence when it is missing. */
function jumpTo(id: string) {
  if (typeof document === 'undefined') return
  const el = document.getElementById(id) ?? document.getElementById(EVIDENCE_ID)
  if (!el) return
  if (el instanceof HTMLDetailsElement) el.open = true
  el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

export function BugStateBar(props: Props) {
  const { bugState, dispatchBusy, hasCodeLocation = true, fixGate = 'can' } = props
  const may = fixGate === 'can'
  const live = dispatchBusy && bugState.state !== 'ready_to_review'
  const noCode = !live && bugState.action.kind === 'fix' && !hasCodeLocation
  const baseLabel = bugStateLabel(bugState)
  const label = live ? 'Drafting' : statusSentence(baseLabel, props.prClause ?? null, { drafting: bugState.state === 'drafting', reopenedPr: bugState.reopened?.pr_number })
  // The clause the chip shows, if any: the line then drops its own sentence about the same PR.
  const shownClause = !live && label !== baseLabel ? props.prClause ?? null : null
  // The server's line always leads (2026-12-01): swapping the whole line for
  // the no-code reason hid "PR #1613 was closed without merging" behind "a
  // fix agent can't act on it", under a card that called the same PR ready.
  // With nothing to change, its first sentence stays and the reason follows
  // instead of the server's "Copy the fix prompt" advice.
  const serverLine = likelyCauseLine(withoutPrSentence(bugState.line, firstSentence(bugState.line), shownClause), Boolean(props.unsure))
  const line = live
    ? 'A coding agent is writing a fix. This usually takes a few minutes.'
    : noCode
      ? serverLine === bugState.line ? `${firstSentence(bugState.line)} ${NO_CODE_LINE}` : NO_CODE_LINE
      : serverLine
  const verdict = !live && bugState.agent_verdict && props.decide ? props.decide : null
  const reason = verdict && bugState.agent_reason && !line.includes(bugState.agent_reason) ? bugState.agent_reason : null

  const step = props.status == null ? null : bugStepStatus(live ? { ...bugState, state: 'drafting' } : bugState, props.status)
  const chip = step == null || !stepsSayIt(live ? { ...bugState, state: 'drafting', label } : bugState, label)
  const decides = !live && !verdict
  const phone = usePhone()
  // On a phone the fix leads, because nobody pastes a prompt there; the prompt keeps a full row of its own under
  // it (ADR 0069). Where no fix can start, the prompt leads as everywhere else. "Fix it" asks before it starts.
  const fixLeads = phone && may && decides && !noCode && bugState.action.kind === 'fix' && Boolean(props.fixOffered) && props.githubConnected && !props.dispatchBlockedReason
  const closed = (line: string) => {
    if (props.onDecided?.({ kind: 'closed', line })) return true
    props.decide?.onDone()
  }
  // On a phone "Not a code bug" stands beside the first step while the bug waits for a decision; on a wide
  // screen it is in the triage row and in the bug's menu.
  const notABug = phone && may && decides && props.decide && !props.onReopen && !bugState.close_offered && OPEN_STATES.has(bugState.state) && !CLOSES_ITSELF.has(bugState.action.kind)
  // The first choice is the one the Fixes list has for this bug.
  const choices = (wide: boolean) => verdict ? (
    <AgentVerdictChoices reportId={verdict.reportId} projectId={verdict.projectId} verdict={bugState.agent_verdict!} onDone={verdict.onDone} onDecided={props.onDecided} wide={wide} saysFixed={agentSaysFixed(bugState)} quietClose={sentryQuietClose(bugState)} checkCommit question={agentQuestion(bugState)} source={verdict.source ?? null} />
  ) : null
  return (
    <section
      className="flex min-w-0 flex-col gap-2.5"
      aria-label="Bug status"
      data-testid="bug-state-bar"
      data-state={live ? 'drafting' : bugState.state}
    >
      {step == null ? null : <StatusStepper status={step} state={live ? null : bugState} when={props.when} />}
      {props.heart}
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
        {chip ? (
          <BugStateBadge state={live ? 'drafting' : bugState.state} label={label} className="shrink-0 font-semibold" data-testid="bug-state-chip" />
        ) : null}
        {!live && !noCode && agentQuestionParts(bugState) ? (
          <span className="min-w-0 basis-64 grow" data-testid="bug-state-line">
            <AgentQuestion {...agentQuestionParts(bugState)!} fullLine={line} />
          </span>
        ) : (
          <p className="min-w-0 basis-64 grow text-sm text-fg-secondary text-pretty" data-testid="bug-state-line">
            {!live && !noCode && repeatedAnswerText(bugState) ? <RepeatedAnswer text={repeatedAnswerText(bugState)!} fullLine={line} /> : line}
          </p>
        )}
      </div>
      {/* Who can, once, for every button a viewer does not get; the decision below says it itself. */}
      {fixGate === 'viewer' && !verdict ? (
        <p className="text-sm text-fg-secondary" data-testid="bug-state-viewer">{BUG_VIEWER_LINE}</p>
      ) : null}
      {props.tried && may && decides ? <p className="text-base leading-snug text-fg">{props.tried.line}</p> : null}
      <BugActions>
        {!decides ? null : props.onReopen && bugState.action.kind === 'none' ? (
          may ? <>{props.tried?.button}<ReopenButton onReopen={props.onReopen} /></> : null
        ) : may || noCode || !CHANGES.has(bugState.action.kind) ? (
          <MainAction {...props} noCode={noCode} fixLeads={fixLeads} />
        ) : null}
        {decides && may && bugState.state === 'fix_failed' && bugState.repo_check ? <RetrySecond {...props} /> : null}
        {notABug ? <CloseAsFixedButton reportId={props.decide!.reportId} kind="not_a_bug" hasReporter={props.decide!.hasReporter} onDone={closed} className="phone:min-h-11" /> : null}
        {props.stop && may ? <StopFixButton {...props.stop} /> : null}
        {/* The line says "or close the bug" (its PR closed unmerged): that close sits beside the main button (P-SBC2). */}
        {may && decides && bugState.close_offered && props.decide ? <CloseAsFixedButton reportId={props.decide.reportId} onDone={closed} className="phone:min-h-11" /> : null}
        {/* A batch merged without this fix's lines: a reworked fix may be in it all the same, so a person can say so. */}
        {may && decides && !props.notInMerge && bugState.action.kind === 'link_shipped' && props.decide ? <CloseAsFixedButton reportId={props.decide.reportId} kind="fixed" onDone={closed} className="phone:min-h-11" /> : null}
        {fixLeads ? (
          <Btn kind="open" glyph="none" size="md" variant="ghost" className="min-h-11 basis-full" onClick={props.onCopyPrompt} data-testid="bug-state-action">
            <IconCopy size={14} />
            {props.copied ? 'Copied' : bugState.action.label}
          </Btn>
        ) : null}
      </BugActions>
      {decides && bugState.state === 'fix_failed' ? <FailedNotes bugState={bugState} /> : null}
      {/* The earlier fix as history, never as the bug's state (review r3 P1-1: "Live since 7 Dec" on a reopened bug). */}
      {bugState.reopened ? (
        <span className="text-2xs text-fg-muted" data-testid="bug-state-reopened-history">
          {reopenedHistoryLine(bugState.reopened)}
        </span>
      ) : null}
      {/* An agent's answer to "Ask for changes" longer than the line: the whole of it, on request (live test run 3). */}
      {!live && bugState.answer ? <AgentAnswer text={bugState.answer} /> : null}
      {decides && props.notInMerge && props.decide ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-secondary" data-testid="bug-state-not-in-merge">
          <span className="min-w-0 wrap-anywhere">{props.notInMerge}</span>
          {may ? <CloseAsFixedButton reportId={props.decide.reportId} kind="fixed" onDone={closed} /> : null}
        </div>
      ) : null}
      {verdict ? (
        // "Your decision" carries the decision itself, the same three buttons as the Queue row (R19),
        // with the agent's reason quoted when the line above does not already quote it.
        <div className="space-y-2" data-testid="bug-state-decide">
          {reason ? (
            <blockquote className="border-l-2 border-edge pl-2 text-xs text-fg-secondary" data-testid="bug-state-agent-reason">
              The coding agent: “{reason}”
            </blockquote>
          ) : null}
          {bugState.sentry_quiet ? (
            <p className="text-sm text-fg-secondary" data-testid="bug-state-sentry-quiet">
              {bugState.sentry_quiet.state === 'resolved' ? 'Resolved' : 'Archived'} in Sentry on {consoleDate(bugState.sentry_quiet.since)}, and not seen there since.
            </p>
          ) : null}
          {phone && may ? <BugActions>{choices(true)}</BugActions> : choices(false)}
        </div>
      ) : null}
    </section>
  )
}

/** The bug's buttons: under its state, and on a phone at the foot of the screen (OpenBugPane), where the thumb is. */
function BugActions({ children }: { children: ReactNode }) {
  const phone = usePhone()
  const [foot, setFoot] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => setFoot(phone ? document.getElementById(OPEN_BUG_FOOT_ID) : null), [phone])
  const row = <div className="flex min-w-0 flex-wrap items-center gap-2 empty:hidden">{children}</div>
  return foot ? createPortal(row, foot) : row
}

/** A repo check that blocks every fix (ADR 0131 N3/N4) leads; Retry stays as the second control. */
function RetrySecond({ onDispatch, githubConnected, dispatchBlockedReason }: Props) {
  return (
    // The red Fix kind, tinted. `intent` would fill it beside the main button (ADR 0130 §7).
    <Btn
      size="md"
      className="shrink-0"
      kind="fix"
      variant="ghost"
      onClick={onDispatch}
      disabled={!githubConnected || Boolean(dispatchBlockedReason)}
      title={dispatchBlockedReason ?? (githubConnected ? 'It stops the same way until the check passes in your repo.' : 'Connect GitHub so Mushi Mushi can open a pull request.')}
      data-testid="bug-state-retry-secondary"
    >
      Retry
    </Btn>
  )
}

/** Under a failed fix's buttons: since when the repo's check stops fixes, and the way to the full output. */
function FailedNotes({ bugState }: { bugState: BugState }) {
  const since = bugState.repo_check?.since
  if (!since && bugState.action.kind === 'triage') return null
  return (
    <span className="flex flex-wrap items-center gap-x-3 text-2xs text-fg-muted">
      {since ? <span data-testid="bug-state-repo-check-since">Stopping fixes since {consoleDate(since)} or earlier.</span> : null}
      {bugState.action.kind === 'triage' ? null : (
        <Btn kind="quiet" size="sm" variant="link" onClick={() => jumpTo(DETAILS_ID)} data-testid="bug-state-see-details">
          See the details
        </Btn>
      )}
    </span>
  )
}

/** The agent's whole answer, closed until asked for: the line above already says the gist. */
function AgentAnswer({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="space-y-1">
      <Btn kind="quiet" size="sm" variant="link" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="bug-state-answer-toggle">
        {open ? 'Hide the answer' : "Read the agent's whole answer"}
      </Btn>
      {open ? (
        <blockquote className="whitespace-pre-line border-l-2 border-edge pl-2 text-xs text-fg-secondary" data-testid="bug-state-answer">
          {text}
        </blockquote>
      ) : null}
    </div>
  )
}

/** The one main button fills its row in a narrow pane, and stops growing in a wide one. */
const WIDE = 'min-w-0 flex-1 basis-48 @xl:max-w-sm phone:min-h-11 phone:max-w-none phone:basis-32'

/**
 * The page's next step, black, as in the panel beside the list (ADR 0147 §7): it opens, copies or jumps,
 * and starts nothing. A button that does start something keeps its own colour (ADR 0130).
 */
function NextStep({ onClick, href, to, children }: { onClick?: () => void; href?: string; to?: string; children: ReactNode }) {
  const look = { className: btnClassName({ variant: 'primary', size: 'md', className: WIDE }), 'data-button-strength': 'main', 'data-testid': 'bug-state-action' }
  if (to) return <Link to={to} {...look}>{children}</Link>
  if (href) return <a href={href} target="_blank" rel="noopener noreferrer" {...look}>{children}</a>
  return <button type="button" onClick={onClick} {...look}>{children}</button>
}

function MainAction({
  bugState,
  onDispatch,
  onCopyPrompt,
  copied = false,
  dispatchBlockedReason,
  githubConnected,
  hasFixActions = false,
  noCode,
  fixLeads,
  onPromote,
  promoteBusy = false,
  mergeAtFoot,
}: Props & { noCode: boolean; fixLeads: boolean }) {
  const { action } = bugState
  const phone = usePhone()
  const common = { size: 'md' as const, className: WIDE, 'data-testid': 'bug-state-action' }
  switch (action.kind) {
    case 'fix':
      if (noCode) {
        return (
          <NextStep onClick={() => jumpTo(EVIDENCE_ID)}>Check the evidence</NextStep>
        )
      }
      if (fixLeads) return <Btn {...common} intent="fix" onClick={onDispatch} data-testid="bug-state-fix-it">Fix it</Btn>
      return (
        <NextStep onClick={onCopyPrompt}>
          <IconCopy size={14} />
          {copied ? 'Copied' : action.label}
        </NextStep>
      )
    case 'retry':
      return (
        <Btn
          {...common}
          intent="fix"
          onClick={onDispatch}
          disabled={!githubConnected || Boolean(dispatchBlockedReason)}
          title={dispatchBlockedReason ?? (githubConnected ? undefined : 'Connect GitHub so Mushi Mushi can open a pull request.')}
        >
          {bugActionWords(action)}
        </Btn>
      )
    case 'review_pr':
      if (phone && mergeAtFoot) return <>{mergeAtFoot}</>
      // The review bar on this page has the checks and Merge; GitHub is one more click from there.
      if (hasFixActions) {
        return <NextStep onClick={() => jumpTo('report-fix-actions')}>{action.label}</NextStep>
      }
      return action.url ? (
        <NextStep href={action.url}>{action.label} ↗</NextStep>
      ) : null
    case 'connect_key':
      return (
        <NextStep to={connectKeyHref(action.provider)}>{action.label}</NextStep>
      )
    case 'triage':
      return (
        <NextStep onClick={() => jumpTo(bugState.state === 'diagnosed' ? EVIDENCE_ID : 'report-next-step')}>{action.label}</NextStep>
      )
    case 'link_shipped':
      // The batch merged without this fix's lines (R11): the "Shipped in PR #" form (ReportShippedIn).
      return (
        <Btn {...common} intent="triage" onClick={() => jumpTo('report-shipped-in')}>
          {action.label}
        </Btn>
      )
    case 'promote':
      return onPromote ? (
        <Btn {...common} intent="triage" loading={promoteBusy} onClick={onPromote}>
          {action.label}
        </Btn>
      ) : null
    case 'retry_diagnosis':
      return (
        <NextStep onClick={() => jumpTo('report-pipeline')}>{action.label}</NextStep>
      )
    default:
      return null
  }
}
