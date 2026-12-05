/**
 * FILE: apps/admin/src/components/pipeline/WorkerUpdateHint.tsx
 * PURPOSE: The update command for a worker machine and the link to "Updating a worker", inline so it
 *          fits inside a sentence. The words and the command come from lib/workerUpdate.ts.
 */
import { CodeValue } from '../ui'
import { workerUpdate } from '../../lib/workerUpdate'

const LINK = 'font-medium underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center'

export function WorkerUpdateLink({ platform }: { platform?: string | null }) {
  const u = workerUpdate(platform)
  return (
    <a href={u.docsHref} target="_blank" rel="noreferrer" className={LINK}>
      {u.docsLabel}
    </a>
  )
}

export function WorkerUpdateHint({ platform, testId }: { platform?: string | null; testId?: string }) {
  const u = workerUpdate(platform)
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-1.5" data-testid={testId}>
      <CodeValue inline value={u.command} />
      <WorkerUpdateLink platform={platform} />
    </span>
  )
}
