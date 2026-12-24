/**
 * FILE: apps/admin/src/components/signoffs/SampleReading.tsx
 * PURPOSE: Sign-offs' way through the low and medium risk pile (ADR 0142, owner's review r5): read a few
 *          picked at random instead of all of them, with what that proves said before you start. The
 *          claim is the server's; one faulty fix ends it, and then the rest is read. High and unknown
 *          risk are never in a sample. Accepting the rest needs "Verify it's you" and is never a read.
 */

import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { useEntitlements } from '../../lib/useEntitlements'
import { useState } from 'react'
import { Btn, InfoHint } from '../ui'
import { BarCell } from '../signal/BarCell'
import { useVerifyItsYou } from '../security/VerifyItsYouDialog'
import { withPersonProof } from '../../lib/personProof'
import { acceptSampleRequest, sampleClaim, startSampleRequest, type SampleRun, type SampleView } from '../../lib/heldSample'

export function SampleReading({ projectId, view, onShow, onChanged }: { projectId: string; view: SampleView; onShow: () => void; onChanged: () => void }) {
  const proof = useVerifyItsYou()
  // Starting a sample and accepting the rest are an owner's or admin's (held-fixes.ts).
  const maySettle = mayManageActiveOrg(useEntitlements().projectRole)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { run } = view
  if (!run && (view.population === 0 || !maySettle)) return null

  const start = async (limit: number) => {
    setBusy(true)
    setError(null)
    const res = await startSampleRequest(projectId, limit)
    setBusy(false)
    if (!res.ok) {
      setError(res.error?.message ?? 'The sample did not start.')
      return
    }
    onShow()
    onChanged()
  }
  const accept = async (r: SampleRun) => {
    setBusy(true)
    setError(null)
    const rest = r.population - r.sampleSize
    const res = await withPersonProof(
      proof.ask,
      {
        title: rest > 0 ? `Verify it's you: accept ${rest} without reading` : "Verify it's you: finish the sample",
        action: 'accept fixes nobody read',
        items: [rest > 0 ? `${rest} low and medium risk ${rest === 1 ? 'fix' : 'fixes'} nobody read: ${sampleClaim(r)}` : `Every fix of the sample was read`],
        gate: true,
      },
      (withProof) => acceptSampleRequest(projectId, r.id, withProof),
    )
    setBusy(false)
    if (!res) return
    if (!res.ok) {
      setError(res.error?.message ?? 'The fixes were not accepted.')
      return
    }
    onChanged()
  }

  return (
    <div className="flex flex-col gap-2 border-t border-rule-subtle pt-2 text-sm text-fg" data-testid="sign-offs-sample" data-state={run?.state ?? 'none'}>
      {proof.dialog}
      {!run ? (
        <>
          <p>
            {`${view.population} low and medium risk ${view.population === 1 ? 'fix waits' : 'fixes wait'} unread. Read a few picked at `}
            {/* The sign stays with the last word: on a phone it stood alone on a line. */}
            <span className="whitespace-nowrap">
              random:{' '}
              <InfoHint content="Mushi Mushi picks the fixes. If you read each one and none is faulty, that limits how many of the rest can be. One faulty fix ends it: then read the rest. High and unknown risk are never in a sample." />
            </span>
          </p>
          <ul className="flex flex-wrap gap-x-5 gap-y-1">
            {view.options.map((o) => (
              <li key={o.limit} className="flex flex-wrap items-center gap-2">
                <Btn kind="open" size="sm" variant="ghost" disabled={busy} onClick={() => void start(o.limit)} data-testid={`sign-offs-sample-start-${Math.round(o.limit * 100)}`}>
                  {`Read ${o.sampleSize}`}
                </Btn>
                <span className="text-fg-secondary">{`if none is faulty: ${sampleClaim({ population: view.population, ...o })}`}</span>
              </li>
            ))}
          </ul>
        </>
      ) : run.state === 'fault_found' ? (
        <p className="text-warn-foreground">One sampled fix needed a fix, so the sample proves nothing. Read the rest.</p>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <BarCell value={run.readCount} max={Math.max(run.sampleSize, 1)} tone={run.state === 'ready' ? 'ok' : 'info'} text={`${run.readCount} of ${run.sampleSize} read`} label="Fixes of the sample you read" widthClass="w-16" />
          <span data-testid="sign-offs-sample-claim">
            {run.state === 'ready' ? `None is faulty: ${sampleClaim(run)}.` : `If none is faulty: ${sampleClaim(run)}. Nothing is proven yet.`}
          </span>
          {run.state === 'ready' && maySettle ? (
            <Btn kind="save" size="sm" loading={busy} onClick={() => void accept(run)} data-testid="sign-offs-sample-accept">
              {run.population > run.sampleSize ? `Accept the other ${run.population - run.sampleSize} without reading` : 'Finish the sample'}
            </Btn>
          ) : (
            <Btn kind="open" size="sm" variant="ghost" onClick={onShow}>
              Show the sample
            </Btn>
          )}
        </div>
      )}
      {error ? (
        <p className="text-danger" role="status">
          {error}
        </p>
      ) : null}
    </div>
  )
}
