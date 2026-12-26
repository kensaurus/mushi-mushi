/**
 * FILE: apps/admin/src/components/upkeep/UpkeepRunSection.tsx
 * PURPOSE: The open upkeep run (ADR 0161): its jobs with their numbers, what vouches for each, and how the run
 *          ends. A change that only a machine checked never looks like one the server read too.
 */

import { useState } from 'react'
import { Btn, CodeValue, Section } from '../ui'
import { ListRow, ListRows } from '../ui/page-layout'
import { ConfirmDialog } from '../ConfirmDialog'
import { StatusGlyph } from '../signal/StatusGlyph'
import { RunPicture } from './RunPicture'
import { consoleDate } from '../../lib/format'
import { useToast } from '../../lib/toast'
import { endChoices, isOpenJob, itemTitle, jobLine, jobWords, notOpened, numbersLine, runLine, runState, stopUpkeepJob, type UpkeepJob, type UpkeepRun, type UpkeepView } from '../../lib/upkeep'

interface Props {
  projectId: string
  view: UpkeepView & { run: UpkeepRun }
  mayChange: boolean
  /** Closing is what this page waits for: its button is the filled one. */
  closeFirst: boolean
  onClose: () => void
  onChanged: () => void
}

export function UpkeepRunSection({ projectId, view, mayChange, closeFirst, onClose, onChanged }: Props) {
  const { run } = view
  const state = runState(run)
  const jobs = [...run.jobs].reverse()
  const open = run.jobs.some(isOpenJob)
  return (
    <Section
      title="This run"
      hint="Each job is one commit, and the next one builds on it. All of them go out in one pull request."
      action={
        mayChange && endChoices(view).length > 0 ? (
          <Btn kind="open" size="sm" variant={closeFirst ? 'primary' : 'ghost'} disabled={open} title={open ? 'A job is open. Wait for it, or stop it first.' : undefined} onClick={onClose}>
            {run.closed ? 'Change how it ends' : 'Close this run'}
          </Btn>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-1 text-sm" data-testid="upkeep-run">
        <p className="font-medium text-fg tabular-nums">
          {runLine(run.jobs)}
          {run.pullRequest ? (
            <>
              {' '}in{' '}
              <a className="text-link underline-offset-2 hover:underline" href={run.pullRequest.url} target="_blank" rel="noreferrer">
                pull request #{run.pullRequest.number}
              </a>
            </>
          ) : null}
        </p>
        <RunPicture run={run} />
        {state ? <p className="text-fg-secondary">{state}</p> : null}
        {run.note ? <p className="wrap-anywhere text-fg-secondary">{run.note}</p> : null}
        {notOpened(run) && run.branch ? <CodeValue value={run.branch} /> : null}
        {open && mayChange ? <p className="text-fg-secondary">A job is open. To close the run now, stop that job first.</p> : null}
      </div>
      {jobs.length > 0 ? (
        <ListRows className="mt-3" aria-label="Jobs of this run" data-testid="upkeep-jobs">
          {jobs.map((j) => (
            <JobRow key={j.id} projectId={projectId} job={j} mayChange={mayChange} onChanged={onChanged} />
          ))}
        </ListRows>
      ) : null}
    </Section>
  )
}

function JobRow({ projectId, job, mayChange, onChanged }: { projectId: string; job: UpkeepJob; mayChange: boolean; onChanged: () => void }) {
  const toast = useToast()
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const words = jobWords(job.state)
  const until = isOpenJob(job) && job.heldUntil ? `until ${consoleDate(job.heldUntil, { time: true })}` : null
  const numbers = numbersLine(job)

  const stop = async () => {
    setBusy(true)
    const res = await stopUpkeepJob(projectId, job.id)
    setBusy(false)
    setAsking(false)
    if (!res.ok) toast.error('Not stopped', res.error?.message ?? 'Try again.')
    onChanged()
  }

  return (
    <>
      <ListRow
        mark={<StatusGlyph tone={words.tone === 'neutral' ? 'off' : words.tone} />}
        title={itemTitle(job.item)}
        toggleLabel={`More on job ${job.number}`}
        dataState={job.state}
        sub={jobLine(job, until)}
        meta={numbers ? <span className="tabular-nums">{numbers}</span> : null}
        actions={
          isOpenJob(job) && mayChange ? (
            <Btn kind="destructive" glyph="stop" size="sm" variant="ghost" onClick={() => setAsking(true)}>
              Stop
            </Btn>
          ) : null
        }
        detail={
          <div className="flex flex-col gap-2 text-sm">
            <p className="wrap-anywhere text-fg-secondary">{job.item.files.join(', ')}</p>
            {job.state === 'accepted' ? <p className="text-fg-secondary">The server and your machine both checked this change.</p> : null}
            {job.branch ? <CodeValue value={job.branch} /> : null}
            {job.commit ? <CodeValue value={job.commit} /> : null}
            {job.provenBy ? (
              <p className="text-fg-secondary">
                Checked on a machine with {job.provenBy.key ? `the key ${job.provenBy.key}` : 'a key that was deleted since'}, {consoleDate(job.provenBy.at, { time: true })}.
              </p>
            ) : null}
            {job.detail ? <p className="wrap-anywhere whitespace-pre-line text-fg-secondary">{job.detail.slice(0, 2_000)}</p> : null}
          </div>
        }
      />
      {asking ? (
        <ConfirmDialog
          title="Stop this job?"
          body="Its change is not taken in. The item can come again with a later job."
          confirmLabel="Stop the job"
          confirmKind="destructive"
          tone="danger"
          loading={busy}
          onConfirm={stop}
          onCancel={() => setAsking(false)}
        />
      ) : null}
    </>
  )
}
