/**
 * FILE: apps/admin/src/components/qa-coverage/TestPane.tsx
 * PURPOSE: The scheduled test in hand: what it checks and how it stands, why the schedule skipped it and
 *          the one press that fixes that, its runs (the newest open), and how it is set up. A test Mushi
 *          Mushi wrote that waits for a person has the same pane, with Approve and Reject instead.
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { ConfirmDialog } from '../ConfirmDialog'
import { useVerifyItsYou } from '../security/VerifyItsYouDialog'
import { StatusMark, StatusPill } from '../signal/StatusMark'
import { Btn, CodeValue, ErrorAlert, Loading, RelativeTime } from '../ui'
import { CodeBlock } from '../ui/CodeBlock'
import { IconChevronDown } from '../icons'
import { usePageData } from '../../lib/usePageData'
import { useToast } from '../../lib/toast'
import { apiFetch } from '../../lib/supabase'
import { automationField } from '../../lib/automatedBrowser'
import { withPersonProof } from '../../lib/personProof'
import { LINK_ACCENT } from '../../lib/chipTone'
import { LIVE_RUN_POLL_MS, tabVisible } from '../../lib/useFocusRefresh'
import { matchesQaCoverageFilter } from '../../lib/qaCoverageFilter'
import { addKeyHref, cliRunCommand, cloudCanRunScript, providerWords, scheduleWords, skipReason, storyRunStatus } from '../../lib/qaSkipReason'
import { RunDetail } from './RunDetail'
import { RunLine } from '../signal/RunLine'
import { RunStrip } from './RunStrip'
import { TestAddressDrawer } from './TestAddressDrawer'
import type { PendingReviewStory, QaRun, QaTest, QaTestDay } from './types'

const ACTIVE = new Set(['pending', 'running'])

/** The last day in words. Skipped runs are counted apart, never as failures. */
function dayWords(t: QaTestDay): string {
  const finished = t.passed_24h + t.failed_24h + t.error_24h
  if (t.pass_rate_pct !== null) return `${t.pass_rate_pct}% passed in the last 24 hours (${t.passed_24h} of ${finished} ${finished === 1 ? 'run' : 'runs'})`
  if (t.runs_24h === 0) return 'No runs in the last 24 hours'
  return t.last_run_status === 'skipped' ? `${t.runs_24h} skipped in the last 24 hours, nothing checked` : 'Nothing checked in the last 24 hours'
}

