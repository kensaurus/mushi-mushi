/**
 * FILE: apps/admin/src/components/ci/CiQueueBoard.tsx
 * PURPOSE: The CI queue on /ci — what is waiting for a test machine, what is
 *          running, and what finished in the last 2 hours — as three
 *          columns. Each card carries its outcome's icon chip and
 *          name (ciOutcome.tsx), the job name first, where it ran, and
 *          actions named for what they do: logs on GitHub, the fix in Mushi,
 *          and Re-run tests for a job the machine stopped. Finished jobs
 *          filter by outcome. A card moves Waiting → Running → Finished with
 *          a shared-layout animation (instant under prefers-reduced-motion);
 *          times tick every second while anything is live. A failed or stopped
 *          card has "Why?" (the debug drawer, CiJobDebug.tsx, 2026-11-19);
 *          GitHub is the secondary link.
 */

import { ciJobKey, ciJobKeys, useCiLink } from '../../lib/ciHighlight'
import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import { Link } from 'react-router-dom'
import { LayoutGroup, motion } from 'framer-motion'
import type { CiJob, CiRerunResult } from '../../lib/ciTypes'
import {
  buildCiQueue,
  fixLinkKey,
  formatSeconds,
  jobElapsedSeconds,
  jobOutcome,
  runnerDisplayName,
  waitingHint,
  type CiFixLinks,
  type CiJobOutcome,
} from '../../lib/ciView'
import { rerunErrorText } from '../../lib/ciInfra'
import { apiFetchMutate } from '../../lib/supabase'
import { useNow } from '../../lib/useNow'
import { useMotionTransition } from '../../lib/useMotionTransition'
import { IconArrowRight, IconClock, IconCloud, IconExternalLink, IconGit, IconPlay, IconRerun, IconServer, IconCheck } from '../icons'
import { Btn, RelativeTime, SegmentedControl } from '../ui'
import { LINK_ACCENT } from '../../lib/chipTone'
import { CI_OUTCOME_STYLE } from './ciOutcome'
import { StatusPill } from '../signal/StatusMark'
import { CiWhyButton, useCiMayChange } from './CiJobDebug'
import { ConnectGithubAgain } from '../ConnectGithubAgain'

interface Props {
  jobs: CiJob[]
  fixLinks?: CiFixLinks
  /** Job to highlight and scroll to (from `/ci?job=`). */
  focusJobId?: string | null
  /**
   * Draw the Waiting and Running columns. Off on the Now view, where "Running now" right above
   * already lists every running and waiting job (the queue repeated all five, 2026-11-18).
   */
  showLive?: boolean
}

type Column = 'waiting' | 'running' | 'finished'

const COLUMN_META: Record<Column, { title: string; hint: string; empty: string; Icon: ComponentType<{ size?: number; className?: string }>; tone: string }> = {
  waiting: { title: 'Waiting', hint: 'for a free test machine', empty: 'Nothing is waiting. Every job got a machine.', Icon: IconClock, tone: CI_OUTCOME_STYLE.waiting.chip },
  running: { title: 'Running', hint: 'on a test machine now', empty: 'No machine is busy right now.', Icon: IconPlay, tone: CI_OUTCOME_STYLE.running.chip },
  finished: { title: 'Finished', hint: 'in the last 2 hours', empty: 'Nothing finished in the last 2 hours.', Icon: IconCheck, tone: CI_OUTCOME_STYLE.passed.chip },
}

type FinishedFilter = 'all' | 'code_failure' | 'infra' | 'cancelled' | 'passed'

// Every finished outcome has a filter, so the parts add up to "All" (2026-11-18: 2 + 0 + 13 of
// "All 30"; the 15 cancelled or skipped jobs had none).
const FILTERS: Array<{ id: FinishedFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'code_failure', label: CI_OUTCOME_STYLE.code_failure.label },
  { id: 'infra', label: CI_OUTCOME_STYLE.infra.label },
  { id: 'cancelled', label: 'Cancelled or skipped' },
  { id: 'passed', label: CI_OUTCOME_STYLE.passed.label },
]

/** Which filter a finished job counts under: anything not passed, failed or stopped is cancelled or skipped. */
function filterOf(j: CiJob): Exclude<FinishedFilter, 'all'> {
  const o = jobOutcome(j)
  return o === 'code_failure' || o === 'infra' || o === 'passed' ? o : 'cancelled'
}

