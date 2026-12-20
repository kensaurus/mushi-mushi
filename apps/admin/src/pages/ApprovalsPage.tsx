/**
 * FILE: apps/admin/src/pages/ApprovalsPage.tsx
 * PURPOSE: "Waiting for your OK" (ADR 0088). An API key (a coding agent over
 *          MCP, the CLI, a script) can ask Mushi to merge a fix or start a
 *          fix, but only a person here makes it happen. Approving runs the
 *          action as you, with every merge check run again on the exact
 *          commit the key asked about; declining stops it.
 *
 * Deep link: /approvals?id=<id> (the link the server gives the key) opens
 * with that request highlighted, answered or not.
 *
 * Data: GET  /v1/admin/approvals?status=pending|all
 *       POST /v1/admin/approvals/:id/approve | /decline { reason? }
 */

import { NoAppState, useAppPresence } from '../components/NoAppState'
import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { Badge, Btn, Callout, Card, EmptyState, ErrorAlert, Input } from '../components/ui'
import { formatRelative } from '../components/ui/metrics'
import { usePageData } from '../lib/usePageData'
import { useToast } from '../lib/toast'
import {
  APPROVALS_PATH,
  approvalKindLabel,
  approvalNextStep,
  approvalOutcomeText,
  approvalRequester,
  decideApproval,
  type Approval,
  type ApprovalNextStep,
} from '../lib/approvals'
import { reportDetailPath } from '../lib/reportUrl'
import { useVerifyItsYou } from '../components/security/VerifyItsYouDialog'
import { withPersonProof } from '../lib/personProof'

export function ApprovalsPage() {
  const [params, setParams] = useSearchParams()
  const focusId = params.get('id')
  // A deep link may name a request that was already answered: show them all then.
  const showAll = params.get('status') === 'all' || focusId != null
  const apps = useAppPresence()
  const { data, loading, error, errorCode, reload } = usePageData<{ approvals: Approval[] }>(
    `${APPROVALS_PATH}?status=${showAll ? 'all' : 'pending'}`,
  )
  const approvals = data?.approvals ?? []
  const pending = approvals.filter((a) => a.status === 'pending')
  const answered = approvals.filter((a) => a.status !== 'pending')
  // No app, no agent can ask for anything: "Nothing is waiting" would read as all clear (review r4).
  const noApps = apps === 'none' && approvals.length === 0

  const status =
    loading && !data
      ? 'Loading requests…'
      : pending.length === 0
        ? 'Nothing is waiting for your OK.'
        : `${pending.length} ${pending.length === 1 ? 'request is' : 'requests are'} waiting for your OK.`

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-approvals">
      <PageHeaderBar
        title="Waiting for your OK"
        description="Merges and fixes an agent asked for. Nothing happens until you approve it here."
        helpTitle="About approvals"
        helpWhatIsIt="An API key can ask Mushi Mushi to merge a fix's pull request or to start a fix. It cannot make it happen: a project member approves or declines each request here."
        helpUseCases={[
          'Let a coding agent propose a merge without letting it merge on its own',
          'See which key asked, and from which tool',
        ]}
        helpHowToUse="Read what was asked and approve or decline it. Approving runs it as you, with every merge check run again on the commit the key asked about. A request nobody answers expires after a day and never runs."
      />

      {noApps ? (
        <NoAppState purpose="approve the merges and fixes its agents ask for" />
      ) : (
        // With nothing waiting, the panel below says it once; the line stays for screen readers.
        <p className={approvals.length === 0 && !loading && !error ? 'sr-only' : 'text-sm text-fg'} role="status" data-testid="approvals-status">
          {status}
        </p>
      )}

      {error && (
        <ErrorAlert
          message={errorCode === 'APPROVALS_UNAVAILABLE' ? 'Requests could not be read. Try again in a minute.' : error}
          code={errorCode ?? undefined}
          onRetry={reload}
        />
      )}

      {!error && !loading && approvals.length === 0 && !noApps && (
        <EmptyState
          title="Nothing is waiting"
          description="When a coding agent or the CLI asks Mushi Mushi to merge a fix or start one, the request shows up here."
        />
      )}

      {pending.length > 0 && (
        <ul className="flex flex-col gap-3" aria-label="Waiting for your OK">
          {pending.map((a) => (
            <ApprovalRow key={a.id} approval={a} focused={a.id === focusId} onDecided={reload} />
          ))}
        </ul>
      )}

      {answered.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold text-fg">Answered</h2>
          <ul className="flex flex-col gap-2">
            {answered.map((a) => (
              <ApprovalRow key={a.id} approval={a} focused={a.id === focusId} onDecided={reload} />
            ))}
          </ul>
        </section>
      )}

      {!showAll && (
        <div>
          <Btn kind="open"
            size="sm"
            variant="ghost"
            onClick={() =>
              setParams((prev) => {
                const next = new URLSearchParams(prev)
                next.set('status', 'all')
                return next
              })
            }
          >
            Show answered requests
          </Btn>
        </div>
      )}
    </div>
  )
}

