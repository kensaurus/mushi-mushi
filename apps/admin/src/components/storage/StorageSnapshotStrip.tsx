/**
 * FILE: StorageSnapshotStrip.tsx
 * PURPOSE: How the open app's storage stands (storageVerdict) in one sentence, with its one next step.
 *          How many screenshots it has and when the last came is on its own row below.
 */

import { Btn, PageStatus } from '../ui'
import type { StorageStats } from './types'
import { storageVerdict } from './storageVerdict'

interface Props {
  stats: StorageStats
  /** Opens the app's own row, where the bucket is chosen. */
  onOpenSettings: () => void
  onHealthCheck?: () => void
  checking?: boolean
  /** Owners and admins set a bucket of the app's own. */
  mayConfigure?: boolean
}

export function StorageSnapshotStrip({ stats, onOpenSettings, onHealthCheck, checking, mayConfigure = true }: Props) {
  const verdict = storageVerdict(stats)
  const action =
    verdict.action === 'configure' ? mayConfigure && (
      <Btn kind="open" size="sm" variant="ghost" onClick={onOpenSettings}>
        Use your own bucket
      </Btn>
    ) : (verdict.action === 'probe' || verdict.action === 'reprobe') && onHealthCheck ? (
      <Btn kind="run" size="sm" variant="primary" onClick={onHealthCheck} loading={checking} disabled={checking}>
        {verdict.action === 'probe' ? 'Check bucket' : 'Check again'}
      </Btn>
    ) : null
  return <PageStatus ariaLabel="Storage status" tone={verdict.tone} sentence={verdict.sentence} action={action || undefined} />
}
