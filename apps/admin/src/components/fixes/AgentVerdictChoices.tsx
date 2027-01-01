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
 *          "Answer and retry" (live 2026-12-05): when the agent stopped to
 *          ask a person (an approved version, a test path, a scope), the row
 *          shows its question and takes the answer. The retry carries it to
 *          the agent (POST /v1/admin/fixes/dispatch { answer }, person-answer.ts).
 *
 *          "Retry" (report 818d37be): when it asked for nothing, nothing is there to answer.
 *          The dialog says it left no question, and what the person adds is optional (dispatch { instructions }).
 */

import { useState } from 'react'
import { Btn } from '../ui'
import { ConfirmDialog } from '../ConfirmDialog'
import { WhoPaysField } from './WhoPaysField'
import { WordsCount } from './WordsCount'
import { useSendToWorker } from '../pipeline/SendToWorkerButton'
import { MoreActionsMenu } from '../signal/MoreActionsMenu'
import { FixedHowField } from '../reports/FixedHowField'
import { NOT_SENT, noNetwork } from '../../lib/connection'
import { apiFetch, apiFetchMutate } from '../../lib/supabase'
import { usePhone } from '../../lib/phone'
import { useToast } from '../../lib/toast'
import { useWhoPays } from '../../lib/useWhoPays'
import { FIX_VIEWER_LINE, useFixGate } from '../../lib/fixGate'
import { AGENT_WORDS_MAX } from '../../lib/fixTogether'
import type { BugDecision } from '../../lib/bugPane'
import type { SentryQuietClose } from '../../lib/fixQueue'
import { closeResultLine, type CloseAnswer } from '../../lib/closeResult'
import { REPORT_CLOSE_LABEL, ReportCloseDialog, type ReportCloseKind } from '../report-detail/ReportCloseDialog'

/** Security findings (server ACCEPTED_RISK_SOURCES): "Accept the risk" joins the menu (F14). */
const ACCEPTED_RISK_SOURCES: ReadonlySet<string> = new Set(['security_advisory', 'security_scan', 'security_check'])

type Close = 'fixed' | 'dismissed'

/** Verdicts where the agent waits on a fact or a choice from a person, so an answer can move it on. */
const ANSWERABLE: ReadonlySet<string> = new Set(['needs_human', 'not_actionable'])

