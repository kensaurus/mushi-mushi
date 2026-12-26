/**
 * FILE: apps/admin/src/pages/UpkeepPage.tsx
 * PURPOSE: Health > Upkeep (ADR 0161): whether routine upkeep is on, what happens next or what it waits for, the
 *          open run, and the list the jobs come from. It is one sheet with lines between its parts. Below them, what upkeep finds in the CI by itself (ADR 0162); while
 *          upkeep is off, those finds come first. Settings and the end of a run open over the page.
 */

import { useEffect, useState } from 'react'
import { NoAppState } from '../components/NoAppState'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PageLoadError } from '../components/PageLoadError'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { Btn, CodeValue } from '../components/ui'
import { CopyPromptButton } from '../components/gates/CopyFixPromptButton'
import { PageEmpty, PanelGroup } from '../components/ui/page-layout'
import { PageFirstStep } from '../components/ui/page-first-step'
import { PageStatus } from '../components/ui/page-status'
import { CiUpkeepSection } from '../components/upkeep/CiUpkeepSection'
import { CloseUpkeepDialog } from '../components/upkeep/CloseUpkeepDialog'
import { UpkeepListSection } from '../components/upkeep/UpkeepListSection'
import { UpkeepRunSection } from '../components/upkeep/UpkeepRunSection'
import { UpkeepSettingsDrawer } from '../components/upkeep/UpkeepSettingsDrawer'
import { ciUpkeepPath, type CiUpkeepView } from '../lib/ciUpkeep'
import { useMayChangeApp } from '../lib/fixGate'
import { consoleDate } from '../lib/format'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { commandIn, endChoices, isOlderServer, isOpenJob, itemTitle, UPKEEP_CLI, upkeepPath, type UpkeepRun, type UpkeepView } from '../lib/upkeep'
import { usePageData } from '../lib/usePageData'
import { useIdleGatedReload } from '../lib/userIdle'

const POLL_MS = 60_000
/** Waiting that is the normal course of things; any other wait needs a person. */
const NORMAL = new Set(['off', 'run_closed', 'job_open', 'waits_for_pull_request', 'daily_limit', 'nothing_left'])

/** Ending the run is what a person does next: three jobs in a row failed, or the list is done and the run holds changes. */
const closeIsNext = (v: UpkeepView) => Boolean(v.run && !v.run.closed && !v.next.ready && (v.next.why === 'failed_three_times' || (v.next.why === 'nothing_left' && endChoices(v).length > 1)))

/** The server writes UTC for agents; the rest of the page has the reader's own time. */
const inLocalTime = (said: string) => said.replace(/(\d{4}-\d\d-\d\d) (\d\d:\d\d) UTC/g, (_all, day: string, time: string) => consoleDate(`${day}T${time}:00Z`, { time: true }))

/** What the page says first. The reasons to wait are the server's own words, which an agent reads too: what this page
 *  shows beside or below them is not said twice. @internal Exported for tests. */
export function upkeepStatus(view: Pick<UpkeepView, 'settings' | 'next'> & { run?: Pick<UpkeepRun, 'note'> | null }): { tone: 'neutral' | 'info' | 'warn'; text: string } {
  const { settings, next } = view
  if (!settings.enabled) return { tone: 'neutral', text: 'Upkeep is off for this app.' }
  if (!next.ready && next.why === 'no_pull_request' && view.run?.note) return { tone: 'warn', text: 'This run is closed, but its pull request is not open. The reason is below.' }
  if (!next.ready) {
    const command = commandIn(next.text)
    return { tone: NORMAL.has(next.why) ? 'info' : 'warn', text: inLocalTime(command ? next.text.slice(0, -command.length).trimEnd() : next.text) }
  }
  const what = itemTitle(next.item)
  return { tone: 'info', text: settings.runOn === 'lane' ? `Next: ${what}. Your worker takes it when no bug waits.` : `Next: ${what}. Tell your coding agent: do the next upkeep job.` }
}

