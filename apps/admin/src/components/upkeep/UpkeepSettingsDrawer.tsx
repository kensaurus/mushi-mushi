/**
 * FILE: apps/admin/src/components/upkeep/UpkeepSettingsDrawer.tsx
 * PURPOSE: Turn routine upkeep on or off for an app and say who does the jobs, which kinds, and how many a day
 *          (ADR 0161). Turning it off gives an open job back; what the run already holds stays. A worker takes
 *          jobs by itself, so choosing one, turning it on or more jobs for it asks "Verify it's you" (ADR 0144).
 */

import { useState } from 'react'
import { Drawer } from '../Drawer'
import { Btn, Checkbox, ErrorAlert, Input, SelectField, Toggle } from '../ui'
import { InfoHint } from '../ui/fields'
import { SettingMarkChip } from '../settings/SettingMarkChip'
import { useVerifyItsYou } from '../security/VerifyItsYouDialog'
import { saveSetting, useSettingMarks } from '../../lib/settingMarks'
import { useToast } from '../../lib/toast'
import { KIND_LABEL, saveUpkeepSettings, type UpkeepKind, type UpkeepSettings } from '../../lib/upkeep'

const KINDS = Object.keys(KIND_LABEL) as UpkeepKind[]
const MOST_A_DAY = 50

interface Props {
  projectId: string
  settings: UpkeepSettings
  onSaved: () => void
  onClose: () => void
}

export function UpkeepSettingsDrawer({ projectId, settings: s, onSaved, onClose }: Props) {
  const toast = useToast()
  const proof = useVerifyItsYou()
  const { marks } = useSettingMarks(s.runOn === 'lane' ? projectId : null)
  const [enabled, setEnabled] = useState(s.enabled)
  const [runOn, setRunOn] = useState(s.runOn)
  const [kinds, setKinds] = useState<UpkeepKind[]>(s.kinds)
  const [perDay, setPerDay] = useState(String(s.jobsPerDay))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const jobs = Number(perDay)
  const wrongJobs = Number.isInteger(jobs) && jobs >= 1 && jobs <= MOST_A_DAY ? undefined : `A number from 1 to ${MOST_A_DAY}.`

  const save = async () => {
    const patch = {
      ...(enabled === s.enabled ? {} : { enabled }),
      ...(runOn === s.runOn ? {} : { runOn }),
      ...(kinds.join() === s.kinds.join() ? {} : { kinds }),
      ...(jobs === s.jobsPerDay ? {} : { jobsPerDay: jobs }),
    }
    if (Object.keys(patch).length === 0) return onClose()
    // A worker is always turned on or chosen for the number of jobs the person sees here.
    const forWorker = runOn === 'lane' && (patch.enabled === true || patch.runOn !== undefined)
    setSaving(true)
    setError(null)
    const res = await saveSetting(proof.ask, `A worker does upkeep jobs by itself, at most ${jobs} in 24 hours`, () => saveUpkeepSettings(projectId, forWorker ? { ...patch, jobsPerDay: jobs } : patch))
    setSaving(false)
    if (!res) return
    if (!res.ok) return setError(res.error?.message ?? 'Not saved. Try again.')
    toast.success(enabled ? 'Upkeep is on' : 'Upkeep is off', !enabled && res.data?.givenBack ? 'The open job was given back.' : undefined)
    onSaved()
  }

  return (
    <>
      <Drawer padded open onClose={onClose} title="Upkeep settings" width="md">
        <form
          className="flex flex-col gap-5 text-sm"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <Toggle label="Do routine upkeep for this app" checked={enabled} onChange={setEnabled} />

          <div className="flex flex-col gap-1">
            <SelectField label="Who does the jobs" value={runOn} onChange={(e) => setRunOn(e.target.value as UpkeepSettings['runOn'])}>
              <option value="own_agent">Your own agent, when you ask it</option>
              <option value="lane">A worker on your machine, by itself</option>
            </SelectField>
            {s.runOn === 'lane' ? <SettingMarkChip marks={marks} keys={['upkeep_worker']} className="self-start" /> : null}
            <p className="text-fg-secondary">
              {runOn === 'own_agent'
                ? 'Any coding agent with the Mushi Mushi MCP server, such as Claude Code. Tell it: do the next upkeep job. Mushi Mushi needs no AI key for this.'
                : 'A worker lane that runs Cursor in the sandbox. It takes upkeep only when no bug waits.'}
            </p>
          </div>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 font-medium text-fg">What it may do</legend>
            {KINDS.map((k) => (
              <Checkbox key={k} label={KIND_LABEL[k]} checked={kinds.includes(k)} onChange={(on) => setKinds((was) => KINDS.filter((x) => (x === k ? on : was.includes(x))))} />
            ))}
          </fieldset>

          <div className="flex flex-col gap-1">
            <Input label="Jobs in 24 hours, at most" type="number" min={1} max={MOST_A_DAY} value={perDay} onChange={(e) => setPerDay(e.target.value)} error={wrongJobs} />
            <p className="text-fg-secondary">Each job uses your agent’s plan. Mushi Mushi cannot see how much of it is left.</p>
          </div>

          <p className="text-fg-secondary">
            Without a GitHub connection you merge the branch yourself.
            <InfoHint content="With the GitHub App, Mushi Mushi opens the pull request with rights to this repository only. A personal token that you stored keeps every right you gave it." />
          </p>

          {error ? <ErrorAlert message={error} /> : null}
          <div>
            <Btn kind="save" type="submit" size="sm" variant="primary" loading={saving} disabled={saving || kinds.length === 0 || wrongJobs !== undefined}>
              Save
            </Btn>
            {kinds.length === 0 ? <span className="ml-2 text-fg-secondary">Pick at least one kind.</span> : null}
          </div>
        </form>
      </Drawer>
      {proof.dialog}
    </>
  )
}
