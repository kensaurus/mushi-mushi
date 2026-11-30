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
 *   - `fix` / `retry` go through the page's dispatch gate (`onDispatch`,
 *     useConfirmedDispatch: confirm, preflight, repo choice). Before GitHub is
 *     connected, `fix` copies the prompt instead, the page's main path then;
 *   - while this page's own dispatch is running, the bar says Drafting;
 *   - in-page targets (`triage`, `retry_diagnosis`) scroll to their section.
 */

import { Btn } from '../ui'
import { BUG_STATE_TONE, connectKeyHref, type BugState } from '../../lib/bugState'

interface Props {
  bugState: BugState
  /** The page's gated dispatch (useConfirmedDispatch.request). */
  onDispatch: () => void
  /** A dispatch from this page is queueing or running. */
  dispatchBusy: boolean
  /** Why Dispatch cannot run right now (the gate's reason), if it cannot. */
  dispatchBlockedReason?: string | null
  /** Autofix opens a PR, so it needs GitHub (ADR 0069). */
  githubConnected: boolean
  /** The page shows the open PR's review bar (#report-fix-actions: checks, Merge). */
  hasFixActions?: boolean
}

/** Scroll to a section of the page; a closed <details> opens first. */
function jumpTo(id: string) {
  const el = typeof document !== 'undefined' ? document.getElementById(id) : null
  if (!el) return
  if (el instanceof HTMLDetailsElement) el.open = true
  el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

export function BugStateBar({ bugState, onDispatch, dispatchBusy, dispatchBlockedReason, githubConnected, hasFixActions = false }: Props) {
  const live = dispatchBusy && bugState.state !== 'ready_to_review'
  const label = live ? 'Drafting' : bugState.label
  const tone = BUG_STATE_TONE[live ? 'drafting' : bugState.state] ?? BUG_STATE_TONE.new
  const line = live ? 'A coding agent is writing a fix. This usually takes a few minutes.' : bugState.line

  return (
    <section
      className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-edge-subtle bg-surface-raised px-3 py-2.5"
      aria-label="Bug status"
      data-testid="bug-state-bar"
      data-state={live ? 'drafting' : bugState.state}
    >
      <span
        className={`inline-flex shrink-0 items-center rounded-sm px-2 py-0.5 text-xs font-semibold ${tone}`}
        data-testid="bug-state-chip"
      >
        {label}
      </span>
      <p className="min-w-0 flex-1 text-sm text-fg-secondary text-pretty" data-testid="bug-state-line">
        {line}
      </p>
      {live ? null : (
        <MainAction
          bugState={bugState}
          onDispatch={onDispatch}
          dispatchBlockedReason={dispatchBlockedReason}
          githubConnected={githubConnected}
          hasFixActions={hasFixActions}
        />
      )}
    </section>
  )
}

function MainAction({ bugState, onDispatch, dispatchBlockedReason, githubConnected, hasFixActions }: Omit<Props, 'dispatchBusy'>) {
  const { action } = bugState
  const common = { size: 'sm' as const, className: 'shrink-0', 'data-testid': 'bug-state-action' }
  switch (action.kind) {
    case 'fix':
      if (!githubConnected) {
        return (
          <Btn {...common} intent="fix" onClick={() => jumpTo('fix-prompt')}>
            Copy the fix prompt
          </Btn>
        )
      }
      return (
        <Btn {...common} intent="fix" onClick={onDispatch} disabled={Boolean(dispatchBlockedReason)} title={dispatchBlockedReason ?? undefined}>
          {action.label}
        </Btn>
      )
    case 'retry':
      return (
        <Btn {...common} intent="fix" onClick={onDispatch} disabled={!githubConnected || Boolean(dispatchBlockedReason)} title={dispatchBlockedReason ?? undefined}>
          {action.label}
        </Btn>
      )
    case 'review_pr':
      // The review bar on this page has the checks and Merge; GitHub is one more click from there.
      if (hasFixActions) {
        return (
          <Btn {...common} variant="primary" onClick={() => jumpTo('report-fix-actions')}>
            {action.label}
          </Btn>
        )
      }
      return action.url ? (
        <Btn {...common} variant="primary" href={action.url}>
          {action.label} ↗
        </Btn>
      ) : null
    case 'connect_key':
      return (
        <Btn {...common} variant="primary" to={connectKeyHref(action.provider)}>
          {action.label}
        </Btn>
      )
    case 'triage':
      return (
        <Btn {...common} intent="triage" onClick={() => jumpTo(bugState.state === 'diagnosed' ? 'report-why-fold' : 'report-next-step')}>
          {action.label}
        </Btn>
      )
    case 'retry_diagnosis':
      return (
        <Btn {...common} variant="primary" onClick={() => jumpTo('report-pipeline')}>
          {action.label}
        </Btn>
      )
    default:
      return null
  }
}
