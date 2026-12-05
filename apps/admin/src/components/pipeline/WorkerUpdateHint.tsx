/**
 * FILE: apps/admin/src/components/pipeline/WorkerUpdateHint.tsx
 * PURPOSE: The update for a worker machine: one sentence saying what the command does, the command in
 *          a code block with a Copy button (it wraps on a phone), and the link to "Updating a worker".
 *          A block: put it in a <div> or <li>, never inside a <p>. Words and commands come from
 *          lib/workerUpdate.ts.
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
    <div className="mt-1 flex max-w-full flex-col gap-1" data-testid={testId}>
      <p>{u.sentence}</p>
      <CodeValue multiline value={u.command} />
      <WorkerUpdateLink platform={platform} />
    </div>
  )
}