/** @internal Exported for tests. How the test stands now, and what to press. */
export function TestStanding({ test, queued, starting = false, late = false, cloudCan = true, onRunNow, onRunInCloud, switching = false, lead = false, more }: {
  test: QaTestDay
  /** A run was asked for and has not ended. */
  queued: boolean
  /** Pressed, and the server has not answered yet. */
  starting?: boolean
  /** The run asked for gave no result in time. */
  late?: boolean
  /** False for a Playwright script: the cloud runner would ignore it and could pass without running it. */
  cloudCan?: boolean
  /** Absent for viewers: the API refuses their runs. */
  onRunNow?: (id: string) => void
  /** Switch this test to the cloud runner (Firecrawl). Absent for viewers. */
  onRunInCloud?: (id: string) => void
  switching?: boolean
  /** It failed: running it again is the page's next step, once it is repaired. */
  lead?: boolean
  /** Other buttons in the same line. */
  more?: ReactNode
}) {
  const why = skipReason(test)
  const script = why?.cloudFixes && !cloudCan
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {test.last_7d ? <div className="basis-full"><RunStrip days={test.last_7d} large /></div> : null}
        <span className="text-fg" data-testid="qa-day">{dayWords(test)}</span>
        {test.last_failure_url && (
          <a href={test.last_failure_url} target="_blank" rel="noopener noreferrer" className={LINK_ACCENT}>
            Replay of the last failure
          </a>
        )}
      </div>
      {why ? (
        <div className="flex flex-col gap-2 border-l-2 border-st-cancelled pl-3" data-testid="qa-skip-reason">
          <p className="max-w-reading text-fg">{script ? 'This test is a Playwright script, so it only runs on your computer.' : why.text}</p>
          <div className="flex flex-wrap items-center gap-2 empty:hidden">
            {why.cloudFixes && cloudCan && onRunInCloud ? (
              <Btn kind="run" size="sm" variant="ghost" loading={switching} disabled={switching} onClick={() => onRunInCloud(test.story_id)} title="Switch this test to the Firecrawl cloud runner, so its schedule runs it">
                Run in the cloud
              </Btn>
            ) : null}
            {why.addKey && onRunNow ? <Btn kind="open" size="sm" variant="ghost" to={addKeyHref(why.addKey)}>Add a {why.addKey} key</Btn> : null}
            {why.kind === 'local' || why.kind === 'browserbase' ? <CodeValue inline value={cliRunCommand(test.story_id)} /> : null}
          </div>
        </div>
      ) : null}
      {onRunNow || more ? (
        <div className="flex flex-wrap items-center gap-2">
          {onRunNow ? (
            <Btn
              kind="run"
              size="sm"
              variant={lead ? 'primary' : 'ghost'}
              className="min-h-8 min-w-8"
              loading={queued || starting}
              disabled={queued || starting || !test.enabled}
              onClick={() => onRunNow(test.story_id)}
              title={queued ? 'A run is already queued or in progress' : test.enabled ? 'Run it now' : 'Turn the test on first'}
            >
              {queued ? 'Queued…' : 'Run now'}
            </Btn>
          ) : null}
          {more}
        </div>
      ) : null}
      <RunLine testId="qa-run-late" state={late ? 'late' : 'idle'} running={null} ended={null} late="No result from the last run you started. If it ends, it shows under Runs." />
    </div>
  )
}

/** The name, what it checks, and its state: the same head for a test and for one that waits for a person. */
function Head({ state, name, prompt, gone }: { state: ReactNode; name: string; prompt?: string | null; gone: boolean }) {
  return (
    <header className="flex min-w-0 flex-col gap-1.5">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary">{state}</p>
      <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg text-pretty wrap-break-word">{name}</h3>
      {prompt && <p className="max-w-reading text-sm whitespace-pre-line text-fg-secondary wrap-break-word">{prompt}</p>}
      {gone && <p role="status" className="text-sm text-fg-secondary">This test is no longer on the list.</p>}
    </header>
  )
}

function Script({ test }: { test: QaTest }) {
  return test.script ? <CodeBlock title="Script" code={test.script} language={test.script_lang} /> : null
}

const useTest = (projectId: string, id: string) => usePageData<QaTest>(`/v1/admin/projects/${projectId}/qa-stories/${id}`, { deps: [id] })

const WRITTEN: Record<string, string> = {
  pdca: 'Mushi Mushi rewrote this test after it kept failing.',
  test_gen_from_story: 'Mushi Mushi wrote this test from one of your user stories.',
  test_gen_from_report: 'Mushi Mushi wrote this test from a bug report.',
}