const STATUS_TONE: Record<Approval['status'], 'warn' | 'ok' | 'neutral' | 'danger'> = {
  pending: 'warn',
  approved: 'ok',
  declined: 'neutral',
  expired: 'neutral',
  failed: 'danger',
}

const STATUS_LABEL: Record<Approval['status'], string> = {
  pending: 'Waiting',
  approved: 'Approved',
  declined: 'Declined',
  expired: 'Expired',
  failed: 'Not done',
}

function ApprovalRow({ approval, focused, onDecided }: { approval: Approval; focused: boolean; onDecided: () => void }) {
  const proof = useVerifyItsYou()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState<'approve' | 'decline' | null>(null)
  const [answer, setAnswer] = useState<Approval | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  // ADR 0132: a merge waiting for a person's read of the diff says where to read it.
  const [failureNext, setFailureNext] = useState<ApprovalNextStep | null>(null)
  const ref = useRef<HTMLLIElement | null>(null)
  const toast = useToast()
  const shown = answer ?? approval
  const waiting = shown.status === 'pending'
  const next = failureNext ?? approvalNextStep(shown)

  useEffect(() => {
    if (focused) ref.current?.scrollIntoView?.({ block: 'center' })
  }, [focused])

  async function decide(decision: 'approve' | 'decline') {
    setBusy(decision)
    setFailure(null)
    setFailureNext(null)
    // R4-2: a high-risk merge's approval is refused (403 PERSON_PROOF_REQUIRED) until the person
    // verifies; the dialog opens on that answer and the approval is sent again.
    const viewed = await withPersonProof(
      proof.ask,
      { title: "Verify it's you: approve", action: 'approve a high-risk merge', items: [approval.summary], gate: true },
      async (withProof) => {
        const out = await decideApproval(approval.id, decision, reason, withProof)
        return { ok: out.ok, error: out.ok ? null : { code: out.code, message: out.message, reason: out.reason }, out }
      },
      { upfront: false },
    )
    setBusy(null)
    if (!viewed) return
    const res = viewed.out
    if (res.approval) setAnswer(res.approval)
    if (res.ok) {
      toast.success(decision === 'approve' ? 'Approved' : 'Declined', res.approval ? approvalOutcomeText(res.approval) : undefined)
    } else if (!res.approval || res.approval.status === 'pending') {
      // A refused action comes back on the row ("Approved, but not done: …"); say anything else here.
      setFailure(res.message)
      setFailureNext(res.next)
    }
    onDecided()
  }

  return (
    <li ref={ref} data-testid={`approval-${approval.id}`} data-focused={focused ? 'true' : undefined}>
      {proof.dialog}
      <Card className={`flex flex-col gap-2 p-3 ${focused ? 'ring-2 ring-brand' : ''}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 text-sm font-medium text-fg wrap-break-word">{shown.summary}</p>
          <Badge tone={STATUS_TONE[shown.status]}>{STATUS_LABEL[shown.status]}</Badge>
        </div>
        <p className="text-xs text-fg-muted">
          {approvalKindLabel(shown.kind)} · asked by {approvalRequester(shown)} · {formatRelative(shown.createdAt)}
          {waiting ? ` · expires ${formatRelative(shown.expiresAt)}` : ''}
        </p>
        {waiting ? (
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-48 flex-1">
              <Input
                label="Note (optional, kept in the audit log)"
                value={reason}
                maxLength={500}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
            <Btn kind={shown.kind === 'fix_merge' ? 'send' : 'fix'} glyph={shown.kind === 'fix_merge' ? 'merge' : 'wrench'} size="sm" variant="success" loading={busy === 'approve'} disabled={busy != null} onClick={() => void decide('approve')}>
              Approve
            </Btn>
            <Btn kind="destructive" glyph="stop" size="sm" variant="ghost" loading={busy === 'decline'} disabled={busy != null} onClick={() => void decide('decline')}>
              Decline
            </Btn>
          </div>
        ) : (
          <p className="text-xs text-fg-secondary" data-testid="approval-outcome">{approvalOutcomeText(shown)}</p>
        )}
        {failure && <Callout tone="danger">{failure}</Callout>}
        {next && (
          <div>
            <Btn kind="open" size="sm" variant="ghost" to={reportDetailPath(next.reportId, shown.projectId)} data-testid="approval-next-step">
              {next.label}
            </Btn>
          </div>
        )}
        {waiting && shown.kind === 'fix_merge' && (
          <p className="text-xs text-fg-muted">Approving merges it as you, after every merge check passes on the commit the key asked about.</p>
        )}
      </Card>
    </li>
  )
}
