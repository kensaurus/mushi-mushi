/**
 * FILE: apps/admin/src/components/report-detail/ReportFixActions.tsx
 * PURPOSE: On the report page, where this report's fix PR sits in the
 *          pipeline and what unsticks it: the failing check names and the
 *          same one-click actions /pipeline offers, each enabled only when
 *          the server would take it (reports 9e2ec6f0, 69fcafcb). The page
 *          used to say "CI failed · Blocked" with no check named and no
 *          button; Re-run CI then lived only on /pipeline, where it always
 *          403'd.
 *
 * Owner's live walk 2026-12-09 (F5, F25, F3): the header said "The review says not to merge
 * PR #N. Read why, then decide" and the page offered Merge (off), Re-run review and Close PR, but
 * not why, and not "Ask for changes" (only inside a row on Fixes > All attempts). The review's
 * must-fix findings now sit here, with Ask for changes (the same PR continues, AskForChanges).
 *
 * Data: GET /v1/admin/pipeline/fix/:id (the item, its group and actions).
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Badge } from '../ui'
import { ActionButtons, BlockedReasons } from '../pipeline/PipelineGroups'
import { PipelineActionDialog, type PendingAction } from '../pipeline/PipelineActionDialog'
import { loadPipelineFix, outcomeSummary, runPipelineAction, type ActionOutcome, type PipelineFixView } from '../../lib/pipeline'
import { useVerifyItsYou } from '../security/VerifyItsYouDialog'
import { useToast } from '../../lib/toast'
import { useMayChangeReport } from '../../lib/reportWrite'

interface Props {
  fixId: string
  /** Called after an action ran, so the page reads the fix again. */
  onChanged?: () => void
  /** The page's own decision, e.g. Merge: shown with the actions, or alone while the pipeline view is missing. */
  children?: ReactNode
  /**
   * The bug's one status sits in the header (BugStateBar). This block then
   * drops its own "Stuck: / Now:" line: "Stuck: the review asked for changes"
   * under "Fix failed · The checks failed" was a second status (live walk
   * 2026-12-01). The failing checks and the actions stay.
   */
  statusInHeader?: boolean
  /**
   * "Ask for changes" on this PR (AskForChanges), shown with the review's findings when it said not to
   * merge. A function gets the findings as a starting text the person can edit. It is the page's one
   * way to ask for changes: the pipeline's "Send for review changes" is not shown beside it
   * (lead, 2026-12-10, report eac8064d), and when the automatic rounds are used up this block says so.
   */
  askForChanges?: ReactNode | ((ctx: { prefill: string }) => ReactNode)
}

/** The review's findings as a starting text for "Ask for changes". @internal Exported for tests. */
export function findingsPrefill(findings: readonly string[]): string {
  const list = findings.map((f) => f.trim()).filter(Boolean)
  return list.length ? `Make the changes the AI review asked for:\n${list.map((f) => `- ${f}`).join('\n')}` : ''
}

/** @internal Exported for tests. The review said not to merge yet: `fix_first` (change it first) or `hold` (do not merge). */
export function reviewHolds(review: { verdict: string | null } | null | undefined): boolean {
  return review?.verdict === 'fix_first' || review?.verdict === 'hold'
}

/** At most this many findings on the page; the rest are on the PR's review comment. */
const FINDINGS_SHOWN = 5

/** "1 PR: their own CI is red" → "their own CI is red": one PR needs no count. */
function reasonOf(label: string): string {
  return label.replace(/^\d+\s+[A-Za-z]+:\s*/, '')
}