/** A test Mushi Mushi wrote: read it, then add it to the schedule or not. */
export function ReviewPane({ story, projectId, gone, canEdit, busy, onApprove, onReject }: {
  story: PendingReviewStory
  projectId: string
  gone: boolean
  canEdit: boolean
  busy: boolean
  onApprove: () => void
  onReject: () => void
}) {
  const { data: test, error, reload } = useTest(projectId, story.id)
  return (
    <article className="flex min-w-0 flex-col gap-4" data-testid="qa-review-pane">
      <Head state={<StatusPill status="waiting" label="To review" />} name={story.name} prompt={test?.prompt} gone={gone} />
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg">
        <span>{WRITTEN[story.source] ?? 'Mushi Mushi wrote this test.'}</span>
        {story.origin_story_node_id && <code className="text-xs text-fg-secondary">{story.origin_story_node_id}</code>}
        {story.generated_pr_url && (
          <a href={story.generated_pr_url} target="_blank" rel="noreferrer" className={LINK_ACCENT}>
            Pull request
          </a>
        )}
      </p>
      {canEdit ? <div className="flex flex-wrap items-center gap-2">
        <Btn kind="save" size="sm" variant="primary" loading={busy} disabled={busy} title="Add it to the schedule" onClick={onApprove}>
          Approve
        </Btn>
        <Btn kind="destructive" glyph="stop" size="sm" variant="ghost" disabled={busy} title="Turn it off" onClick={onReject}>
          Reject
        </Btn>
      </div> : null}
      {error && !test && <ErrorAlert message={error} onRetry={reload} />}
      {test && (
        <section aria-label="How it is set up" className="flex flex-col gap-2">
          <SetUp test={test} />
          <Script test={test} />
        </section>
      )}
    </article>
  )
}

/** Where, when and on which page it runs. */
function SetUp({ test, change, command = false }: { test: QaTest; /** The button beside the page's address. */ change?: ReactNode; command?: boolean }) {
  return (
    <dl
      // mushi-mushi-allowlist: label column / value column, so the values start at one x
      className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1.5 text-sm">
      <dt className="text-fg-secondary">Opens</dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-fg">
        <span className="wrap-anywhere">{test.target_url ?? 'The address in its text, or your app’s own'}</span>
        {change}
      </dd>
      <dt className="text-fg-secondary">Runs</dt>
      <dd className="text-fg">{providerWords(test.browser_provider)}</dd>
      <dt className="text-fg-secondary">When</dt>
      <dd className="text-fg">{test.browser_provider === 'local' ? 'When you run its command; the schedule skips it' : scheduleWords(test.schedule_cron).replace(/^./, (c) => c.toUpperCase())}</dd>
      {command && (
        <>
          <dt className="text-fg-secondary">Command</dt>
          <dd className="min-w-0"><CodeValue inline value={cliRunCommand(test.id)} /></dd>
        </>
      )}
    </dl>
  )
}

/** Whether the script says the test only reads the page's text (directFetch). */
function readsTextOnly(script: string | null | undefined): boolean {
  if (!script || script.startsWith('http')) return false
  try {
    return (JSON.parse(script) as Record<string, unknown>).directFetch === true
  } catch {
    return false
  }
}

