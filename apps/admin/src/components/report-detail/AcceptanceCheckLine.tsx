/**
 * The bug page's acceptance check line (delegated decision D20, 2026-12-09): the report's
 * acceptance criteria, the check made from them, and what it can prove, in one dense block.
 * "Make an acceptance check" creates it and runs it once at once; it must fail before the fix
 * goes live to count. A check counts only once a person approves it ("Approve", which also runs
 * one waiting in review), made here or at triage. Since 2026-12-11 the approval goes through
 * "Verify it's you" first (a passkey or authenticator check, no way past it): an agent driving
 * the browser cannot approve. The triage setting lives in Settings → Web tools; this block links
 * there. Hidden when there is nothing to show.
 */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Btn } from '../ui'
import { apiFetchMutate } from '../../lib/supabase'
import { automationField } from '../../lib/automatedBrowser'
import { withPersonProof } from '../../lib/personProof'
import { useVerifyItsYou } from '../security/VerifyItsYouDialog'
import { useFollowRun } from '../../lib/useFollowRun'
import { usePageData } from '../../lib/usePageData'
import { LINK_ACCENT } from '../../lib/chipTone'
import { RunLine } from '../signal/RunLine'
import { useToast } from '../../lib/toast'
import {
  ACCEPTANCE_STATE_LINE,
  MODE_NAME,
  NEEDS_PERSON_LINE,
  TONE_CLASS,
  canRunNow,
  needsPersonApproval,
  offerLine,
  type AcceptanceCheckResponse,
} from '../../lib/acceptanceCheck'
import { ACCEPTANCE_CHECKS_HREF } from '../../lib/settingsTabs'

const FAIL_WORDS: Readonly<Record<string, string>> = {
  NO_SITE_ADDRESS: "Set your app's web address in Settings first: the check runs against it.",
  NOT_RUNNABLE: "Mushi Mushi couldn't write a check the cloud runner can run on this page. It may need sign-in.",
  DAILY_LIMIT: 'This app made its 10 acceptance checks for today. Try again tomorrow.',
  ALREADY_EXISTS: 'This report already has an acceptance check.',
  NOT_READY: "Acceptance checks aren't set up on this server yet.",
  LLM_FAILED: "The AI couldn't write the check. Try again in a moment.",
  FORBIDDEN: "Viewers can't make or approve acceptance checks.",
}

/** Longer than one cloud run can take. */
const RUN_LIMIT_MS = 10 * 60_000