/** @internal Exported for tests. Finished counts per filter; the parts always add up to `all`. */
export function finishedFilterCounts(finished: readonly CiJob[]): Record<FinishedFilter, number> {
  const c: Record<FinishedFilter, number> = { all: finished.length, code_failure: 0, infra: 0, cancelled: 0, passed: 0 }
  for (const j of finished) c[filterOf(j)]++
  return c
}

/** One pull request's jobs (same repo, workflow and PR), in the order given. */
export interface CiJobPrGroup {
  key: string
  repo: string
  workflowName: string | null
  prNumber: number | null
  jobs: CiJob[]
}

/**
 * Jobs of the same repo, workflow and PR under one header, groups in the order their first job
 * appears (worst first stays worst first). "tsumagoi · CI — PR Smoke Test · PR 1292" repeated
 * on every card (2026-11-18).
 *
 * @internal Exported for tests.
 */
export function groupJobsByPr(jobs: readonly CiJob[]): CiJobPrGroup[] {
  const by = new Map<string, CiJobPrGroup>()
  for (const j of jobs) {
    const key = `${j.repo}|${j.workflowName ?? ''}|${j.prNumber ?? ''}`
    const g = by.get(key) ?? { key, repo: j.repo, workflowName: j.workflowName ?? null, prNumber: j.prNumber ?? null, jobs: [] }
    g.jobs.push(j)
    by.set(key, g)
  }
  return [...by.values()]
}

/**
 * Finished jobs worst first: failed on the code, then stopped by the machine, then cancelled, and
 * passes last (2026-11-18: six identical "Passed" cards led the queue).
 *
 * @internal Exported for tests.
 */
