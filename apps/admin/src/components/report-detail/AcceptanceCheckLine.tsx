/**
 * The bug page's acceptance check line (delegated decision D20, 2026-12-09): the report's
 * acceptance criteria, the check made from them, and what it can prove, in one dense block.
 * "Make an acceptance check" creates it and runs it once at once; it must fail before the fix
 * goes live to count. Hidden when there is nothing to show.
 */
import { useState } from 'react'
import { Btn } from '../ui'
import { apiFetchMutate } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { useToast } from '../../lib/toast'
import {
  ACCEPTANCE_STATE_LINE,
  MODE_LABEL,
  TONE_CLASS,
  canRunNow,
  offerLine,
  type AcceptanceCheckResponse,
  type AcceptanceMode,
} from '../../lib/acceptanceCheck'

const FAIL_WORDS: Readonly<Record<string, string>> = {
  NO_SITE_ADDRESS: "Set your app's web address in Settings first: the check runs against it.",
  NOT_RUNNABLE: "Mushi Mushi couldn't write a check the cloud runner can run on this page. It may need sign-in.",
  DAILY_LIMIT: 'This app made its 10 acceptance checks for today. Try again tomorrow.',
  ALREADY_EXISTS: 'This report already has an acceptance check.',
  NOT_READY: "Acceptance checks aren't set up on this server yet.",
  LLM_FAILED: "The AI couldn't write the check. Try again in a moment.",
  FORBIDDEN: "Viewers can't make acceptance checks.",
}

export function AcceptanceCheckLine({ projectId, reportId }: { projectId: string | null; reportId: string }) {
  const path = projectId ? `/v1/admin/projects/${projectId}/reports/${reportId}/acceptance-check` : null
  const { data, reload } = usePageData<AcceptanceCheckResponse>(path)
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  if (!projectId || !data || !data.ready) return null
  const check = data.check
  const offer = offerLine(data)
  if (!check && !offer) return null

  const run = async (label: string, steps: Array<() => Promise<{ ok: boolean; error?: { code?: string; message?: string } | null }>>, done: string) => {
    setBusy(true)
    for (const step of steps) {
      const res = await step()
      if (!res.ok) {
        setBusy(false)
        toast.error(`Could not ${label}.`, FAIL_WORDS[res.error?.code ?? ''] ?? res.error?.message ?? undefined)
        return
      }
    }
    setBusy(false)
    toast.success(done)
    reload()
  }
  const base = `/v1/admin/projects/${projectId}`
  const make = () => run('make the check', [() => apiFetchMutate(`${base}/reports/${reportId}/acceptance-check`, { method: 'POST', body: '{}' })], 'Acceptance check made. Its first run has started.')
  const runNow = (sid: string, approve: boolean) =>
    run(approve ? 'approve the check' : 'run the check', [
      ...(approve ? [() => apiFetchMutate(`${base}/qa-stories/${sid}`, { method: 'PATCH', body: JSON.stringify({ enabled: true }) })] : []),
      () => apiFetchMutate(`${base}/qa-stories/${sid}/run`, { method: 'POST', body: '{}' }),
    ], 'The check is running.')
  const setMode = (mode: AcceptanceMode) =>
    run('save the setting', [() => apiFetchMutate(`${base}/acceptance-checks/settings`, { method: 'PUT', body: JSON.stringify({ mode }) })], 'Saved.')

  const criteria = check?.criteria.length ? check.criteria : data.criteria
  const line = check ? ACCEPTANCE_STATE_LINE[check.state] : null
  return (
    <div className="mb-3 space-y-1 text-sm" data-testid="acceptance-check-line">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Acceptance check</span>
        {line ? (
          <span className={TONE_CLASS[line.tone]} data-state={check?.state}>
            <span aria-hidden="true">{line.mark} </span>
            {line.text}
          </span>
        ) : (
          <span className="text-fg-secondary">{offer}</span>
        )}
        {!check && data.siteAddressSet && (
          <Btn kind="run" size="sm" variant="ghost" loading={busy} onClick={() => void make()} title="Uses your AI budget once, then runs daily in the cloud">
            Make an acceptance check
          </Btn>
        )}
        {check?.state === 'needs_approval' && (
          <Btn kind="run" size="sm" variant="ghost" loading={busy} onClick={() => void runNow(check.id, true)}>
            Approve and run
          </Btn>
        )}
        {check && canRunNow(check) && (
          <Btn kind="run" size="sm" variant="ghost" loading={busy} onClick={() => void runNow(check.id, false)}>
            Run now
          </Btn>
        )}
      </div>
      {criteria.length > 0 && (
        <details className="text-fg-secondary">
          <summary className="cursor-pointer select-none">
            {data.criteriaFrom === 'expected' && !check?.criteria.length ? 'What the reporter expected' : `Criteria (${criteria.length})`}
            {check?.targetUrl ? <span className="text-fg-muted"> · checks {check.targetUrl}</span> : null}
          </summary>
          <ul className="ml-4 list-disc">
            {criteria.map((c) => <li key={c}>{c}</li>)}
          </ul>
          <label className="mt-1 flex items-center gap-2 text-xs">
            Make one at triage
            <select
              aria-label="Make an acceptance check at triage"
              className="rounded border px-1 py-0.5 text-xs"
              value={data.mode}
              disabled={busy}
              onChange={(e) => void setMode(e.target.value as AcceptanceMode)}
            >
              {(Object.keys(MODE_LABEL) as AcceptanceMode[]).map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
            </select>
          </label>
        </details>
      )}
    </div>
  )
}