type RowAction = 'answer' | 'retry' | 'fixed' | 'dismissed'
const ACTION_LABEL: Record<RowAction, string> = { answer: 'Answer and retry', retry: 'Retry', fixed: 'It is fixed: close', dismissed: 'Not a code bug' }
/** Intent of the recommended action (tonal): answer = caution, retry = neutral, fixed = positive, not a bug = neutral. */
const RECOMMENDED_VARIANT: Record<RowAction, 'caution' | 'success' | 'tonal'> = { answer: 'caution', retry: 'tonal', fixed: 'success', dismissed: 'tonal' }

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
  onDecided,
  wide = false,
}: {
  reportId: string
  projectId: string | null
  verdict: string
  onDone: () => void
  /** Whether this row holds the section's one primary action (ADR 0099). */
  lead?: boolean
  /** Offer "Check this commit" on an "already fixed" verdict (the report page). */
  checkCommit?: boolean
  /** The agent's question in its own words (lib/bugState agentQuestion); null when it asked for nothing. */
  question?: string | null
  /** The report's source: a security finding also offers "Accept the risk" (F14). */
  source?: string | null
  /** Its notes say the default branch already has the fix (lib/fixQueue agentSaysFixed): lead with the close (F10). */
  saysFixed?: boolean
  /** Sentry archived or resolved it and has not seen it since (lib/fixQueue sentryQuietClose, F8): that close leads. */
  quietClose?: SentryQuietClose | null
  /** The server took the decision. True: whoever asked says it and goes on, so no toast and no `onDone` here. */
  onDecided?: (decision: Pick<BugDecision, 'kind' | 'line' | 'dispatchId'>) => boolean
  /** At the foot of a phone: the recommended action as wide as the screen. */
  wide?: boolean
}) {
  const toast = useToast()
  const phone = usePhone()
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
  // Without a question there is nothing to answer: the same dialog takes an optional note.
  const again: RowAction = question ? 'answer' : 'retry'
  // The row's one recommended action, from its state: the agent asked a question, so answer it;
  // it stopped without one, so try again (never "Not a code bug", which closes a real bug);
  // it says the bug is already fixed, so close it as fixed; otherwise it is not a code bug.
  const recommended: RowAction = quietClose?.as ?? (verdict === 'already_fixed' || saysFixed ? 'fixed' : answerable ? again : 'dismissed')
  // The reason is Sentry's, not a verdict on the code, so the button and its question say that (lead, 2026-12-25).
  const quietLabel = quietClose ? `Close: not seen since ${quietClose.since}` : null
  const ask = (as: Close) => (quietLabel && as === quietClose?.as
    ? { ...ASK[as], title: quietLabel, body: `${as === 'fixed' ? 'Resolved' : 'Archived'} in Sentry on ${quietClose.since}, and not seen there since. ${ASK[as].body}` }
    : ASK[as])
  const worker = useSendToWorker(projectId ?? '', projectId ? [reportId] : [], projectId ? undefined : [])
  // Every choice here changes the bug: a viewer of its app is told who can (lib/fixGate).
  const fixGate = useFixGate(projectId)
  const runAction = (action: RowAction) => {
    if (action === 'answer' || action === 'retry') {
      // The dialog asks the server who pays, so without a network its button would stay grey.
      if (noNetwork()) return toast.error('Not started', NOT_SENT)
      return setAnswering(true)
    }
    if (action === 'fixed' && check?.state !== 'on_default') setFixedHow('')
    setAsking(action)
  }

  const close = async (status: Close) => {
    setBusy(true)
    const res = await closeReport(reportId, status, fixedHow.trim())
    setBusy(false)
    // Refused: the dialog stays with what was typed, and nothing is read again under it.
    if (!res.ok) return toast.error(res.message)
    setAsking(null)
    if (res.warning) toast.error(res.warning)
    if (onDecided?.({ kind: 'closed', line: res.message })) return
    toast.success(res.message)
    onDone()
  }

  // One request: the retry and the answer (or the optional note) it carries. The server refuses it whole (too long, already running).
  const retryWithAnswer = async () => {
    const text = answer.trim()
    if ((question && !text) || !projectId) return
    setBusy(true)
    const res = await apiFetchMutate<{ dispatchId?: string }>('/v1/admin/fixes/dispatch', { method: 'POST', body: JSON.stringify({ reportId, projectId, ...(question ? { answer: text } : text ? { instructions: text } : {}), ...(who.cursorKeyId ? { cursorKeyId: who.cursorKeyId } : {}) }) })
    setBusy(false)
    if (!res.ok) {
      toast.error('Not started', res.error?.message ?? (text ? 'The fix could not start. Your text is still in the box.' : 'The fix could not start.'))
      return
    }
    setAnswering(false)
    setAnswer('')
    if (onDecided?.({ kind: 'fix', dispatchId: res.data?.dispatchId })) return
    if (question) toast.success('Trying again with your answer', 'The agent reads it with its question. A pull request opens on Fixes.')
    else toast.success('Trying again', 'If the agent finds a fix, a pull request opens on Fixes.')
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
    <div className={`flex flex-wrap items-center gap-1.5 ${wide ? 'w-full' : ''}`} data-testid="fixes-queue-decide" data-action-row="">
      {/* One recommended action per row, styled by its intent; the rest in ⋯, destructive last in
          red (owner 2026-12-06; Primer DataTable: "Do not pull out more than 1 action"). */}
      <Btn kind={recommended === again ? 'fix' : 'send'}
        size={wide ? 'md' : 'sm'}
        className={wide ? 'min-h-11 flex-1' : undefined}
        variant={lead ? 'primary' : RECOMMENDED_VARIANT[recommended]}
        disabled={busy}
        onClick={() => runAction(recommended)}
        data-testid={recommended === again ? 'fixes-queue-answer' : `fixes-queue-decide-${recommended}`}
      >
        {quietLabel ?? ACTION_LABEL[recommended]}
      </Btn>
      <MoreActionsMenu
        label={`Report ${reportId.slice(0, 8)}`}
        testId="fixes-queue-more"
        actions={[
          ...(recommended !== again && answerable ? [{ key: 'answer', label: ACTION_LABEL[again], onSelect: () => runAction(again), disabled: busy, testId: 'fixes-queue-answer' }] : []),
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
          title={ACTION_LABEL[again]}
          body={question ? 'The agent stopped to ask you something. Answer it, and Mushi Mushi tries the fix again with your answer.' : 'The agent left no question. Add what you know if it helps, and Mushi Mushi tries the fix again.'}
          confirmLabel={question ? 'Retry with my answer' : 'Retry'}
          loading={busy}
          confirmDisabled={(!!question && !answer.trim()) || answer.trim().length > AGENT_WORDS_MAX || !who.ready}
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
              {question ? 'Your answer' : 'What you know (optional)'}
            </label>
            <textarea
              id={`answer-${reportId}`}
              value={answer}
              rows={4}
              onChange={(e) => setAnswer(e.currentTarget.value)}
              placeholder={question ? 'For example: pin version 0.0.86, and put the test in tests/config.test.ts.' : 'For example: it happens only after signing in on a phone.'}
              className="w-full rounded-sm border border-edge-subtle bg-surface-raised px-2 py-1.5 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
              data-testid="fixes-queue-answer-text"
              // On a phone the keyboard would cover the button: not for a field that may stay empty.
              data-autofocus={phone && !question ? undefined : ''}
            />
            <WordsCount text={answer}>{`${question ? 'The agent reads it as your decision for this fix.' : 'The agent reads it with the report.'} It never widens what the agent may touch.`}</WordsCount>
            <WhoPaysField who={who} />
          </div>
        </ConfirmDialog>
      )}
      {closingAs && (
        <ReportCloseDialog
          reportId={reportId}
          kind={closingAs}
          onCancel={() => setClosingAs(null)}
          onClosed={(line) => {
            setClosingAs(null)
            if (onDecided?.({ kind: 'closed', line })) return true
            onDone()
          }}
        />
      )}
      {asking && (
        <ConfirmDialog confirmKind="send"
          title={ask(asking).title}
          body={ask(asking).body}
          confirmLabel={ask(asking).label}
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