export function TestPane({ test, projectId, gone, canEdit, askedRunId, starting = false, late = false, initialRunId, switching, onRunNow, onRunInCloud, onRunEnded, onChanged, onDeleted }: {
  test: QaTestDay
  projectId: string
  gone: boolean
  canEdit: boolean
  /** The run asked for with Run now, until it ends ('' when the server named none). */
  askedRunId: string | null
  /** Run now was pressed and the server has not answered yet. */
  starting?: boolean
  /** The run asked for gave no result in time. */
  late?: boolean
  /** The run the address names (a Slack link). */
  initialRunId: string | null
  switching: boolean
  onRunNow: (id: string) => void
  onRunInCloud: (id: string) => void
  onRunEnded: (id: string) => void
  /** Turned on or off, or its address changed. */
  onChanged: () => void
  onDeleted: (id: string) => void
}) {
  const { success, error: fail } = useToast()
  const proof = useVerifyItsYou()
  const id = test.story_id
  const path = `/v1/admin/projects/${projectId}/qa-stories/${id}`
  const { data: full, error: fullError, reload: reloadTest } = useTest(projectId, id)
  const { data: runData, error: runError, reload: reloadRuns } = usePageData<{ runs: QaRun[] }>(`${path}/runs?limit=20`, { deps: [id] })
  const runs = runData?.runs ?? []
  const newest = runs[0]?.id ?? null
  const asked = askedRunId !== null
  const active = asked || runs.some((r) => ACTIVE.has(r.status))
  // Nobody chose yet: the run of the address, else the newest one.
  const [chosen, setChosen] = useState<string | null | undefined>(initialRunId ?? undefined)
  const openRun = chosen === undefined ? newest : chosen

  const [saving, setSaving] = useState<'address' | 'enabled' | null>(null)
  const [changing, setChanging] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    if (asked) void reloadRuns()
  }, [asked, reloadRuns])
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => {
      if (tabVisible()) void reloadRuns()
    }, LIVE_RUN_POLL_MS)
    return () => clearInterval(timer)
  }, [active, reloadRuns])
  // The run they asked for has its answer: the button comes back and the list reads it.
  const ended = askedRunId ? runs.some((r) => r.id === askedRunId && !ACTIVE.has(r.status)) : false
  useEffect(() => {
    if (ended) onRunEnded(id)
  }, [ended, id, onRunEnded])

  const patch = useCallback(
    async (body: Record<string, unknown>, field: 'address' | 'enabled', done: string) => {
      setSaving(field)
      // Turning on an acceptance check no person approved yet is its approval (D20): the server
      // then asks for "Verify it's you", and only then. Other tests never see the dialog.
      const res = await withPersonProof(
        proof.ask,
        { title: "Verify it's you: approve the acceptance check", action: 'approve an acceptance check', items: [test.name], gate: true },
        (withProof) => apiFetch(path, { method: 'PATCH', body: JSON.stringify({ ...body, ...(withProof ? { personProof: true } : {}), ...automationField() }) }),
        { upfront: false },
      )
      setSaving(null)
      if (!res) return
      if (!res.ok) {
        fail(res.error?.message ?? 'The test was not saved. Try again.')
        return
      }
      success(done)
      setChanging(false)
      reloadTest()
      onChanged()
    },
    [path, test.name, proof.ask, fail, success, reloadTest, onChanged],
  )

  const remove = async () => {
    setDeleting(true)
    const res = await apiFetch(path, { method: 'DELETE' })
    setDeleting(false)
    setConfirmDelete(false)
    if (!res.ok) {
      fail(res.error?.message ?? 'The test was not deleted. Try again.')
      return
    }
    success('Test deleted')
    onDeleted(id)
  }

  const state = asked ? { status: 'waiting' as const, label: 'Queued' } : storyRunStatus(test)
  const cloudCan = !full || cloudCanRunScript(full.script)
  const explained = skipReason(test)?.cloudFixes === true
  return (
    <article className="flex min-w-0 flex-col gap-4" data-testid="qa-test-pane">
      <Head
        gone={gone}
        name={test.name}
        prompt={full?.prompt}
        state={
          <>
            <StatusPill status={state.status} label={state.label} strike={false} />
            <span data-testid="qa-story-runner">{providerWords(test.browser_provider)}</span>
            {full && test.browser_provider !== 'local' ? <span>Runs {scheduleWords(full.schedule_cron)}</span> : null}
          </>
        }
      />
      <TestStanding
        test={test}
        queued={asked}
        starting={starting}
        late={late}
        cloudCan={cloudCan}
        switching={switching}
        lead={test.enabled && matchesQaCoverageFilter(test, 'failing')}
        onRunNow={canEdit ? onRunNow : undefined}
        onRunInCloud={canEdit ? onRunInCloud : undefined}
        more={
          canEdit && !test.enabled ? (
            <Btn kind="save" size="sm" variant="primary" loading={saving === 'enabled'} onClick={() => void patch({ enabled: true }, 'enabled', 'Test turned on')}>
              Turn on
            </Btn>
          ) : null
        }
      />

      <section aria-label="Runs" className="flex min-w-0 flex-col">
        <h4 className="flex items-center gap-3 border-b border-rule-subtle pb-1.5 text-sm font-semibold text-fg">
          Runs
          {active && <span role="status" className="inline-flex items-center gap-1.5 font-normal text-fg-secondary"><StatusMark status="running" /> Running, this list updates by itself</span>}
        </h4>
        {!runData ? (
          <div className="py-2">{runError ? <ErrorAlert message={runError} onRetry={reloadRuns} /> : <Loading text="Loading runs…" />}</div>
        ) : runs.length === 0 ? (
          <p className="py-2 text-sm text-fg-secondary">{asked ? 'Queued. It starts within seconds.' : 'No runs yet.'}</p>
        ) : (
          <ul className="divide-y divide-rule-subtle">
            {runs.map((run) => {
              const open = openRun === run.id
              const s = storyRunStatus({ enabled: true, last_run_status: run.status })
              return (
                <li key={run.id} data-run-status={run.status}>
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setChosen(open ? null : run.id)}
                    // mushi-mushi-allowlist: the text takes the rest of the row, the marks their own width
                    className="grid min-h-10 w-full grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-3 text-left text-sm hover:bg-surface-overlay/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:min-h-11"
                  >
                    <span className="inline-flex items-center gap-1.5 font-semibold text-fg"><StatusMark status={s.status} /> {s.label}</span>
                    <span className="truncate text-fg-secondary">{open ? '' : run.summary ?? run.error_message ?? ''}</span>
                    <span className="whitespace-nowrap tabular-nums text-fg-muted"><RelativeTime value={run.started_at} /></span>
                    <IconChevronDown size={14} className={`text-fg-muted motion-safe:transition-transform ${open ? 'rotate-180' : ''}`} />
                  </button>
                  {open && <RunDetail run={run} projectId={projectId} storyId={id} isDirectFetch={readsTextOnly(full?.script)} />}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section aria-label="Set-up" className="flex min-w-0 flex-col gap-2">
        <h4 className="border-b border-rule-subtle pb-1.5 text-sm font-semibold text-fg">Set-up</h4>
        {full ? (
          <>
            <SetUp
              test={full}
              command={!explained && test.browser_provider !== 'firecrawl_actions'}
              change={canEdit ? <Btn kind="save" glyph="edit" size="sm" variant="ghost" onClick={() => setChanging(true)}>Change</Btn> : null}
            />
            <Script test={full} />
          </>
        ) : fullError ? <ErrorAlert message={fullError} onRetry={reloadTest} /> : <Loading text="Loading the set-up…" />}
        {canEdit && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {/* A test that runs elsewhere by choice; where the schedule skips it, the reason above has the button. */}
            {!explained && full && test.browser_provider !== 'firecrawl_actions' && cloudCan ? (
              <Btn kind="run" size="sm" variant="ghost" loading={switching} disabled={switching} onClick={() => onRunInCloud(id)} title="Switch this test to the Firecrawl cloud runner">
                {test.browser_provider === 'local' ? 'Run in the cloud' : 'Use Firecrawl instead'}
              </Btn>
            ) : null}
            {test.enabled ? (
              <Btn kind="destructive" glyph="stop" size="sm" variant="ghost" loading={saving === 'enabled'} onClick={() => void patch({ enabled: false }, 'enabled', 'Test turned off')} title="It stays here and does not run until you turn it on">
                Turn off
              </Btn>
            ) : null}
            <Btn kind="destructive" size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}>
              Delete test
            </Btn>
          </div>
        )}
      </section>

      {proof.dialog}
      {changing && full && (
        <TestAddressDrawer value={full.target_url} saving={saving === 'address'} onSave={(target_url) => void patch({ target_url }, 'address', 'Address saved')} onClose={() => setChanging(false)} />
      )}
      {confirmDelete && (
        <ConfirmDialog
          confirmKind="destructive"
          title={`Delete "${test.name}"?`}
          body="The test, its schedule and its runs are removed. This cannot be undone. To pause it instead, use Turn off."
          confirmLabel="Delete test"
          tone="danger"
          loading={deleting}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={remove}
        />
      )}
    </article>
  )
}