export function finishedWorstFirst(jobs: readonly CiJob[]): CiJob[] {
  const rank: Partial<Record<CiJobOutcome, number>> = { code_failure: 0, infra: 1, cancelled: 2, passed: 3 }
  return jobs
    .map((j, i) => ({ j, i, r: rank[jobOutcome(j)] ?? 2 }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.j)
}

/** Cards a column shows before "Show N more": the page scrolls, never a column (no inner scrollbars). */
const COLUMN_SHOWN = 6

/** Shared 2xs secondary line: status, where it ran, the waiting hint. One style, so a card reads in three. */
const CARD_META = 'text-2xs text-fg-muted'

/** "glot.it" from "kensaurus/glot.it": the owner repeats on every card. */
function repoName(repo: string): string {
  return repo.split('/').pop() ?? repo
}

function RerunButton({ fixId, projectId }: { fixId: string; projectId: string }) {
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'error'>('idle')
  const [message, setMessage] = useState<string | null>(null)
  const [code, setCode] = useState<string | null>(null)
  const rerun = async () => {
    setState('busy')
    const res = await apiFetchMutate<CiRerunResult>(`/v1/admin/fixes/${fixId}/ci/rerun`, { method: 'POST', body: '{}' })
    if (res.ok) {
      setState('done')
      setMessage('Tests started again.')
    } else {
      setState('error')
      setMessage(rerunErrorText(res.error?.code, res.error?.message))
      setCode(res.error?.code ?? null)
    }
  }
  if (state === 'done') return <span className="text-xs font-medium text-ok">{message}</span>
  return (
    <>
      <button
        type="button"
        onClick={rerun}
        disabled={state === 'busy'}
        className="inline-flex items-center gap-1 rounded-sm border border-warn/40 bg-warn-muted/50 px-1.5 py-0.5 text-2xs font-medium text-warn-foreground hover:bg-warn-muted disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
        title="Run this fix's tests again. The machine stopped, so the code was never tested."
      >
        <IconRerun size={11} />
        {state === 'busy' ? 'Re-running…' : 'Re-run tests'}
      </button>
      {state === 'error' && message && <span className="w-full text-xs text-danger">{message}<ConnectGithubAgain code={code} projectId={projectId} /></span>}
    </>
  )
}

function JobCard({ job, column, now, fixLinks, focused, grouped = false, row = false }: { job: CiJob; column: Column; now: number; fixLinks?: CiFixLinks; focused: boolean; grouped?: boolean; /** One line of a full-width list, instead of a card in a column. */ row?: boolean }) {
  const transition = useMotionTransition()
  const ref = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView?.({ block: 'nearest' })
  }, [focused])
  const elapsed = jobElapsedSeconds(job, now)
  const fix = job.prNumber != null ? fixLinks?.get(fixLinkKey(job.repo, job.prNumber)) : undefined
  const hint = column === 'waiting' ? waitingHint(job) : null
  const outcome: CiJobOutcome = column === 'finished' ? jobOutcome(job) : column
  const s = CI_OUTCOME_STYLE[outcome]
  const runner = runnerDisplayName(job)
  // A finished job that did not pass, or a live one (Inspect / Cancel), opens the debug drawer.
  const debuggable = column !== 'finished' || outcome === 'code_failure' || outcome === 'infra'
  const mayChange = useCiMayChange()(job.projectId)
  const RunnerIcon = job.runnerKind === 'github_hosted' ? IconCloud : IconServer
  const link = useCiLink(ciJobKeys(job), ciJobKey(job.repo, job.jobName))

  return (
    <motion.li
      ref={ref}
      layout="position"
      layoutId={`ci-job-${job.id}`}
      transition={transition}
      data-testid={`ci-queue-job-${job.id}`}
      data-focused={focused || undefined}
      data-hl={link['data-hl']}
      onMouseEnter={link.onMouseEnter}
      onMouseLeave={link.onMouseLeave}
      // One chrome: a neutral border. The outcome is the icon chip and its name, not a second
      // coloured stripe on top of the border (owner, 2026-11-14: "double chrome").
      className={`${link.className} flex text-xs ${row ? 'flex-wrap items-center gap-x-4 gap-y-0.5 py-1.5' : 'flex-col gap-1 rounded-md border bg-surface-raised px-2.5 py-2'} ${
        focused ? 'border-brand ring-2 ring-brand/40' : row ? '' : 'border-edge-subtle'
      }`}
    >
      <div className={`flex min-w-0 items-start gap-1.5 ${row ? 'w-48' : ''}`}>
        <span className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-sm ${s.chip}`} title={s.meaning}>
          <s.Icon size={11} />
        </span>
        {/* Wraps to two lines instead of cutting "Checks (security, conventions…" mid-word. */}
        <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere pt-px font-semibold text-fg" title={job.workflowName ? `${job.workflowName} / ${job.jobName}` : job.jobName}>
          {job.jobName}
        </span>
      </div>
      <p className={CARD_META}>
        <span className="sr-only">Outcome: </span>
        {s.label}
        {column === 'waiting' && <> · {formatSeconds(elapsed)} so far</>}
        {column === 'running' && <> · {formatSeconds(elapsed)} so far</>}
        {column === 'finished' && job.durationSeconds != null && <> · ran {formatSeconds(job.durationSeconds)}</>}
        {job.prNumber && !grouped ? <span className="tabular-nums"> · PR #{job.prNumber}</span> : null}
      </p>
      <p className={`flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 ${CARD_META}`}>
        {/* Under a PR header the repo, workflow and PR are the header's, not every card's. */}
        {!grouped && (
          <span className="inline-flex min-w-0 items-center gap-1" title={job.repo}>
            <IconGit size={11} className="shrink-0" />
            <span className="truncate">
              {repoName(job.repo)}
              {job.workflowName ? ` · ${job.workflowName}` : ''}
            </span>
          </span>
        )}
        {runner && column !== 'waiting' && (
          <span className="inline-flex min-w-0 items-center gap-1">
            <RunnerIcon size={11} className="shrink-0" />
            <span className="truncate">{runner}</span>
          </span>
        )}
        {column === 'finished' && job.completedAt && (
          <span className="inline-flex items-center gap-1">
            <IconClock size={11} className="shrink-0" />
            <RelativeTime value={job.completedAt} />
          </span>
        )}
      </p>
      {hint && <p className={CARD_META}>{hint}</p>}
      {(job.htmlUrl || fix || debuggable) && (
        <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-xs ${row ? 'ml-auto flex-row-reverse' : 'mt-0.5'}`}>
          {debuggable && <CiWhyButton jobId={job.id} />}
          {column === 'finished' && outcome === 'infra' && mayChange && fix?.fixId && <RerunButton fixId={fix.fixId} projectId={job.projectId} />}
          {fix && (
            <Link to={`/reports/${fix.reportId}`} className={`inline-flex items-center gap-1 ${LINK_ACCENT}`}>
              Open the fix in Mushi Mushi
              <IconArrowRight size={11} />
            </Link>
          )}
          {job.htmlUrl && (
            <a href={job.htmlUrl} target="_blank" rel="noopener noreferrer" className={`inline-flex items-center gap-1 ${LINK_ACCENT}`}>
              {outcome === 'code_failure' ? 'Open on GitHub' : 'View on GitHub'}
              <IconExternalLink size={11} />
            </a>
          )}
        </div>
      )}
    </motion.li>
  )
}

