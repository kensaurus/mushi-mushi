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
 */

import { useState } from 'react'
import { Btn, Badge } from '../ui'
import { ConfirmDialog } from '../ConfirmDialog'
import { Textarea } from '../ui/forms'
import { AgentVerdictChoices } from '../fixes/AgentVerdictChoices'
import { CloseAsFixedButton } from './CloseAsFixedButton'
import { bugStateLabel, BUG_STATE_TONE, connectKeyHref, type BugState } from '../../lib/bugState'
import { NO_CODE_LOCATION_REASON } from '../../lib/reportCodeLocation'

interface Props {
  bugState: BugState
  /** The page's gated dispatch (useConfirmedDispatch.request). */
  onDispatch: () => void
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
  decide?: { reportId: string; projectId: string | null; onDone: () => void }
  /**
   * The bug is closed: Reopen is its one button (R18). Reopening tells the reporter, so it asks first.
   * The optional reason is kept as a team note with the reopen, never sent to the reporter.
   */
  onReopen?: (reason?: string) => void
}

const EVIDENCE_ID = 'report-why-fold'

const NO_CODE_LINE = `${NO_CODE_LOCATION_REASON} If it is config, an outage or expected behaviour, close it with Not a code bug below.`

/** "PR #9 was closed without merging." from the server's line. */
function firstSentence(line: string): string {
  const m = /^.*?[.!?](?=\s|$)/.exec(line.trim())
  return m ? m[0] : line.trim()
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
  const label = live ? 'Drafting' : bugStateLabel(bugState)
  const tone = BUG_STATE_TONE[live ? 'drafting' : bugState.state] ?? BUG_STATE_TONE.new
  // The server's line always leads (2026-12-01): swapping the whole line for
  // the no-code reason hid "PR #1613 was closed without merging" behind "a
  // fix agent can't act on it", under a card that called the same PR ready.
  // With nothing to change, its first sentence stays and the reason follows
  // instead of the server's "Copy the fix prompt" advice.
  const line = live ? 'A coding agent is writing a fix. This usually takes a few minutes.' : noCode ? `${firstSentence(bugState.line)} ${NO_CODE_LINE}` : bugState.line
  const verdict = !live && bugState.agent_verdict && props.decide ? props.decide : null
  const reason = verdict && bugState.agent_reason && !line.includes(bugState.agent_reason) ? bugState.agent_reason : null

  return (
    <section
      // mushi-mushi-allowlist: one status row, a labelled <section> landmark with data-state; Card renders a div and takes no aria-label
      className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-edge-subtle bg-surface-raised px-3 py-2.5"
      aria-label="Bug status"
      data-testid="bug-state-bar"
      data-state={live ? 'drafting' : bugState.state}
    >
      <Badge
        className={`inline-flex shrink-0 items-center rounded-sm px-2 py-0.5 text-xs font-semibold ${tone}`}
        data-testid="bug-state-chip"
      >
        {label}
      </Badge>
      <p className="min-w-0 flex-1 text-sm text-fg-secondary text-pretty" data-testid="bug-state-line">
        {line}
      </p>
      {live || verdict ? null : props.onReopen && bugState.action.kind === 'none' ? <ReopenButton onReopen={props.onReopen} /> : <MainAction {...props} noCode={noCode} />}
      {/* An agent's answer to "Ask for changes" longer than the line: the whole of it, on request (live test run 3). */}
      {!live && bugState.answer ? <AgentAnswer text={bugState.answer} /> : null}
      {/* The line says "or close the bug" (its PR closed unmerged): that close sits beside the main button (P-SBC2). */}
      {!live && !verdict && bugState.close_offered && props.decide ? <CloseAsFixedButton reportId={props.decide.reportId} onDone={props.decide.onDone} /> : null}
      {verdict ? (
        // "Your decision" carries the decision itself, the same three buttons as the Queue row (R19),
        // with the agent's reason quoted when the line above does not already quote it.
        <div className="basis-full space-y-2" data-testid="bug-state-decide">
          {reason ? (
            <blockquote className="border-l-2 border-edge pl-2 text-xs text-fg-secondary" data-testid="bug-state-agent-reason">
              The coding agent: “{reason}”
            </blockquote>
          ) : null}
          <AgentVerdictChoices reportId={verdict.reportId} projectId={verdict.projectId} verdict={bugState.agent_verdict!} onDone={verdict.onDone} checkCommit question={bugState.agent_reason ?? null} />
        </div>
      ) : null}
    </section>
  )
}

/** The agent's whole answer, closed until asked for: the line above already says the gist. */
function AgentAnswer({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="basis-full space-y-1">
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