export function ReportFixActions({ fixId, onChanged, children, statusInHeader = false, askForChanges }: Props) {
  const toast = useToast()
  const mayChange = useMayChangeReport()
  const [view, setView] = useState<PipelineFixView | null>(null)
  const [pending, setPending] = useState<{ action: PendingAction; key: string } | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [result, setResult] = useState<ActionOutcome | null>(null)
  // R4-2: closing the fix records who decided; "Verify it's you" first (lib/pipeline.ts ProveFixes).
  const proof = useVerifyItsYou()

  const load = useCallback(async () => {
    // A failed read keeps what is shown, and the dialog over it.
    const next = await loadPipelineFix(fixId)
    if (next) setView(next)
  }, [fixId])

  useEffect(() => {
    void load()
  }, [load])

  const confirm = useCallback(
    async (reason: string | undefined, note?: string, opts?: { commentOnPr: boolean }) => {
      if (!pending) return
      setBusyKey(pending.key)
      try {
        const target = pending.action.target
        const out = await runPipelineAction(pending.action.action, pending.action.fixIds, reason, pending.action.reportIds, note, {
          ...opts,
          prove: (ids) => proof.ask({ title: "Verify it's you: close the pull request", action: 'close fixes', items: ids.map(() => target), gate: false }),
        })
        setResult(out[0] ?? null)
        if (out.some((r) => r.ok)) {
          setPending(null)
          toast.success(outcomeSummary(out))
        } else {
          // Refused: the dialog stays with what was typed.
          toast.error(outcomeSummary(out))
        }
      } finally {
        setBusyKey(null)
        void load()
        onChanged?.()
      }
    },
    [pending, toast, load, onChanged, proof.ask],
  )

  const item = view?.item
  if (!view || !item || !view.groupLabel) return children ? <div className="layout-section flex flex-wrap items-center gap-2">{children}</div> : null
  const holds = reviewHolds(item.review)
  const findings = holds ? (item.review?.findings ?? []).filter((f) => f.trim()) : []
  const stuck = view.tone === 'stuck' && !statusInHeader
  // One "ask for changes" control: with Ask for changes on the page, the automatic one is not a second button.
  const asks = holds && askForChanges != null
  const actions = !mayChange ? [] : asks ? view.actions.filter((a) => a !== 'followup') : view.actions
  const autoStopped = asks && view.actions.includes('followup') ? item.blocked?.followup ?? null : null
  const askNode = typeof askForChanges === 'function' ? askForChanges({ prefill: findingsPrefill(findings) }) : askForChanges

  return (
    <section
      aria-label="Where this fix is"
      className="layout-section"
      data-tone={stuck ? 'danger' : undefined}
      data-testid="report-fix-actions"
    >
      {statusInHeader ? null : (
        <p className="text-xs text-fg" data-testid="report-fix-status-line">
          <span className={`font-semibold ${stuck ? 'text-danger-foreground' : ''}`}>{stuck ? 'Stuck: ' : 'Now: '}</span>
          {reasonOf(view.groupLabel)}
          <Link to="/pipeline" className="ml-2 text-2xs font-medium text-accent-foreground hover:text-accent underline underline-offset-2">
            Pipeline →
          </Link>
        </p>
      )}
      {item.failingChecks.length > 0 && (
        <p className={`${statusInHeader ? '' : 'mt-1 '}flex flex-wrap items-center gap-1 text-xs text-fg-muted`} data-testid="report-fix-failing-checks">
          <span>{statusInHeader ? 'Failing checks:' : 'Failing:'}</span>
          {item.failingChecks.slice(0, 8).map((c) => (
            <Badge key={c} tone="danger">{c}</Badge>
          ))}
        </p>
      )}
      {holds ? (
        <div className={`${statusInHeader && item.failingChecks.length === 0 ? '' : 'mt-1 '}text-xs`} data-testid="report-fix-review">
          <p className="font-medium text-fg">
            {item.review?.verdict === 'hold' ? 'Why the review says not to merge' : 'What the review asks you to change first'}
          </p>
          {findings.length > 0 ? (
            <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-fg-secondary" data-testid="report-fix-review-findings">
              {findings.slice(0, FINDINGS_SHOWN).map((f, i) => (
                <li key={i} className="wrap-break-word">{f}</li>
              ))}
            </ul>
          ) : item.review?.summary ? (
            <p className="mt-0.5 text-fg-secondary wrap-break-word">{item.review.summary}</p>
          ) : null}
          {findings.length > FINDINGS_SHOWN ? (
            <p className="mt-0.5 text-xs text-fg-muted">{findings.length - FINDINGS_SHOWN} more on the pull request.</p>
          ) : null}
          {askNode ? (
            <div className="mt-1" data-testid="report-fix-review-ask">
              {askNode}
              {autoStopped ? (
                <p className="mt-0.5 text-xs text-fg-secondary" data-testid="report-fix-auto-stopped">
                  Automatic review changes stopped: {autoStopped.replace(/\.$/, '')}. Ask for changes, and say what to change yourself.
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {(actions.length > 0 || children) && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {children}
          <ActionButtons
            actions={actions}
            items={[item]}
            target={item.title}
            keyPrefix={item.id}
            busyKey={busyKey}
            onAction={(action, key) => setPending({ action, key })}
            testIdPrefix="report-fix"
          />
          {result && (
            <span className={`text-2xs ${result.ok ? 'text-ok-foreground' : 'text-danger-foreground'}`} role="status">
              {result.message}
            </span>
          )}
        </div>
      )}
      <div className="mt-1">
        <BlockedReasons item={item} actions={actions} testIdPrefix="report-fix" />
      </div>
      {pending && (
        <PipelineActionDialog pending={pending.action} busy={busyKey != null} onConfirm={(r, n, o) => void confirm(r, n, o)} onCancel={() => setPending(null)} />
      )}
      {proof.dialog}
    </section>
  )
}
