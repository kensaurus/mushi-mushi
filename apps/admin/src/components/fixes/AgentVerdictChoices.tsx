/**
 * FILE: apps/admin/src/components/fixes/AgentVerdictChoices.tsx
 * PURPOSE: The decision on a Fixes queue row where the coding agent answered
 *          instead of opening a PR (bug_state.agent_verdict): "It is fixed:
 *          close", "Not a code bug", "Send to my worker", right on the row.
 *          21 of 30 "Needs you" rows read "the coding agent says a person
 *          must decide this", and each had to be opened to act (live walk
 *          2026-12-01, item 28).
 *
 *          Closing tells the reporter, so it asks first. Sending puts the bug
 *          at the top of your own worker's queue for this app; the button is
 *          hidden when you have no worker for it.
 *
 *          ADR 0104 (live walk 2026-12-04):
 *          - "It is fixed: close" asks "How was it fixed?" (a commit, a PR
 *            link or a note), kept as a team note with the close (P1);
 *          - on an "already fixed" verdict, "Check this commit" asks the
 *            server whether the commit the agent named is on the default
 *            branch. If it is, the close dialog opens with that commit as the
 *            evidence; otherwise the result says why not (P2).
 *
 *          "Answer and try again" (live 2026-12-05): when the agent stopped to
 *          ask a person (an approved version, a test path, a scope), the row
 *          shows its question and takes the answer. The retry carries it to
 *          the agent (POST /v1/admin/fixes/dispatch { answer }, person-answer.ts).
 */

import { useState } from 'react'
import { Btn } from '../ui'
import { ConfirmDialog } from '../ConfirmDialog'
import { WhoPaysField } from './WhoPaysField'
import { WordsCount } from './WordsCount'
import { useSendToWorker } from '../pipeline/SendToWorkerButton'
import { MoreActionsMenu } from '../signal/MoreActionsMenu'
import { FixedHowField } from '../reports/FixedHowField'
import { apiFetch, apiFetchMutate } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { useWhoPays } from '../../lib/useWhoPays'
import { FIX_VIEWER_LINE, useFixGate } from '../../lib/fixGate'
import { AGENT_WORDS_MAX } from '../../lib/fixTogether'
import { closeResultLine, type CloseAnswer } from '../../lib/closeResult'
import { REPORT_CLOSE_LABEL, ReportCloseDialog, type ReportCloseKind } from '../report-detail/ReportCloseDialog'

/** Security findings (server ACCEPTED_RISK_SOURCES): "Accept the risk" joins the menu (F14). */
const ACCEPTED_RISK_SOURCES: ReadonlySet<string> = new Set(['security_advisory', 'security_scan', 'security_check'])

type Close = 'fixed' | 'dismissed'

/** Verdicts where the agent waits on a fact or a choice from a person, so an answer can move it on. */
const ANSWERABLE: ReadonlySet<string> = new Set(['needs_human', 'not_actionable'])

type RowAction = 'answer' | 'fixed' | 'dismissed'
const ACTION_LABEL: Record<RowAction, string> = { answer: 'Answer and try again', fixed: 'It is fixed: close', dismissed: 'Not a code bug' }
/** Intent of the recommended action (tonal): answer = caution, fixed = positive, not a bug = neutral. */
const RECOMMENDED_VARIANT: Record<RowAction, 'caution' | 'success' | 'tonal'> = { answer: 'caution', fixed: 'success', dismissed: 'tonal' }

const ASK: Record<Close, { title: string; body: string; label: string }> = {
  fixed: {
    title: 'It is fixed: close',
    body: 'Closes this bug as fixed and tells its reporter. Check your app first.',
    label: 'Close as fixed',
  },
  dismissed: {
    title: 'Not a code bug',
    body: 'Closes this bug as not a code bug and tells its reporter. Nothing runs on it again unless someone reopens it.',
    label: 'Close it',
  },
}