export function CiQueueBoard({ jobs, fixLinks, focusJobId, showLive = true }: Props) {
  const live = jobs.some((j) => j.status === 'queued' || j.status === 'in_progress' || j.status === 'waiting' || j.status === 'pending')
  const now = useNow(1000, live)
  // Columns re-sort on new data, not on every tick.
  // A job that failed only because another one did has no card of its own: that failure is here already (BL-430).
  const queue = useMemo(() => buildCiQueue(jobs.filter((j) => !j.repeats || j.id === focusJobId), Date.now()), [jobs, focusJobId])
  const [filter, setFilter] = useState<FinishedFilter>('all')
  const finishedCounts = useMemo(() => finishedFilterCounts(queue.finished), [queue.finished])
  const [expanded, setExpanded] = useState<Record<Column, boolean>>({ waiting: false, running: false, finished: false })
  // Passes fold into one row under the problems; "Passed" in the filter shows them as cards.
  const [showPassed, setShowPassed] = useState(false)
  // Cancelled and skipped jobs fold the same way: "Skipped" cards sat in the failures-first grid (round 3).
  const [showSkipped, setShowSkipped] = useState(false)
  // An empty column is not drawn ("Waiting 0", "Running 0" boxes said nothing, 2026-11-18). Three
  // columns from lg up: at 768 each was about 230 px and every title cut off.
  const columns = (showLive ? (['waiting', 'running', 'finished'] as const) : (['finished'] as const)).filter((col) => queue[col].length > 0)
  const gridCols = columns.length === 3 ? 'lg:grid-cols-3' : columns.length === 2 ? 'lg:grid-cols-2' : ''
  // One column alone gets the full width: its cards flow in a grid instead of one long stack.
  const single = columns.length === 1

  return (
    <LayoutGroup id="ci-queue">
      {queue.finished.length > 0 && (
        // Above the columns, not inside Finished: a third of the board is too narrow for the four
        // outcomes, which wrapped to two rows as chips at 1280 (owner, 2026-11-14).
        // The window is named once, in the column header; "All N" is the count (round 3: "2 hours" ×3, "42" ×2).
        <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1">
          <SegmentedControl<FinishedFilter>
            value={filter}
            options={FILTERS.map((f) => ({ id: f.id, label: f.label, count: finishedCounts[f.id] }))}
            onChange={setFilter}
            ariaLabel="Show finished jobs"
            size="sm"
            wrap
          />
        </div>
      )}
      {/* items-start: a short column stays short instead of stretching to the longest one. */}
      <div className={`grid items-start gap-3 ${gridCols}`} data-testid="ci-queue">
        {columns.length === 0 && (
          <p className="text-xs text-fg-muted">{showLive ? 'Nothing waiting, running or finished in the last 2 hours.' : 'Nothing finished in the last 2 hours.'}</p>
        )}
        {columns.map((col) => {
          const meta = COLUMN_META[col]
          const all = queue[col]
          const sorted = col === 'finished' ? finishedWorstFirst(all) : all
          const passed = col === 'finished' && filter === 'all' ? sorted.filter((j) => jobOutcome(j) === 'passed') : []
          const skipped = col === 'finished' && filter === 'all' ? sorted.filter((j) => filterOf(j) === 'cancelled') : []
          const foldPassed = passed.length > 0 && !showPassed && !passed.some((j) => j.id === focusJobId)
          const foldSkipped = skipped.length > 0 && !showSkipped && !skipped.some((j) => j.id === focusJobId)
          const list =
            col === 'finished' && filter !== 'all'
              ? sorted.filter((j) => filterOf(j) === filter)
              : sorted.filter((j) => !(foldPassed && jobOutcome(j) === 'passed') && !(foldSkipped && filterOf(j) === 'cancelled'))
          // The page scrolls, not the column: an inner scrollbar sat on the cards' right edge
          // (owner, 2026-11-14). A `?job=` deep link past the cap opens the column in full.
          const focusAt = focusJobId ? list.findIndex((j) => j.id === focusJobId) : -1
          const shown = expanded[col] || focusAt >= COLUMN_SHOWN ? list : list.slice(0, COLUMN_SHOWN)
          const hidden = list.length - shown.length
          return (
            <section key={col} aria-labelledby={`ci-queue-${col}`} className="flex min-w-0 flex-col gap-2">
              <div className="flex items-center gap-2 px-0.5">
                <span className={`inline-flex h-5 w-5 items-center justify-center rounded-sm ${meta.tone}`}>
                  <meta.Icon size={11} />
                </span>
                <h3 id={`ci-queue-${col}`} className="text-xs font-semibold text-fg">
                  {meta.title}
                </h3>
                {/* The filter's "All N" shows the finished count; here it stays for screen readers only. */}
                <span
                  className={`rounded-full bg-surface-raised px-1.5 text-3xs font-medium tabular-nums text-fg-secondary ${col === 'finished' ? 'sr-only' : ''}`}
                  data-testid={`ci-queue-count-${col}`}
                >
                  {all.length}
                </span>
                {all.length > 0 && <span className="min-w-0 truncate text-3xs text-fg-muted">{meta.hint}</span>}
              </div>
              {list.length === 0 ? (
                passed.length > 0 || skipped.length > 0 ? null : <p className="px-0.5 text-xs text-fg-muted">{all.length === 0 ? meta.empty : 'No finished jobs with this outcome.'}</p>
              ) : (
                <ul className={`relative ${single ? 'divide-y divide-rule-subtle border-y border-rule-subtle' : 'flex flex-col gap-1.5'}`} data-testid={`ci-queue-list-${col}`}>
                  {/* `relative` makes this list the containing block of the cards' sr-only (absolute) labels.
                      Without it they anchored to <main>: 60 waiting jobs once added about 12,000 px of
                      empty page scroll under the queue (2026-11-06). */}
                  {groupJobsByPr(shown).map((g) =>
                    g.jobs.length === 1 ? (
                      <JobCard key={g.jobs[0].id} job={g.jobs[0]} column={col} now={now} fixLinks={fixLinks} focused={g.jobs[0].id === focusJobId} row={single} />
                    ) : (
                      // One header for the PR's jobs; the cards under it name only the job and how it ended.
                      <li key={g.key} className={`flex flex-col gap-1.5 ${single ? 'pt-1.5' : ''}`} data-testid="ci-queue-pr-group">
                        <p className={`flex min-w-0 flex-wrap items-center gap-x-1.5 px-0.5 ${CARD_META}`} title={g.repo}>
                          <IconGit size={11} className="shrink-0" />
                          <span className="font-semibold text-fg-secondary">{repoName(g.repo)}</span>
                          {g.workflowName && <span>· {g.workflowName}</span>}
                          {g.prNumber != null && <span className="tabular-nums">· PR #{g.prNumber}</span>}
                          <span className="tabular-nums">· {g.jobs.length} jobs</span>
                        </p>
                        <ul className={single ? 'divide-y divide-rule-subtle' : 'flex flex-col gap-1.5'}>
                          {g.jobs.map((job) => (
                            <JobCard key={job.id} job={job} column={col} now={now} fixLinks={fixLinks} focused={job.id === focusJobId} grouped row={single} />
                          ))}
                        </ul>
                      </li>
                    ),
                  )}
                </ul>
              )}
              {hidden > 0 && (
                <Btn kind="open" glyph="down" type="button" variant="ghost" size="sm" className="self-start" onClick={() => setExpanded((e) => ({ ...e, [col]: true }))}>
                  Show {hidden} more
                </Btn>
              )}
              {(passed.length > 0 || skipped.length > 0) && (
                <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  {skipped.length > 0 && (
                    <button
                      type="button"
                      className="inline-flex items-center gap-2 self-start rounded-sm px-0.5 text-2xs whitespace-nowrap text-fg-secondary hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
                      aria-expanded={showSkipped}
                      onClick={() => setShowSkipped((v) => !v)}
                      data-testid="ci-queue-skipped-toggle"
                    >
                      <StatusPill status="cancelled" label={`${skipped.length} cancelled or skipped`} />
                      {showSkipped ? 'Hide' : 'Show'}
                    </button>
                  )}
                  {passed.length > 0 && (
                    <button
                      type="button"
                      className="inline-flex items-center gap-2 self-start rounded-sm px-0.5 text-2xs whitespace-nowrap text-fg-secondary hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
                      aria-expanded={showPassed}
                      onClick={() => setShowPassed((v) => !v)}
                      data-testid="ci-queue-passed-toggle"
                    >
                      <StatusPill status="passed" label={`${passed.length} passed`} />
                      {showPassed ? 'Hide' : 'Show'}
                    </button>
                  )}
                </span>
              )}
            </section>
          )
        })}
      </div>
    </LayoutGroup>
  )
}
