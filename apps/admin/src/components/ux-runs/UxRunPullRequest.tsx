/**
 * FILE: apps/admin/src/components/ux-runs/UxRunPullRequest.tsx
 * PURPOSE: The draft PR the studio opened from a UX run's branch: its state,
 *          required checks and whether it can merge, plus a "Merge to <base>"
 *          button behind an in-page confirmation. Nothing merges on its own
 *          (ADR 0017): a person reads the confirmation and clicks Confirm.
 *
 * Data: GET  /v1/admin/projects/:pid/ux-runs/:localRunId/pull-request
 *       POST /v1/admin/projects/:pid/ux-runs/:localRunId/merge { method }
 * Polls the PR every 30 s while a check is still running.
 * The server runs every merge gate on the PR head (ADR 0088); a refusal lists
 * them, and an owner or admin can merge anyway with a reason.
 */

import { useEffect, useRef, useState } from 'react'
import { Badge, Btn, Callout, SelectField } from '../ui'
import { StatusMark, type RunStatus } from '../signal/StatusMark'
import { IconExternalLink } from '../icons'
import { PR_STATE_TONE_KEY } from '../../lib/chipTone'
import { apiFetchMutate } from '../../lib/supabase'
import { useEntitlements } from '../../lib/useEntitlements'
import { usePageData } from '../../lib/usePageData'
import { uxMergeBlocker, uxRequiredChecks, type UxCheckResult, type UxPullRequest, type UxRunListItem } from '../../lib/uxRuns'
import { mergeRefusalFrom, type MergeRefusal } from '../../lib/mergeGates'
import { asUserRetry } from '../../lib/userRetry'
import { MergeGateRefusal } from '../fixes/MergeGateRefusal'
import { HelpNote } from '../ui/HelpNote'

type MergeMethod = 'squash' | 'merge' | 'rebase'
type PrState = UxPullRequest['state']

const POLL_MS = 30_000

const STATE_META: Record<PrState, { label: string; tone: (typeof PR_STATE_TONE_KEY)[PrState] }> = {
  draft: { label: 'Draft', tone: PR_STATE_TONE_KEY.draft },
  open: { label: 'Open', tone: PR_STATE_TONE_KEY.open },
  merged: { label: 'Merged', tone: PR_STATE_TONE_KEY.merged },
  closed: { label: 'Closed', tone: PR_STATE_TONE_KEY.closed },
}

const CHECK_META: Record<UxCheckResult, { mark: RunStatus; label: string }> = {
  pass: { mark: 'passed', label: 'passed' },
  fail: { mark: 'failed', label: 'failing' },
  pending: { mark: 'running', label: 'running' },
}

const METHOD_PHRASE: Record<MergeMethod, string> = {
  squash: 'a squash merge',
  merge: 'a merge commit',
  rebase: 'a rebase',
}

interface Props {
  projectId: string
  runId: string
  run: Pick<UxRunListItem, 'pr_url' | 'pr_number' | 'pr_state'>
  /** This is the page's first action: its button is the filled one. */
  first: boolean
  /** Called after GitHub merged the PR, so the page can refresh the run. */
  onMerged: () => void
}

