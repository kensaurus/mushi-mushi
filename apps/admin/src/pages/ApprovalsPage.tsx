/**
 * FILE: apps/admin/src/pages/ApprovalsPage.tsx
 * PURPOSE: "Waiting for your OK" (ADR 0088). An API key (a coding agent over
 *          MCP, the CLI, a script) can ask Mushi to merge a fix or start a
 *          fix, but only a person here makes it happen. Approving runs the
 *          action as you, with every merge check run again on the exact
 *          commit the key asked about; declining stops it. Settings an agent
 *          suggests (ADR 0170) wait here too, as one plan (SetupPlanRow).
 *
 * Deep link: /approvals?id=<id> (the link the server gives the key) opens
 * with that request highlighted, answered or not.
 *
 * Data: GET  /v1/admin/approvals?status=pending|all
 *       POST /v1/admin/approvals/:id/approve | /decline { reason? }
 */

import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { useFixGate } from '../lib/fixGate'
import { NoAppState, useAppPresence } from '../components/NoAppState'
import { SetupPlanRow } from '../components/SetupPlanRow'
import { CopyPromptButton } from '../components/gates/CopyFixPromptButton'
import { setupRequest } from '../lib/setupPlan'
import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { panelIcon } from '../components/ui/titleIcons'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { Badge, Btn, Callout, EmptyState, ErrorAlert, Input, PanelGroup, Section } from '../components/ui'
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

  const rowOf = (a: Approval) =>
    a.kind === 'settings_setup' ? (
      <SetupPlanRow
        key={a.id}
        approval={a}
        focused={a.id === focusId}
        onDecided={reload}
        // Stay on the plan that was pressed, so its undo is right there.
        onPressed={() => setParams((prev) => { const next = new URLSearchParams(prev); next.set('id', a.id); return next }, { replace: true })}
      />
    ) : (
      <ApprovalRow key={a.id} approval={a} focused={a.id === focusId} onDecided={reload} />
    )

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-approvals">
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={null}
        title="Waiting for your OK"
        description="Merges, fixes and settings an agent asked for. Nothing happens until you approve it here."
        helpTitle="About approvals"
        helpWhatIsIt="An API key can ask Mushi Mushi to merge a fix's pull request or to start a fix, and an agent can suggest settings for your app. It cannot make it happen: a person approves or declines each request here."
        helpUseCases={[
          'Let a coding agent propose a merge without letting it merge on its own',
          'Tell your agent how you want the app set up, see before and after here, and press once',
          'See which key asked, and from which tool',
        ]}
        helpHowToUse="Read what was asked and approve or decline it. Approving runs it as you, with every merge check run again on the commit the key asked about. A request nobody answers expires after a day and never runs."
      />
      </div>

      {noApps ? (
        <NoAppState purpose="approve the merges, fixes and settings its agents ask for" />
      ) : (
        // With nothing waiting, the panel below says it once; the line stays for screen readers.
        // With requests waiting, the panel's own heading says it.
        <p className={pending.length > 0 || (approvals.length === 0 && !loading && !error) ? 'sr-only' : 'text-sm text-fg'} role="status" data-testid="approvals-status">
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
          description="When a coding agent or the CLI asks Mushi Mushi to merge a fix, start one or change your settings, the request shows up here. To set your app up in one go, copy this request, paste it to your agent and add what you want."
          action={<CopyPromptButton text={setupRequest()} label="Copy the request" testId="approvals-copy-setup-request" />}
        />
      )}

      {/* One panel, a rule between requests: a box around each one was a card per row (ADR 0147). */}
      {approvals.length > 0 && (
        <PanelGroup>
          {pending.length > 0 && (
            <Section title={`${pending.length} ${pending.length === 1 ? 'request' : 'requests'} waiting for your OK`} icon={panelIcon('Waiting for your OK')}>
              <ReadOnlyLine />
              <ul className="flex flex-col divide-y divide-rule-subtle" aria-label="Waiting for your OK">
                {pending.map(rowOf)}
              </ul>
              {pending.some((a) => a.kind === 'fix_merge') && (
                <p className="text-xs text-fg-secondary">Approving a merge runs it as you, once every merge check passes on that commit.</p>
              )}
            </Section>
          )}
          {answered.length > 0 && (
            <Section title="Answered">
              <ul className="flex flex-col divide-y divide-rule-subtle">
                {answered.map(rowOf)}
              </ul>
            </Section>
          )}
        </PanelGroup>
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
  // The server takes the answer of an owner, admin or member of the request's own app (canApprove).
  const mayAnswer = useFixGate(approval.projectId) === 'can'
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
    <li
      ref={ref}
      data-testid={`approval-${approval.id}`}
      data-focused={focused ? 'true' : undefined}
      // The request a link named.
      className={`flex flex-col gap-1.5 py-2.5 ${focused ? 'row-chosen px-3' : ''}`}
    >
      {proof.dialog}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 text-sm font-medium text-fg wrap-break-word">{shown.summary}</p>
          <Badge tone={STATUS_TONE[shown.status]}>{STATUS_LABEL[shown.status]}</Badge>
        </div>
        <p className="text-xs text-fg-secondary">
          {approvalKindLabel(shown.kind)} · asked by {approvalRequester(shown)} · {formatRelative(shown.createdAt)}
          {waiting ? ` · expires ${formatRelative(shown.expiresAt)}` : ''}
        </p>
        {waiting && !mayAnswer ? null : waiting ? (
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-48 flex-1 max-sm:basis-full">
              <Input
                label="Note (optional, kept in the audit log)"
                value={reason}
                maxLength={500}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
            <Btn kind="send" glyph="check" size="sm" variant="success" loading={busy === 'approve'} disabled={busy != null} onClick={() => void decide('approve')}>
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
    </li>
  )
}
