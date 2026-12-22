/**
 * FILE: apps/admin/src/components/report-detail/BugStateBar.tsx
 * PURPOSE: The bug page's one-line header (ADR 0075 §4): the bug's state as
 *          a chip, one plain sentence, and ONE main button. All three come
 *          from the server (`bug_state`, `_shared/bug-state.ts`).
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
 *     Try again stays beside it as the second control.
 */

import { useState } from 'react'
import { Btn, Badge } from '../ui'
import { ConfirmDialog } from '../ConfirmDialog'
import { Textarea } from '../ui/forms'
import { AgentVerdictChoices } from '../fixes/AgentVerdictChoices'
import { CloseAsFixedButton } from './CloseAsFixedButton'
import { agentQuestion, bugStateLabel, BUG_STATE_TONE, connectKeyHref, reopenedHistoryLine, type BugState } from '../../lib/bugState'
import { NO_CODE_LOCATION_REASON } from '../../lib/reportCodeLocation'
import { consoleDate } from '../../lib/format'
import { statusSentence } from '../../lib/statusSentence'
import { StopFixButton, type StopTarget } from './StopFixButton'
import { AgentQuestion, agentQuestionParts, RepeatedAnswer, repeatedAnswerText } from '../fixes/AgentQuestion'
import { FIX_VIEWER_LINE, type FixGate } from '../../lib/fixGate'

interface Props {
  bugState: BugState
  /** The page's gated dispatch (useConfirmedDispatch.request). */
  onDispatch: () => void
  /** This report's app role (lib/fixGate): a viewer is told who can retry; 'loading' shows neither. */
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
  /** The report has a stack trace, file or failed request an agent can act on. */
  hasCodeLocation?: boolean
  /** Promote this machine guess to a bug (usePromoteSignal). */
  onPromote?: () => void
  /** A promote from this page is running. */
  promoteBusy?: boolean
  /**
   * The coding agent answered instead of opening a PR (`agent_verdict`): the
   * Queue row's three decision buttons sit here too (R19), for this report.
   */
  /** source: a security finding's verdict menu also offers "Accept the risk" (F14), as the page menu does. */
  decide?: { reportId: string; projectId: string | null; onDone: () => void; source?: string | null }
  /**
   * The bug is closed: Reopen is its one button (R18). Reopening tells the reporter, so it asks first.
   * The optional reason is kept as a team note with the reopen, never sent to the reporter.
   */
  onReopen?: (reason?: string) => void
  /** The run a coding agent has on this bug now (StopFixButton stopTargetOf); null when none. */
  stop?: { target: StopTarget; onDone: () => void } | null
  /** What happened to the bug's fix PR ("fix PR #1442 closed, not merged", fixPrClause); null without one. */
  prClause?: string | null
  /** A pull request merged and did not close this bug: why (notInMergeReason). The bar then offers to close it as fixed. */
  notInMerge?: string | null
}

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

