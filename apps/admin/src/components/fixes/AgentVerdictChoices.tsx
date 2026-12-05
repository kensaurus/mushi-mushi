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
import { SendToWorkerButton } from '../pipeline/SendToWorkerButton'
import { FixedHowField } from '../reports/FixedHowField'
import { apiFetch, apiFetchMutate } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { closeResultLine, type CloseAnswer } from '../../lib/closeResult'

type Close = 'fixed' | 'dismissed'

/** Verdicts where the agent waits on a fact or a choice from a person, so an answer can move it on. */
const ANSWERABLE: ReadonlySet<string> = new Set(['needs_human', 'not_actionable'])
/** The server's PERSON_ANSWER_MAX (person-answer.ts). */
export const ANSWER_MAX = 1500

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
export async function closeReport(reportId: string, status: Close, fixedHow: string): Promise<{ ok: boolean; message: string; warning?: string | null }> {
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
}) {
  const toast = useToast()
  const [asking, setAsking] = useState<Close | null>(null)
  const [busy, setBusy] = useState(false)
  const [fixedHow, setFixedHow] = useState('')
  const [checking, setChecking] = useState(false)
  const [check, setCheck] = useState<CommitCheck | null>(null)
  const [answering, setAnswering] = useState(false)
  const [answer, setAnswer] = useState('')
  const answerable = ANSWERABLE.has(verdict) && projectId !== null
  // "Already fixed" leads with closing it as fixed; every other answer with "Not a code bug".
  const order: Close[] = verdict === 'already_fixed' ? ['fixed', 'dismissed'] : ['dismissed', 'fixed']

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
    if (!text || !projectId) return
    setBusy(true)
    const res = await apiFetchMutate('/v1/admin/fixes/dispatch', { method: 'POST', body: JSON.stringify({ reportId, projectId, answer: text }) })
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

  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="fixes-queue-decide">
      {order.map((status, i) => (
        <Btn
          key={status}
          size="sm"
          variant={i === 0 && lead ? 'primary' : 'ghost'}
          disabled={busy}
          onClick={() => {
            if (status === 'fixed' && check?.state !== 'on_default') setFixedHow('')
            setAsking(status)
          }}
          data-testid={`fixes-queue-decide-${status}`}
        >
          {ASK[status].title}
        </Btn>
      ))}
      {checkCommit && verdict === 'already_fixed' ? (
        <Btn size="sm" variant="ghost" loading={checking} disabled={busy || checking} onClick={() => void runCheck()} data-testid="fixes-queue-check-commit">
          Check this commit
        </Btn>
      ) : null}
      {answerable ? (
        <Btn size="sm" variant="ghost" disabled={busy} onClick={() => setAnswering(true)} data-testid="fixes-queue-answer">
          Answer and try again
        </Btn>
      ) : null}
      {projectId && <SendToWorkerButton projectId={projectId} reportIds={[reportId]} data-testid="fixes-queue-decide-worker" />}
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
        <ConfirmDialog
          title="Answer and try again"
          body="The agent stopped to ask you something. Answer it, and Mushi tries the fix again with your answer."
          confirmLabel="Try again with my answer"
          loading={busy}
          confirmDisabled={!answer.trim() || answer.trim().length > ANSWER_MAX}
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
              maxLength={ANSWER_MAX}
              onChange={(e) => setAnswer(e.currentTarget.value)}
              placeholder="For example: pin version 0.0.86, and put the test in tests/config.test.ts."
              className="w-full rounded-sm border border-edge-subtle bg-surface-raised px-2 py-1.5 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
              data-testid="fixes-queue-answer-text"
            />
            <p className="text-xs text-fg-muted">
              {answer.trim().length}/{ANSWER_MAX}. The agent reads it as your decision for this fix. It never widens what the agent may touch.
            </p>
          </div>
        </ConfirmDialog>
      )}
      {asking && (
        <ConfirmDialog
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
