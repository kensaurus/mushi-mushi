/**
 * FILE: apps/admin/src/components/upkeep/UpkeepAlong.tsx
 * PURPOSE: "Take the upkeep along" on the merge queue (ADR 0161): one line per app with one press, so the small
 *          changes go out with the app's fixes. The server decides what can go and what the press does.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Btn } from '../ui'
import type { useVerifyItsYou } from '../security/VerifyItsYouDialog'
import { pluralizeWithCount } from '../../lib/format'
import { queueMerges } from '../../lib/mergeQueue'
import { useToast } from '../../lib/toast'
import { closeUpkeepRun, type UpkeepOffer } from '../../lib/upkeep'

interface Props {
  /** Absent from a server without upkeep. */
  offers: readonly UpkeepOffer[] | undefined
  projectId: string
  ask: ReturnType<typeof useVerifyItsYou>['ask']
  onDone: () => void
}

export function UpkeepAlong({ offers, projectId, ask, onDone }: Props) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const offer = offers?.find((o) => o.projectId === projectId)
  if (!offer) return null
  const what = `${pluralizeWithCount(offer.changes, 'upkeep change')}, ${pluralizeWithCount(offer.lines, 'line')}${offer.commit ? `, up to ${offer.commit.slice(0, 7)}` : ''}`

  /** Null when it went; otherwise why not. */
  const send = async (): Promise<string | null | 'cancelled'> => {
    if (offer.press === 'close') {
      const res = await closeUpkeepRun(projectId, 'release', offer.commit)
      return res.ok ? null : (res.error?.message ?? 'Try again.')
    }
    const answer = await ask({ title: "Verify it's you: queue the upkeep", action: 'queue the upkeep', items: [`#${offer.pullRequest} ${what}`], gate: false })
    if (answer === 'cancelled') return 'cancelled'
    const res = await queueMerges([offer.runId], { personProof: answer === 'verified', commits: { [offer.runId]: offer.commit } })
    if (!res.ok || !res.data) return res.error?.message ?? 'Try again.'
    return res.data.skipped[0]?.reason ?? null
  }

  const take = async () => {
    setBusy(true)
    const why = await send()
    setBusy(false)
    if (why === 'cancelled') return
    if (why !== null) toast.error('The clean-up was not taken along', why)
    else toast.success('The clean-up goes along', offer.press === 'close' ? 'Its pull request opens within 10 minutes, then it waits in this queue. If it does not, Code clean-up says why.' : `Pull request #${offer.pullRequest} is in the queue.`)
    onDone()
  }

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-secondary" data-testid="upkeep-along">
      <span>
        {offer.pullRequest ? `#${offer.pullRequest}: ` : ''}
        {what}
      </span>
      <Btn kind="send" size="sm" variant="ghost" loading={busy} disabled={busy || offer.jobOpen} onClick={() => void take()}>
        Take along
      </Btn>
      {offer.jobOpen ? <span>A job is open. Wait for it, or stop it.</span> : null}
      <Link to="/health?view=upkeep" className="text-link underline-offset-2 hover:underline">
        Upkeep
      </Link>
    </div>
  )
}
