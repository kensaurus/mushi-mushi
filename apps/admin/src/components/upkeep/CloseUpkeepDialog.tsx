/**
 * FILE: apps/admin/src/components/upkeep/CloseUpkeepDialog.tsx
 * PURPOSE: End an upkeep run (ADR 0161): with the next release, with a pull request, by hand, or drop it. It offers
 *          only what the server takes now. A run that a person merges by hand is over at once, so the branch
 *          stays on screen until the person closes the dialog.
 */

import { useState } from 'react'
import { ConfirmDialog } from '../ConfirmDialog'
import { CodeValue, ErrorAlert } from '../ui'
import { useToast } from '../../lib/toast'
import { closeUpkeepRun, endChoices, runLine, type UpkeepClosed, type UpkeepEnd, type UpkeepRun, type UpkeepSettings } from '../../lib/upkeep'

const WAY: Readonly<Record<UpkeepEnd, { label: string; hint: string; confirm: string; done: string }>> = {
  release: { label: 'With the next release', hint: 'Opens its pull request and puts it into the merge queue for you.', confirm: 'Send with the release', done: 'Its pull request opens within 10 minutes, then it waits in the merge queue. If it does not, this page says why.' },
  pull_request: { label: 'As a pull request', hint: 'You read it and merge it like any other.', confirm: 'Open the pull request', done: 'Its pull request opens within 10 minutes. If it does not, this page says why.' },
  by_hand: { label: 'I merge the branch myself', hint: 'Mushi Mushi opens nothing and names the branch.', confirm: 'Close and name the branch', done: 'You merge its branch yourself.' },
  drop: { label: 'Drop it', hint: 'Nothing goes out. The branches on GitHub stay.', confirm: 'Drop this run', done: 'The next job starts a new run.' },
}

interface Props {
  projectId: string
  run: UpkeepRun
  settings: UpkeepSettings
  /** The run changed on the server. */
  onDone: () => void
  onClose: () => void
}

export function CloseUpkeepDialog({ projectId, run, settings, onDone, onClose }: Props) {
  const toast = useToast()
  const [ways] = useState(() => endChoices({ run, settings }))
  const [how, setHow] = useState<UpkeepEnd>(ways[0] ?? 'drop')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [mine, setMine] = useState<UpkeepClosed | null>(null)
  const empty = ways.length === 1 && ways[0] === 'drop'

  const close = async () => {
    setBusy(true)
    setError(null)
    const res = await closeUpkeepRun(projectId, how, run.head)
    setBusy(false)
    if (res.error?.code === 'NEW_COMMIT') onDone()
    if (!res.ok || !res.data) return setError(res.error?.message ?? 'The run was not closed. Try again.')
    onDone()
    if (res.data.how === 'by_hand' && res.data.branch) return setMine(res.data)
    toast.success(how === 'drop' ? 'The run is dropped' : 'The run is closed', WAY[how].done)
    onClose()
  }

  if (mine) {
    return (
      <ConfirmDialog title="Merge this branch yourself" body="It holds every change of the run. Copy its name now: this page does not show it again." cancelLabel="Close" hideConfirm onCancel={onClose} onConfirm={onClose}>
        <div className="mt-3 flex flex-col gap-2" data-testid="upkeep-branch">
          <CodeValue value={mine.branch ?? ''} />
          {mine.commit ? <CodeValue value={mine.commit} /> : null}
        </div>
      </ConfirmDialog>
    )
  }

  return (
    <ConfirmDialog
      title={empty ? 'Close this run?' : 'How should this run end?'}
      body={empty ? 'It holds no change, so nothing goes out. The next job starts a new run.' : `${runLine(run.jobs)}.`}
      confirmLabel={empty ? 'Close this run' : WAY[how].confirm}
      confirmKind={empty ? 'save' : how === 'drop' ? 'destructive' : how === 'by_hand' ? 'save' : 'send'}
      tone={how === 'drop' && !empty ? 'danger' : undefined}
      loading={busy}
      onConfirm={close}
      onCancel={onClose}
    >
      {empty ? null : (
        <fieldset className="mt-3 flex flex-col gap-2 text-sm">
          <legend className="sr-only">How this run ends</legend>
          {ways.map((w) => (
            <label key={w} className="flex items-start gap-2">
              <input type="radio" name="upkeep-end" className="mt-1" checked={how === w} onChange={() => setHow(w)} value={w} />
              <span>
                <span className="font-medium text-fg">{WAY[w].label}</span>
                <span className="block text-fg-secondary">{WAY[w].hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {error ? <div className="mt-3"><ErrorAlert message={error} /></div> : null}
    </ConfirmDialog>
  )
}