/** `byPerson` false: a check, Sentry or an alarm filed the report, so there is no reporter to name. */
export function AcceptanceCheckLine({ projectId, reportId, byPerson = true }: { projectId: string | null; reportId: string; byPerson?: boolean }) {
  const path = projectId ? `/v1/admin/projects/${projectId}/reports/${reportId}/acceptance-check` : null
  const { data, reload } = usePageData<AcceptanceCheckResponse>(path)
  const toast = useToast()
  const proof = useVerifyItsYou()
  const [busy, setBusy] = useState(false)
  // A run has ended when the check has another result than before the press.
  const was = data?.check
  const resultNow = data ? `${was?.firstResult?.at ?? ''} ${was?.lastAfterLive?.finished_at ?? ''} ${was?.state === 'cannot_run'}` : undefined
  const checkRun = useFollowRun({ mark: resultNow, read: reload, limitMs: RUN_LIMIT_MS })
  if (!projectId || !data || !data.ready) return null
  const check = data.check
  const offer = offerLine(data, byPerson)
  if (!check && !offer) return null

  type StepResult = { ok: boolean; error?: { code?: string; message?: string } | null }
  // A step answers null when the person cancelled: nothing was sent, nothing to say.
  const run = async (label: string, steps: Array<() => Promise<StepResult | null>>, done: string, startsRun = true) => {
    setBusy(true)
    for (const step of steps) {
      const res = await step()
      if (!res) {
        setBusy(false)
        return
      }
      if (!res.ok) {
        setBusy(false)
        toast.error(`Could not ${label}.`, FAIL_WORDS[res.error?.code ?? ''] ?? res.error?.message ?? undefined)
        return
      }
    }
    setBusy(false)
    toast.success(done)
    if (startsRun) checkRun.start(resultNow)
    reload()
  }
  const base = `/v1/admin/projects/${projectId}`
  const make = () => run('make the check', [() => apiFetchMutate(`${base}/reports/${reportId}/acceptance-check`, { method: 'POST', body: '{}' })], 'Acceptance check made. Its first run has started. Approve it so it counts.')
  const runNow = (sid: string) =>
    run('run the check', [() => apiFetchMutate(`${base}/qa-stories/${sid}/run`, { method: 'POST', body: '{}' })], 'The check is running.')
  // Records who approved it and when; a check with no first result yet also runs once now. The
  // server refuses an approval without a person's fresh check, so ask for it first, in one step.
  const approve = (waiting: boolean, name: string) =>
    run('approve the check', [() => withPersonProof(
      proof.ask,
      { title: "Verify it's you: approve the acceptance check", action: 'approve an acceptance check', items: [name], gate: true },
      (withProof) => apiFetchMutate(`${base}/reports/${reportId}/acceptance-check/approve`, {
        method: 'POST',
        body: JSON.stringify({ ...(withProof ? { personProof: true } : {}), ...automationField() }),
      }),
    )],
      waiting ? 'Approved. Its first run has started.' : 'Approved. It now counts.', waiting)

  const criteria = check?.criteria.length ? check.criteria : data.criteria
  const line = check ? ACCEPTANCE_STATE_LINE[check.state] : null
  return (
    <div className="layout-section space-y-1.5 text-sm" data-testid="acceptance-check-line">
      {proof.dialog}
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">Acceptance check</h3>
        {line ? (
          <span className={TONE_CLASS[line.tone]} data-state={check?.state}>
            <span aria-hidden="true">{line.mark} </span>
            {line.text}
          </span>
        ) : (
          <span className="text-fg-secondary">{offer}</span>
        )}
        {check && needsPersonApproval(check) && (
          <span className="text-warn" data-testid="acceptance-needs-person">{NEEDS_PERSON_LINE}</span>
        )}
        {!check && data.siteAddressSet && data.canApprove && (
          <Btn kind="run" size="sm" variant="ghost" loading={busy} onClick={() => void make()} title="Uses your AI budget once, then runs daily in the cloud">
            Make an acceptance check
          </Btn>
        )}
        {check && data.canApprove && (check.state === 'needs_approval' || needsPersonApproval(check)) && (
          <Btn kind="run" size="sm" variant="ghost" loading={busy} disabled={busy || (!check.firstResult && checkRun.state === 'running')} onClick={() => void approve(!check.firstResult, check.name)} data-testid="acceptance-approve">
            {check.state === 'needs_approval' ? 'Approve and run' : 'Approve'}
          </Btn>
        )}
        {check && canRunNow(check) && data.canApprove && (
          <Btn kind="run" size="sm" variant="ghost" loading={busy} disabled={busy || checkRun.state === 'running'} onClick={() => void runNow(check.id)}>
            Run now
          </Btn>
        )}
      </div>
      <RunLine
        testId="acceptance-run"
        state={checkRun.state}
        running="This check runs now. What it finds shows here by itself."
        ended={{ status: 'idle', text: 'The run has ended. The line above says what it showed.' }}
        late={<>No result after 10 minutes. <Link to={check ? `/qa-coverage?story=${check.id}` : '/qa-coverage'} className={LINK_ACCENT}>See its runs in Robot tests</Link>.</>}
      />
      {criteria.length > 0 && (
        <details className="text-fg-secondary">
          <summary className="cursor-pointer select-none">
            {data.criteriaFrom === 'expected' && !check?.criteria.length ? (byPerson ? 'What the reporter expected' : 'What the report expected') : `Criteria (${criteria.length})`}
            {check?.targetUrl ? <span className="text-fg-muted"> · checks {check.targetUrl}</span> : null}
          </summary>
          <ul className="ml-4 list-disc">
            {criteria.map((c) => <li key={c}>{c}</li>)}
          </ul>
          <p className="mt-1 text-xs text-fg-muted">
            Made at triage: {MODE_NAME[data.mode]}.{' '}
            <Link to={ACCEPTANCE_CHECKS_HREF} className="underline hover:text-fg-secondary">Change in Settings</Link>
          </p>
        </details>
      )}
    </div>
  )
}
