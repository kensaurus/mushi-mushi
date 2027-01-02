/**
 * FILE: apps/admin/src/components/fixes/ReleaseRollbackList.tsx
 * PURPOSE: The releases that merged in the last day, each with "Roll back"
 *          (ADR 0102): one revert PR for the whole release, and a redeploy of
 *          the commit before it when the app set a deploy workflow. A confirm
 *          says what will happen and asks why (kept in the audit log); the
 *          result lists every step. Owner/admin only; asked twice, the server
 *          returns the first rollback instead of deploying again.
 */

import { useState } from 'react'
import { Btn, Input, RelativeTime } from '../ui'
import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { useEntitlements } from '../../lib/useEntitlements'
import { prLink, type ReleaseTrain } from '../../lib/mergeQueue'
import { rollbackRelease, type RollbackResult } from '../../lib/qualityGate'
import { RollbackResultView } from './RollbackResultView'

interface Props {
  trains: ReleaseTrain[]
  /** The app's deploy workflow; null when "Roll back" can only open a revert PR. */
  rollbackWorkflow: string | null
}

export function ReleaseRollbackList({ trains, rollbackWorkflow }: Props) {
  const mayRollBack = mayManageActiveOrg(useEntitlements().projectRole)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [results, setResults] = useState<Record<string, RollbackResult>>({})
  const [reason, setReason] = useState('')
  const released = trains.filter((t) => t.state === 'merged')
  if (released.length === 0) return null

  const run = async (t: ReleaseTrain) => {
    setConfirming(null)
    setBusy(t.id)
    const res = await rollbackRelease(t.id, reason.trim(), t.merge_sha ?? '')
    // Refused or no answer: the reason stays for the next try.
    if (res.ok && res.data?.ok) setReason('')
    setBusy(null)
    setResults((r) => ({
      ...r,
      [t.id]: res.ok && res.data ? res.data : { ok: false, headline: res.error?.message ?? 'The rollback could not start.', steps: [], revertPrUrl: null, deployRunUrl: null },
    }))
  }

  return (
    <div className="space-y-1" data-testid="release-rollbacks">
      <p className="text-xs font-semibold text-fg-secondary">Released in the last day</p>
      <ul className="divide-y divide-edge-subtle">
        {released.map((t) => {
          const n = t.members.length
          const result = results[t.id]
          return (
            <li key={t.id} className="space-y-1 py-1.5 text-2xs" data-testid={`release-${t.id}`}>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {t.pr_number ? (
                  <a href={prLink({ repo: t.repo, pr_number: t.pr_number })} target="_blank" rel="noreferrer" className="min-w-0 wrap-anywhere text-fg-secondary hover:text-fg hover:underline">
                    {t.repo}#{t.pr_number}
                  </a>
                ) : (
                  <span className="text-fg-secondary">{t.repo}</span>
                )}
                <span className="text-fg-muted">
                  {n} {n === 1 ? 'fix' : 'fixes'} · merged {t.merged_at ? <RelativeTime value={t.merged_at} /> : null}
                </span>
                {mayRollBack && !result?.revertPrUrl && confirming !== t.id && (
                  <Btn kind="send" glyph="undo" size="sm" variant="ghost" className="ml-auto" onClick={() => setConfirming(t.id)} loading={busy === t.id} disabled={busy !== null} data-testid={`release-${t.id}-rollback`}>
                    Roll back
                  </Btn>
                )}
              </div>
              {confirming === t.id && (
                <div className="space-y-1 rounded-sm border border-danger/40 p-2" data-testid={`release-${t.id}-confirm`}>
                  <p className="text-fg">
                    {rollbackWorkflow
                      ? `Redeploy the version before this release now (${rollbackWorkflow}), and open one pull request that reverts its ${n} ${n === 1 ? 'fix' : 'fixes'} so the code matches?`
                      : `Open one pull request that reverts this release's ${n} ${n === 1 ? 'fix' : 'fixes'}? The live app changes when you merge it. To redeploy at once, set a deploy workflow under Quality gate.`}
                  </p>
                  <Input
                    id={`release-${t.id}-reason`}
                    label="Why roll it back? (kept in the audit log)"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    maxLength={300}
                    data-testid={`release-${t.id}-reason`}
                  />
                  {!t.merge_sha && <p className="text-warn-foreground">Reload the page: this release&apos;s merge commit is not loaded yet.</p>}
                  <div className="flex gap-1.5">
                    <Btn kind="send" glyph="undo" size="sm" variant="danger" disabled={reason.trim().length < 3 || !t.merge_sha} onClick={() => void run(t)} data-testid={`release-${t.id}-rollback-go`}>
                      Roll back this release
                    </Btn>
                    <Btn kind="quiet" size="sm" variant="ghost" onClick={() => setConfirming(null)}>
                      Keep it
                    </Btn>
                  </div>
                </div>
              )}
              {result && <RollbackResultView result={result} testId={`release-${t.id}-result`} />}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