export function UpkeepPage() {
  const projectId = useActiveProjectId()
  const { data, loading, error, errorCode, reload } = usePageData<UpkeepView>(upkeepPath(projectId), { deps: [projectId] })
  const ci = usePageData<CiUpkeepView>(projectId ? ciUpkeepPath(projectId) : null, { deps: [projectId] })
  const mayChange = useMayChangeApp()
  // The app whose finds came first. They keep that place when the last one is answered: nothing moves under the pointer.
  const [ciFirstFor, setCiFirstFor] = useState<string | null>(null)
  const [over, setOver] = useState<'settings' | 'close' | null>(null)
  // Kept beside the page: a run merged by hand is gone from the next reading, but its dialog still names the branch.
  const [closing, setClosing] = useState<UpkeepRun | null>(null)

  const moving = Boolean(data?.run && (data.run.jobs.some(isOpenJob) || data.run.closed))
  const gated = useIdleGatedReload(reload)
  useEffect(() => {
    if (!moving) return
    const t = window.setInterval(gated, POLL_MS)
    return () => window.clearInterval(t)
  }, [moving, gated])

  if (!projectId) {
    return (
      <div className={PAGE_CONTENT_STACK}>
        <PageHeaderBar title="Upkeep" />
        <NoAppState purpose="see its upkeep" />
      </div>
    )
  }

  const may = mayChange(projectId)
  const older = !data && isOlderServer(error)
  const status = data && upkeepStatus(data)
  const command = data?.settings.enabled && !data.next.ready ? commandIn(data.next.text) : null
  const tell = Boolean(may && data?.settings.enabled && data.next.ready && data.settings.runOn === 'own_agent')
  const fresh = data && !data.settings.enabled && !data.run && !data.list
  // Off, but something was found: the finds come first, and turning upkeep on is one line under them.
  const off = data !== null && !data.settings.enabled
  const worthALook = off && Boolean(ci.data?.finds.some((f) => f.answer !== 'not_useful'))
  if (worthALook && ciFirstFor !== projectId) setCiFirstFor(projectId)
  const findsFirst = off && (worthALook || ciFirstFor === projectId)
  const setUpFilled = Boolean(fresh && !findsFirst && may)
  const closeFirst = Boolean(may && data && closeIsNext(data))
  const ciPart = data ? <CiUpkeepSection key={`ci-${projectId}`} projectId={projectId} mayChange={may} ci={ci} filled={!setUpFilled && !closeFirst && !tell} /> : null
  const settings = (
    <Btn kind="open" size="sm" variant="ghost" onClick={() => setOver('settings')}>
      Upkeep settings
    </Btn>
  )

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-upkeep">
      <PageHeaderBar
        title="Upkeep"
        helpTitle="About upkeep"
        helpWhatIsIt="A coding agent tidies the code in small steps: it removes what nothing uses and joins copied code. Each step is one commit that keeps the behaviour, and your own tests check it before and after. Once a day it can also look at your CI and list what slows it down."
        helpHowToUse="Turn it on, send a list with mushi code-health find --send, then ask your agent for the next upkeep job or let a worker do it. When the run is closed, you read and merge one pull request."
        helpFlowPath="/health?view=upkeep"
      >
        {data && may && !fresh ? settings : null}
      </PageHeaderBar>

      {older ? (
        <PageEmpty title="This server does not have upkeep yet" sentence="Update Mushi Mushi on your server, then load this page again." />
      ) : error && !data ? (
        <PageLoadError error={error} code={errorCode} resource="upkeep" onRetry={reload} />
      ) : null}
      {loading && !data ? <p className="text-sm text-fg-secondary">Loading…</p> : null}

      {data ? (
        <div data-first-section="">
          <PanelGroup>
          {findsFirst ? ciPart : null}

          {fresh && findsFirst ? (
            <PageStatus
              ariaLabel="Upkeep status"
              tone="neutral"
              sentence={`Upkeep is off. ${may ? 'With it, your coding agent also tidies the code in small steps.' : 'An owner, admin or member of this app can turn it on.'}`}
              action={may ? <Btn kind="open" size="sm" variant="ghost" onClick={() => setOver('settings')}>Set up upkeep</Btn> : undefined}
              data-testid="upkeep-status"
            />
          ) : fresh && !ci.loading ? (
            may ? (
              <PageFirstStep
                title="Upkeep is off"
                sentence="Your coding agent can tidy the code in small steps, such as removing a function nothing uses. Your tests check each step, and you merge them as one pull request."
                action={{ label: 'Set up upkeep', onClick: () => setOver('settings') }}
                placement="page"
              />
            ) : (
              <PageEmpty title="Upkeep is off" sentence="An owner, admin or member of this app can turn it on." />
            )
          ) : null}

          {data && status && !fresh ? (
            <>
              <PageStatus ariaLabel="Upkeep status" tone={status.tone} sentence={status.text} action={command ? <span className="flex flex-wrap items-center gap-2"><CodeValue value={command} /><span className="text-xs text-fg-secondary">Needs mushi {UPKEEP_CLI} or later.</span></span> : tell ? <CopyPromptButton variant="primary" text="Do the next upkeep job." label="Copy for your agent" title="Paste it into your coding agent. It takes the job with the Mushi Mushi MCP server." /> : undefined} data-testid="upkeep-status" />
              {data.run ? <UpkeepRunSection projectId={projectId} view={{ ...data, run: data.run }} mayChange={may} closeFirst={closeFirst} onChanged={reload} onClose={() => { setClosing(data.run); setOver('close') }} /> : null}
              {data.list ? <UpkeepListSection projectId={projectId} list={data.list} mayChange={may} onChanged={reload} /> : null}
            </>
          ) : null}

          {findsFirst ? null : ciPart}
          </PanelGroup>
        </div>
      ) : null}

      {over === 'settings' && data ? <UpkeepSettingsDrawer projectId={projectId} settings={data.settings} onClose={() => setOver(null)} onSaved={() => { setOver(null); reload() }} /> : null}
      {over === 'close' && data && closing ? <CloseUpkeepDialog projectId={projectId} run={data.run?.id === closing.id ? data.run : closing} settings={data.settings} onDone={reload} onClose={() => setOver(null)} /> : null}
    </div>
  )
}