/** Scroll to a section of the page (a closed <details> opens first); the evidence when it is missing. */
function jumpTo(id: string) {
  if (typeof document === 'undefined') return
  const el = document.getElementById(id) ?? document.getElementById(EVIDENCE_ID)
  if (!el) return
  if (el instanceof HTMLDetailsElement) el.open = true
  el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

export function BugStateBar(props: Props) {
  const { bugState, dispatchBusy, hasCodeLocation = true } = props
  const live = dispatchBusy && bugState.state !== 'ready_to_review'
  const noCode = !live && bugState.action.kind === 'fix' && !hasCodeLocation
  const baseLabel = bugStateLabel(bugState)
  const label = live ? 'Drafting' : statusSentence(baseLabel, props.prClause ?? null, { drafting: bugState.state === 'drafting', reopenedPr: bugState.reopened?.pr_number })
  // The clause the chip shows, if any: the line then drops its own sentence about the same PR.
  const shownClause = !live && label !== baseLabel ? props.prClause ?? null : null
  const tone = BUG_STATE_TONE[live ? 'drafting' : bugState.state] ?? BUG_STATE_TONE.new
  // The server's line always leads (2026-12-01): swapping the whole line for
  // the no-code reason hid "PR #1613 was closed without merging" behind "a
  // fix agent can't act on it", under a card that called the same PR ready.
  // With nothing to change, its first sentence stays and the reason follows
  // instead of the server's "Copy the fix prompt" advice.
  const serverLine = withoutPrSentence(bugState.line, firstSentence(bugState.line), shownClause)
  const line = live
    ? 'A coding agent is writing a fix. This usually takes a few minutes.'
    : noCode
      ? serverLine === bugState.line ? `${firstSentence(bugState.line)} ${NO_CODE_LINE}` : NO_CODE_LINE
      : serverLine
  const verdict = !live && bugState.agent_verdict && props.decide ? props.decide : null
  const reason = verdict && bugState.agent_reason && !line.includes(bugState.agent_reason) ? bugState.agent_reason : null

  return (
    <section
      className="layout-section flex flex-wrap items-center gap-x-3 gap-y-2"
      aria-label="Bug status"
      data-testid="bug-state-bar"
      data-state={live ? 'drafting' : bugState.state}
    >
      <Badge
        // Below sm the mark pushes the main button to the row's end; the line takes its own row (finding 8).
        className={`inline-flex shrink-0 items-center rounded-sm px-2 py-0.5 text-xs font-semibold max-sm:mr-auto ${tone}`}
        data-testid="bug-state-chip"
      >
        {label}
      </Badge>
      {!live && !noCode && agentQuestionParts(bugState) ? (
        <span className="min-w-0 flex-1 max-sm:order-last max-sm:basis-full" data-testid="bug-state-line">
          <AgentQuestion {...agentQuestionParts(bugState)!} fullLine={line} />
        </span>
      ) : (
        <p className="min-w-0 flex-1 sm:min-w-64 text-sm text-fg-secondary text-pretty max-sm:order-last max-sm:basis-full" data-testid="bug-state-line">
          {!live && !noCode && repeatedAnswerText(bugState) ? <RepeatedAnswer text={repeatedAnswerText(bugState)!} fullLine={line} /> : line}
        </p>
      )}
      {live || verdict ? null : props.onReopen && bugState.action.kind === 'none' ? <ReopenButton onReopen={props.onReopen} /> : <MainAction {...props} noCode={noCode} />}
      {props.stop && props.fixGate !== 'viewer' && props.fixGate !== 'loading' ? <StopFixButton {...props.stop} /> : null}
      {!live && !verdict && bugState.state === 'fix_failed' ? <FailedExtras {...props} /> : null}
      {/* The earlier fix as history, never as the bug's state (review r3 P1-1: "Live since 7 Dec" on a reopened bug). */}
      {bugState.reopened ? (
        <span className="basis-full text-2xs text-fg-muted max-sm:order-last" data-testid="bug-state-reopened-history">
          {reopenedHistoryLine(bugState.reopened)}
        </span>
      ) : null}
      {/* An agent's answer to "Ask for changes" longer than the line: the whole of it, on request (live test run 3). */}
      {!live && bugState.answer ? <AgentAnswer text={bugState.answer} /> : null}
      {/* The line says "or close the bug" (its PR closed unmerged): that close sits beside the main button (P-SBC2). */}
      {!live && !verdict && bugState.close_offered && props.decide ? <CloseAsFixedButton reportId={props.decide.reportId} onDone={props.decide.onDone} /> : null}
      {/* A batch merged without this fix's lines: a reworked fix may be in it all the same, so a person can say so. */}
      {!live && !verdict && !props.notInMerge && bugState.action.kind === 'link_shipped' && props.decide ? <CloseAsFixedButton reportId={props.decide.reportId} kind="fixed" onDone={props.decide.onDone} /> : null}
      {!live && !verdict && props.notInMerge && props.decide ? (
        <div className="basis-full flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-secondary max-sm:order-last" data-testid="bug-state-not-in-merge">
          <span className="min-w-0 wrap-anywhere">{props.notInMerge}</span>
          <CloseAsFixedButton reportId={props.decide.reportId} kind="fixed" onDone={props.decide.onDone} />
        </div>
      ) : null}
      {verdict ? (
        // "Your decision" carries the decision itself, the same three buttons as the Queue row (R19),
        // with the agent's reason quoted when the line above does not already quote it.
        <div className="basis-full space-y-2 max-sm:order-last" data-testid="bug-state-decide">
          {reason ? (
            <blockquote className="border-l-2 border-edge pl-2 text-xs text-fg-secondary" data-testid="bug-state-agent-reason">
              The coding agent: “{reason}”
            </blockquote>
          ) : null}
          <AgentVerdictChoices reportId={verdict.reportId} projectId={verdict.projectId} verdict={bugState.agent_verdict!} onDone={verdict.onDone} checkCommit question={agentQuestion(bugState)} source={verdict.source ?? null} />
        </div>
      ) : null}
    </section>
  )
}

/**
 * A failed fix's quiet extras (ADR 0131 N3/N4): the way to the full output, and, when the repo's own
 * check blocks every fix, Try again as the second control and when the check first stopped a fix.
 */
function FailedExtras({ bugState, onDispatch, githubConnected, dispatchBlockedReason, fixGate = 'can' }: Props) {
  const block = bugState.repo_check
  return (
    <>
      {block && fixGate === 'can' ? (
        // The bar's second control: the red Fix kind, tinted. `intent` would fill it beside the main button (ADR 0130 §7).
        <Btn
          size="sm"
          className="shrink-0"
          kind="fix"
          variant="ghost"
          onClick={onDispatch}
          disabled={!githubConnected || Boolean(dispatchBlockedReason)}
          title={dispatchBlockedReason ?? (githubConnected ? 'It stops the same way until the check passes in your repo.' : 'Connect GitHub so Mushi Mushi can open a pull request.')}
          data-testid="bug-state-retry-secondary"
        >
          Try again
        </Btn>
      ) : null}
      <span className="basis-full flex flex-wrap items-center gap-x-3 text-2xs text-fg-muted max-sm:order-last">
        {block?.since ? <span data-testid="bug-state-repo-check-since">Stopping fixes since {consoleDate(block.since)} or earlier.</span> : null}
        {bugState.action.kind === 'triage' ? null : (
          <Btn kind="quiet" size="sm" variant="link" onClick={() => jumpTo(DETAILS_ID)} data-testid="bug-state-see-details">
            See the details
          </Btn>
        )}
      </span>
    </>
  )
}

/** In a retry button's place for a viewer (lib/fixGate): who can, never a dead button. */
function FixViewerLine() {
  return (
    <span className="shrink-0 text-sm text-fg-secondary" data-testid="bug-state-viewer">
      {FIX_VIEWER_LINE}
    </span>
  )
}

/** The agent's whole answer, closed until asked for: the line above already says the gist. */
function AgentAnswer({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="basis-full space-y-1 max-sm:order-last">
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

function ReopenButton({ onReopen }: { onReopen: (reason?: string) => void }) {
  const [asking, setAsking] = useState(false)
  const [reason, setReason] = useState('')
  return (
    <>
      <Btn kind="send" glyph="undo" size="sm" variant="ghost" className="shrink-0" onClick={() => setAsking(true)} data-testid="bug-state-reopen">
        Reopen
      </Btn>
      {asking ? (
        <ConfirmDialog confirmKind="send"
          title="Reopen this bug?"
          body="It goes back on the open list, and its reporter is told it is being looked at again."
          confirmLabel="Reopen"
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            setAsking(false)
            onReopen(reason.trim() || undefined)
            setReason('')
          }}
        >
          <Textarea
            label="Why (optional, a team note)"
            value={reason}
            onChange={(e) => setReason(e.currentTarget.value)}
            maxLength={4000}
            rows={2}
            data-testid="bug-state-reopen-reason"
          />
        </ConfirmDialog>
      ) : null}
    </>
  )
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
  onPromote,
  promoteBusy = false,
  fixGate = 'can',
}: Props & { noCode: boolean }) {
  const { action } = bugState
  const common = { size: 'sm' as const, className: 'shrink-0', 'data-testid': 'bug-state-action' }
  switch (action.kind) {
    case 'fix':
      if (noCode) {
        return (
          <Btn {...common} kind="open" variant="primary" onClick={() => jumpTo(EVIDENCE_ID)}>
            Check the evidence
          </Btn>
        )
      }
      return (
        <Btn kind="bring" glyph="copy" {...common} variant="primary" onClick={onCopyPrompt}>
          {copied ? 'Copied' : action.label}
        </Btn>
      )
    case 'retry':
      if (fixGate === 'loading') return null
      if (fixGate === 'viewer') return <FixViewerLine />
      return (
        <Btn
          {...common}
          intent="fix"
          onClick={onDispatch}
          disabled={!githubConnected || Boolean(dispatchBlockedReason)}
          title={dispatchBlockedReason ?? (githubConnected ? undefined : 'Connect GitHub so Mushi Mushi can open a pull request.')}
        >
          {action.label}
        </Btn>
      )
    case 'review_pr':
      // The review bar on this page has the checks and Merge; GitHub is one more click from there.
      if (hasFixActions) {
        return (
          <Btn kind="open" {...common} variant="primary" onClick={() => jumpTo('report-fix-actions')}>
            {action.label}
          </Btn>
        )
      }
      return action.url ? (
        <Btn kind="open" {...common} variant="primary" href={action.url}>
          {action.label} ↗
        </Btn>
      ) : null
    case 'connect_key':
      return (
        <Btn kind="open" {...common} variant="primary" to={connectKeyHref(action.provider)}>
          {action.label}
        </Btn>
      )
    case 'triage':
      return (
        <Btn {...common} kind="open" variant="primary" onClick={() => jumpTo(bugState.state === 'diagnosed' ? EVIDENCE_ID : 'report-next-step')}>
          {action.label}
        </Btn>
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
        <Btn kind="open" {...common} variant="primary" onClick={() => jumpTo('report-pipeline')}>
          {action.label}
        </Btn>
      )
    default:
      return null
  }
}