/** POST /v1/admin/reports/:id/check-commit (verdict-commit-check.ts). */
export interface CommitCheck {
  state: 'no_commit' | 'no_github' | 'no_access' | 'not_found' | 'not_on_default' | 'on_default'
  message: string
  commitUrl: string | null
  closeNote: string | null
}

/** PATCH the report's status (the report page's own close route), with how it was fixed. */
async function closeReport(reportId: string, status: Close, fixedHow: string): Promise<{ ok: boolean; message: string; warning?: string | null }> {
  const body = { status, ...(status === 'fixed' && fixedHow ? { fixed_how: fixedHow } : {}) }
  const res = await apiFetch<CloseAnswer>(`/v1/admin/reports/${encodeURIComponent(reportId)}`, { method: 'PATCH', body: JSON.stringify(body) })
  if (!res.ok) return { ok: false, message: res.error?.message ?? 'The bug was not closed.' }
  const base = status === 'fixed' ? 'Closed as fixed; its reporter is told.' : 'Closed; its reporter is told.'
  return { ok: true, message: closeResultLine(base, res.data), warning: res.data?.warning ?? null }
}

export function AgentVerdictChoices({
  reportId,
  projectId,
  verdict,
  onDone,
  lead = true,
  checkCommit = false,
  question = null,
  source = null,
  saysFixed = false,
  quietClose = null,
}: {
  reportId: string
  projectId: string | null
  verdict: string
  onDone: () => void
  /** Whether this row holds the section's one primary action (ADR 0099). */
  lead?: boolean
  /** Offer "Check this commit" on an "already fixed" verdict (the report page). */
  checkCommit?: boolean
  /** The agent's question in its own words, shown above the answer box. */
  question?: string | null
  /** The report's source: a security finding also offers "Accept the risk" (F14). */
  source?: string | null
  /** Its notes say the default branch already has the fix (lib/fixQueue agentSaysFixed): lead with the close (F10). */
  saysFixed?: boolean
  /** Sentry archived or resolved it and has not seen it since (lib/fixQueue sentryQuietClose, F8): that close leads. */
  quietClose?: 'fixed' | 'dismissed' | null
}) {
  const toast = useToast()
  const [asking, setAsking] = useState<Close | null>(null)
  const [busy, setBusy] = useState(false)
  const [fixedHow, setFixedHow] = useState('')
  const [checking, setChecking] = useState(false)
  const [check, setCheck] = useState<CommitCheck | null>(null)
  const [answering, setAnswering] = useState(false)
  const [answer, setAnswer] = useState('')
  // F1/F14 (owner's live walk 2026-12-09): the other ways to close, each with its own reason.
  const [closingAs, setClosingAs] = useState<ReportCloseKind | null>(null)
  const moreCloses: ReportCloseKind[] = ['not_reproducible', ...(source && ACCEPTED_RISK_SOURCES.has(source) ? (['accepted_risk'] as const) : [])]
  const who = useWhoPays({ open: answering, projectId, agent: 'project' })
  const answerable = ANSWERABLE.has(verdict) && projectId !== null
  const asked = Boolean(question)
  // The row's one recommended action, from its state: the agent asked a question, so answer it;
  // it says the bug is already fixed, so close it as fixed; otherwise it is not a code bug.
  // With no question, adding details stays available and is not the recommended action (818d37be).
  const recommended: RowAction = quietClose ?? (verdict === 'already_fixed' || saysFixed ? 'fixed' : answerable && (verdict !== 'needs_human' || asked) ? 'answer' : 'dismissed')
  const worker = useSendToWorker(projectId ?? '', projectId ? [reportId] : [], projectId ? undefined : [])
  // Every choice here changes the bug: a viewer of its app is told who can (lib/fixGate).
  const fixGate = useFixGate(projectId)
  const runAction = (action: RowAction) => {
    if (action === 'answer') return setAnswering(true)
    if (action === 'fixed' && check?.state !== 'on_default') setFixedHow('')
    setAsking(action)
  }

  const close = async (status: Close) => {
    setBusy(true)
    const res = await closeReport(reportId, status, fixedHow.trim())
    setBusy(false)
    setAsking(null)
    if (res.ok) toast.success(res.message)
    else toast.error(res.message)
    if (res.warning) toast.error(res.warning)
    onDone()
  }

  // One request: the retry and the answer it carries. The server refuses it whole (too long, already running).
  const retryWithAnswer = async () => {
    const text = answer.trim()
    if ((!text && (verdict !== 'needs_human' || asked)) || !projectId) return
    setBusy(true)
    const res = await apiFetchMutate('/v1/admin/fixes/dispatch', { method: 'POST', body: JSON.stringify({ reportId, projectId, ...(text ? { answer: text } : {}), ...(who.cursorKeyId ? { cursorKeyId: who.cursorKeyId } : {}) }) })
    setBusy(false)
    if (!res.ok) {
      toast.error('Not started', res.error?.message ?? 'The fix could not start. Your answer is still in the box.')
      return
    }
    setAnswering(false)
    setAnswer('')
    toast.success('Trying again with your answer', 'The agent reads it with its question. A pull request opens on Fixes.')
    onDone()
  }

  const runCheck = async () => {
    setChecking(true)
    const res = await apiFetch<CommitCheck>(`/v1/admin/reports/${encodeURIComponent(reportId)}/check-commit`, { method: 'POST' })
    setChecking(false)
    if (!res.ok || !res.data) {
      setCheck({ state: 'not_found', message: res.error?.message ?? 'The check could not run. Try again in a minute.', commitUrl: null, closeNote: null })
      return
    }
    setCheck(res.data)
    // On the default branch: the close dialog opens with the commit as the evidence.
    if (res.data.state === 'on_default' && res.data.closeNote) {
      setFixedHow(res.data.closeNote)
      setAsking('fixed')
    }
  }

  if (fixGate === 'loading') return null
  if (fixGate === 'viewer') {
    return (
      <p className="text-sm text-fg-secondary" data-testid="fixes-queue-decide-viewer">
        {FIX_VIEWER_LINE} or close this bug.
      </p>
    )
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="fixes-queue-decide" data-action-row="">
      {/* One recommended action per row, styled by its intent; the rest in ⋯, destructive last in
          red (owner 2026-12-06; Primer DataTable: "Do not pull out more than 1 action"). */}
      <Btn kind={recommended === 'answer' ? 'fix' : 'send'}
        size="sm"
        variant={lead ? 'primary' : RECOMMENDED_VARIANT[recommended]}
        disabled={busy}
        onClick={() => runAction(recommended)}
        data-testid={recommended === 'answer' ? 'fixes-queue-answer' : `fixes-queue-decide-${recommended}`}
      >
        {ACTION_LABEL[recommended]}
      </Btn>
      <MoreActionsMenu
        label={`Report ${reportId.slice(0, 8)}`}
        testId="fixes-queue-more"
        actions={[
          ...(recommended !== 'answer' && answerable ? [{ key: 'answer', label: verdict === 'needs_human' && !asked ? 'Add details and try again' : ACTION_LABEL.answer, onSelect: () => runAction('answer'), disabled: busy, testId: 'fixes-queue-answer' }] : []),
          ...(recommended !== 'fixed' ? [{ key: 'fixed', label: ACTION_LABEL.fixed, onSelect: () => runAction('fixed'), disabled: busy, testId: 'fixes-queue-decide-fixed' }] : []),
          ...(checkCommit && verdict === 'already_fixed'
            ? [{ key: 'check', label: 'Check this commit', onSelect: () => void runCheck(), busy: checking, disabled: busy, testId: 'fixes-queue-check-commit' }]
            : []),
          ...worker.lanes.map((l) => ({
            key: `lane-${l.id}`,
            label: worker.lanes.length === 1 ? 'Send to my worker' : `Send to my worker: ${l.name}`,
            onSelect: () => void worker.send(l),
            busy: worker.busy,
            disabled: busy,
            title: `Fix next on lane ${l.name}: top of its queue`,
            testId: worker.lanes.length === 1 ? 'fixes-queue-decide-worker' : `fixes-queue-decide-worker-lane-${l.id}`,
          })),
          ...moreCloses.map((k) => ({ key: k, label: REPORT_CLOSE_LABEL[k], onSelect: () => setClosingAs(k), disabled: busy, testId: `fixes-queue-decide-${k}` })),
          ...(recommended !== 'dismissed' ? [{ key: 'dismissed', label: ACTION_LABEL.dismissed, onSelect: () => runAction('dismissed'), disabled: busy, danger: true, testId: 'fixes-queue-decide-dismissed' }] : []),
        ]}
      />
      {check ? (
        <p className={`basis-full text-xs ${check.state === 'on_default' ? 'text-ok' : 'text-fg-secondary'}`} role="status" data-testid="fixes-queue-check-result">
          {check.message}
          {check.commitUrl ? (
            <>
              {' '}
              <a href={check.commitUrl} target="_blank" rel="noopener noreferrer" className="underline">
                Open the commit
              </a>
            </>
          ) : null}
        </p>
      ) : null}
      {answering && (
        <ConfirmDialog confirmKind="fix"
          title={verdict === 'needs_human' && !asked ? 'Add details and try again' : 'Answer and try again'}
          body={verdict === 'needs_human' && !asked ? 'The coding agent asked for nothing. You can add details, and Mushi Mushi tries the fix again.' : 'The agent stopped to ask you something. Answer it, and Mushi Mushi tries the fix again with your answer.'}
          confirmLabel={verdict === 'needs_human' && !asked ? 'Try again' : 'Try again with my answer'}
          loading={busy}
          confirmDisabled={((verdict !== 'needs_human' || asked) && !answer.trim()) || answer.trim().length > AGENT_WORDS_MAX || !who.ready}
          onCancel={() => setAnswering(false)}
          onConfirm={() => retryWithAnswer()}
        >
          <div className="mt-3 space-y-1.5">
            {question ? (
              <blockquote className="border-l-2 border-edge pl-2 text-xs text-fg-secondary" data-testid="fixes-queue-answer-question">
                The coding agent: “{question}”
              </blockquote>
            ) : null}
            <label className="block text-xs font-medium text-fg-secondary" htmlFor={`answer-${reportId}`}>
              Your answer
            </label>
            <textarea
              id={`answer-${reportId}`}
              value={answer}
              rows={4}
              onChange={(e) => setAnswer(e.currentTarget.value)}
              placeholder="For example: pin version 0.0.86, and put the test in tests/config.test.ts."
              className="w-full rounded-sm border border-edge-subtle bg-surface-raised px-2 py-1.5 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
              data-testid="fixes-queue-answer-text"
              data-autofocus
            />
            <WordsCount text={answer}>The agent reads it as your decision for this fix. It never widens what the agent may touch.</WordsCount>
            <WhoPaysField who={who} />
          </div>
        </ConfirmDialog>
      )}
      {closingAs && (
        <ReportCloseDialog
          reportId={reportId}
          kind={closingAs}
          onCancel={() => setClosingAs(null)}
          onClosed={() => {
            setClosingAs(null)
            onDone()
          }}
        />
      )}
      {asking && (
        <ConfirmDialog confirmKind="send"
          title={ASK[asking].title}
          body={ASK[asking].body}
          confirmLabel={ASK[asking].label}
          loading={busy}
          onCancel={() => setAsking(null)}
          onConfirm={() => close(asking)}
        >
          {asking === 'fixed' ? <FixedHowField value={fixedHow} onChange={setFixedHow} /> : null}
        </ConfirmDialog>
      )}
    </div>
  )
}