export function UxRunPullRequest({ projectId, runId, run, first, onMerged }: Props) {
  const base = `/v1/admin/projects/${projectId}/ux-runs/${runId}`
  const { canEditProject } = useEntitlements()
  const mergedOnRow = run.pr_state === 'merged'
  // Fetched once even when merged, for the title and base branch; polling stays off then.
  const pr = usePageData<UxPullRequest>(`${base}/pull-request`)
  const [confirming, setConfirming] = useState(false)
  const [method, setMethod] = useState<MergeMethod>('squash')
  const [merging, setMerging] = useState(false)
  const [mergedHere, setMergedHere] = useState(false)
  const [mergeError, setMergeError] = useState<string | null>(null)
  const [refusal, setRefusal] = useState<MergeRefusal | null>(null)
  const [override, setOverride] = useState(false)
  const [overrideReason, setOverrideReason] = useState('')
  const inFlight = useRef(false)

  const data = pr.data
  const state: PrState | null = mergedOnRow || mergedHere ? 'merged' : (data?.state ?? null)
  const checks = data ? uxRequiredChecks(data.checks) : []
  const polling = !mergedHere && (state === 'draft' || state === 'open') && checks.some((c) => c.result === 'pending')
  const { reload } = pr

  useEffect(() => {
    if (!polling) return
    const id = window.setInterval(reload, POLL_MS)
    return () => window.clearInterval(id)
  }, [polling, reload])

  const number = data?.number ?? run.pr_number
  const url = data?.url ?? run.pr_url ?? undefined
  const baseRef = data?.baseRef ?? 'the default branch'
  const blocker = state === 'merged' ? null : data ? uxMergeBlocker(data) : (pr.errorMessage ?? pr.error ?? 'Checking the PR on GitHub…')

  const mayMerge = first && canEditProject && blocker == null && !confirming

  async function merge() {
    if (inFlight.current) return
    inFlight.current = true
    setMerging(true)
    setMergeError(null)
    const res = await apiFetchMutate<{ merged: boolean; alreadyMerged: boolean; sha?: string; message?: string }>(`${base}/merge`, {
      method: 'POST',
      // An owner or admin merging past a refused gate sends the reason (ADR 0088).
      body: JSON.stringify(override ? { method, override: true, overrideReason: overrideReason.trim() } : { method }),
    })
    inFlight.current = false
    setMerging(false)
    if (res.ok && (res.data?.merged || res.data?.alreadyMerged)) {
      setMergedHere(true)
      setConfirming(false)
      setRefusal(null)
      onMerged()
      return
    }
    const refused = mergeRefusalFrom(res)
    if (refused && refused.gates.length > 0) {
      setRefusal(refused)
      setMergeError(null)
      return
    }
    setMergeError((res.ok ? res.data?.message : res.error?.message) ?? 'GitHub did not merge the PR.')
    // A rejection usually means a check or mergeability changed; show the current state.
    reload()
  }

  return (
    <div className="flex min-w-0 flex-col gap-2 text-sm" data-testid="ux-run-pr">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <a href={url} target="_blank" rel="noreferrer" className="inline-flex min-w-0 items-center gap-1 text-sm font-semibold text-fg hover:underline">
          <span className="truncate" title={data?.title ?? undefined}>
            PR #{number ?? '?'}
            {data?.title ? ` ${data.title}` : ''}
          </span>
          <IconExternalLink className="h-3 w-3 shrink-0" />
        </a>
        {state && <Badge tone={STATE_META[state].tone}>{STATE_META[state].label}</Badge>}
      </div>

      {state !== 'merged' && data && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-fg-secondary">
          {checks.length === 0 ? (
            <p>{baseRef} has no required checks.</p>
          ) : (
            <ul className="flex flex-wrap items-center gap-x-4 gap-y-1" aria-label="Required checks">
              {checks.map((c) => (
                <li key={c.name} className="flex items-center gap-1.5">
                  <StatusMark status={CHECK_META[c.result].mark} />
                  {c.url ? (
                    <a href={c.url} target="_blank" rel="noreferrer" className="text-fg hover:underline">{c.name}</a>
                  ) : (
                    <span className="text-fg">{c.name}</span>
                  )}
                  <span>{CHECK_META[c.result].label}</span>
                </li>
              ))}
            </ul>
          )}
          <p>
            {data.mergeable === true ? 'GitHub can merge it.' : data.mergeable === false ? 'GitHub cannot merge it yet.' : 'GitHub is still working out whether it can merge.'}
            {polling ? ' Checking again every 30 seconds.' : ''}
          </p>
        </div>
      )}

      {state === 'merged' ? (
        <Callout tone="ok">Merged{data?.baseRef ? ` into ${data.baseRef}` : ''}. Your repository’s CI runs on it now.</Callout>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {canEditProject ? <Btn kind="send" glyph="merge" size="md" variant={mayMerge ? 'primary' : 'ghost'} disabled={blocker != null || merging} aria-expanded={confirming} onClick={() => { setConfirming(true); setMergeError(null); setRefusal(null); setOverride(false); setOverrideReason('') }}>
            Merge to {baseRef}
          </Btn> : null}
          {url ? <Btn kind="open" size="md" variant={first && !confirming && !mayMerge ? 'primary' : 'ghost'} href={url}>
            Read it on GitHub
          </Btn> : null}
          {blocker && <span className="text-fg-secondary">{blocker}</span>}
          {/* GitHub hiccups clear on their own; a missing PR or connection does not. */}
          {!data && pr.error && pr.errorCode !== 'NO_PR' && pr.errorCode !== 'GITHUB_NOT_CONNECTED' && (
            <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={() => asUserRetry(reload)}>Try again</Btn>
          )}
        </div>
      )}

      {confirming && state !== 'merged' && blocker == null && (
        <Callout tone="warn">
          <div className="flex flex-col gap-2">
            <HelpNote>
              Merge PR #{number} into {baseRef} with {METHOD_PHRASE[method]}? Your repository’s CI runs on {baseRef} after the merge; for a mobile app this can start a store release.
            </HelpNote>
            <div className="flex flex-wrap items-end gap-2">
              <SelectField label="Merge method" value={method} disabled={merging} onChange={(e) => setMethod(e.target.value as MergeMethod)}>
                <option value="squash">Squash</option>
                <option value="merge">Merge commit</option>
                <option value="rebase">Rebase</option>
              </SelectField>
              <Btn kind="send" glyph="merge" size="sm" variant="primary" loading={merging} disabled={merging || (override && !overrideReason.trim())} onClick={() => void merge()}>
                {merging ? 'Merging…' : override ? 'Merge anyway' : 'Confirm merge'}
              </Btn>
              <Btn kind="quiet" size="sm" variant="ghost" disabled={merging} onClick={() => setConfirming(false)}>
                Cancel
              </Btn>
            </div>
            {refusal && (
              <MergeGateRefusal
                refusal={refusal}
                override={override}
                reason={overrideReason}
                onOverrideChange={setOverride}
                onReasonChange={setOverrideReason}
              />
            )}
          </div>
        </Callout>
      )}

      {mergeError && <Callout tone="danger">{mergeError}</Callout>}
    </div>
  )
}
