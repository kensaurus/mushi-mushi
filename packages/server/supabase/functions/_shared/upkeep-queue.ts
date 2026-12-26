/**
 * FILE: packages/server/supabase/functions/_shared/upkeep-queue.ts
 * PURPOSE: What the next upkeep request gets (ADR 0161): the next job of the list, or the reason to wait and
 *          what a person can do about it. The settings page and the route that gives out jobs both ask here,
 *          so they never say two things.
 *
 * Pure: no database, no network. Texts hold only words of ours, numbers, times and commits; what an agent or a
 * tool wrote stays in fields of its own.
 */

import { nextUpkeepItem, runCollects, UPKEEP_LIMITS, UPKEEP_RUN, upkeepKey, type UpkeepItem, type UpkeepKind, type UpkeepSkip } from './upkeep.ts'

/** Minutes a job is held: while the change is made, and while its proof is owed. */
export const UPKEEP_HOLD = { change: 45, proof: 24 * 60 } as const
/** Jobs in 24 hours. The table has the same numbers; upkeep-runs-migration.runtime.test.ts compares them. */
export const UPKEEP_JOBS_PER_DAY = { byDefault: 3, min: 1, max: 50 } as const
const DAY_MS = 24 * 60 * 60_000
/** This many jobs in a row that did not work out end the giving out until a person has looked. */
const FAILED_IN_A_ROW = 3
/** A job that never got to an agent costs nothing, so something else has to end the trying. */
const WORKER_FAILS_A_DAY = 5

type UpkeepJobState = 'held' | 'awaiting_proof' | 'accepted' | 'machine_only' | 'refused' | 'nothing_to_do' | 'given_back'

/** What is read of a job; the hold_id is not in it. */
export interface UpkeepJobRow {
  id: string
  skill_run_id: string
  job: number
  item_kind: UpkeepKind
  item: UpkeepItem
  finding_key: string
  state: UpkeepJobState
  reason: string | null
  detail: string | null
  held_until: string | null
  holds: number
  start_sha: string
  commit_sha: string | null
  branch: string | null
  server_check: Record<string, unknown> | null
  machine_proof: Record<string, unknown> | null
  proof_by_key: string | null
  proof_at: string | null
  created_at: string
  finished_at: string | null
}

/** Its own pull request; the same and into the merge queue; a person merges the branch; a person drops it. */
export type UpkeepEnd = 'pull_request' | 'release' | 'by_hand' | 'drop'

export interface UpkeepRunRow {
  id: string
  status: string
  base_sha: string | null
  head_sha: string | null
  branch: string | null
  sealed_at: string | null
  /** How the closed run ends; null while it takes jobs. */
  end_as: UpkeepEnd | null
  /** The run's report, written once its pull request is open. */
  current_report_id: string | null
  stop_reason: string | null
  created_at: string
}

export interface UpkeepSettings {
  enabled: boolean
  kinds: UpkeepKind[]
  runOn: 'own_agent' | 'lane'
  jobsPerDay: number
  /** The app sends its fixes in release batches, so a run may hold more before it ends. */
  trains: boolean
  /** Only its owner merges in this app, so no run goes into the merge queue. */
  ownerMerges: boolean
}

/** One row of the newest list. `key` is the sha256 of the item's key, as the tables hold it. */
export interface UpkeepListed {
  id: string
  key: string
  item: UpkeepItem
  leftAlone: boolean
}

export interface UpkeepList {
  commit: string | null
  at: string
  items: UpkeepListed[]
}

type UpkeepWait =
  | 'worker_lane' | 'own_agent' | 'worker_fails' | 'run_closed' | 'job_open' | 'proof_owed' | 'failed_three_times'
  | 'no_pull_request' | 'waits_for_pull_request' | 'daily_limit' | 'no_list' | 'nothing_left' | 'repository_unreadable'

/** Why an entry of the list makes no job. */
export type UpkeepNoJob = UpkeepSkip | 'kind_off'

type UpkeepStep =
  | { do: 'job'; listed: UpkeepListed; kept: Partial<Record<UpkeepNoJob, number>> }
  /** A job whose time ran out: the one who asks now takes it over. */
  | { do: 'take_over'; job: UpkeepJobRow }
  | { do: 'wait'; why: UpkeepWait; text: string; job?: number; kept?: Partial<Record<UpkeepNoJob, number>> }

const isOpen = (j: Pick<UpkeepJobRow, 'state'>) => j.state === 'held' || j.state === 'awaiting_proof'
/** Its commit is part of the run. */
export const isKept = (j: Pick<UpkeepJobRow, 'state'>) => j.state === 'accepted' || j.state === 'machine_only'

/** Ended before an agent did anything, so it counts neither as a job of the day nor as a failed one. */
const NO_WORK = new Set(['already_gone', 'not_plain', 'for_a_person', 'turned_off', 'worker_failed'])
/** The project was red before the change, or the machine gave out: the item itself was not tried. */
const NOT_ITS_FAULT = new Set(['no_config', 'install_failed', 'find_red_before', 'typecheck_red_before', 'tests_red_before', 'turned_off', 'stopped_by_person', 'worker_failed', 'worker_stopped'])

const byJob = (a: UpkeepJobRow, b: UpkeepJobRow) => a.job - b.job

/** The commit the next job builds on: the last one this run took in, else where the run began. */
export function upkeepHead(run: Pick<UpkeepRunRow, 'base_sha'>, jobs: readonly UpkeepJobRow[]): { sha: string | null; branch: string | null } {
  const last = jobs.filter(isKept).sort(byJob).at(-1)
  return { sha: last?.commit_sha ?? run.base_sha, branch: last?.branch ?? null }
}

/** Changed lines outside tests: what the server read, else what the machine said. */
export function upkeepLines(j: UpkeepJobRow): number {
  const numbers = (j.server_check ?? j.machine_proof?.['numbers']) as { lines?: unknown } | null | undefined
  return typeof numbers?.lines === 'number' ? numbers.lines : 0
}

/** The name of a job in its branch and its folder. A job that changed hands gets a new one, so an old branch is not in the way. */
export function upkeepJobName(j: Pick<UpkeepJobRow, 'skill_run_id' | 'job' | 'holds'>): string {
  return `${j.skill_run_id.slice(0, 8)}-${j.job}${j.holds > 1 ? `-${j.holds}` : ''}`
}
export const upkeepJobBranch = (name: string) => `mushi/upkeep-job/${name}`

/** "2026-12-26 14:45 UTC" */
export const utc = (at: string | number) => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

function failedInARow(jobs: readonly UpkeepJobRow[]): boolean {
  const last = jobs
    .filter((j) => !isOpen(j) && !(j.state === 'given_back' && (NO_WORK.has(j.reason ?? '') || j.reason === 'stopped_by_person')))
    .sort(byJob)
    .slice(-FAILED_IN_A_ROW)
  return last.length === FAILED_IN_A_ROW && last.every((j) => j.state === 'refused' || j.state === 'given_back')
}

/** The run has all it takes, or its first change is a week old: its pull request comes next. */
export const upkeepRunIsFull = (settings: Pick<UpkeepSettings, 'trains'>, kept: readonly UpkeepJobRow[], now: Date): boolean =>
  runCollects({
    trains: settings.trains,
    jobs: kept.length,
    lines: kept.reduce((sum, j) => sum + upkeepLines(j), 0),
    firstAcceptedAt: kept.map((j) => j.finished_at).filter((t) => t !== null).sort()[0] ?? null,
    now,
  }) === 'open_pull_request'

interface UpkeepAsk {
  settings: UpkeepSettings
  /** Who asks: a person's own agent, or a worker lane. */
  by: UpkeepSettings['runOn']
  run: UpkeepRunRow | null
  /** Every job of the app that is still needed: those of the open run, and those of the last 30 days. */
  jobs: readonly UpkeepJobRow[]
  list: UpkeepList | null
  /** Files an open fix of the app changes. */
  openFiles: ReadonlySet<string>
  now: Date
}

/** The next item of a list, and for every other entry that makes no job the reason, by the entry's id. */
export function chooseFromList(a: Pick<UpkeepAsk, 'settings' | 'jobs' | 'openFiles' | 'now'>, items: readonly UpkeepListed[]): { listed: UpkeepListed | null; why: ReadonlyMap<string, UpkeepNoJob> } {
  // The tables hold a hash of the key; the rule below compares the key itself.
  const triedAt = new Map<string, string>()
  const tried = new Map<string, string>()
  for (const j of a.jobs) {
    if (NOT_ITS_FAULT.has(j.reason ?? '')) continue
    if ((tried.get(j.finding_key) ?? '') < j.created_at) tried.set(j.finding_key, j.created_at)
  }
  const why = new Map<string, UpkeepNoJob>()
  const leftAlone = new Set<string>()
  const byKey = new Map<string, UpkeepListed>()
  for (const l of items) {
    // A kind that is never given out is not "off": nobody can turn it on.
    if (UPKEEP_LIMITS[l.item.kind].offered && !a.settings.kinds.includes(l.item.kind)) {
      why.set(l.id, 'kind_off')
      continue
    }
    const key = upkeepKey(l.item)
    byKey.set(key, l)
    if (l.leftAlone) leftAlone.add(key)
    const at = tried.get(l.key)
    if (at) triedAt.set(key, at)
  }
  const { item, skipped } = nextUpkeepItem([...byKey.values()].map((l) => l.item), { leftAlone, triedAt, openFiles: a.openFiles, now: a.now })
  for (const s of skipped) why.set(byKey.get(upkeepKey(s.item))!.id, s.why)
  return { listed: item && byKey.get(upkeepKey(item))!, why }
}

export function nextUpkeepStep(a: UpkeepAsk): UpkeepStep {
  const now = a.now.getTime()
  const wait = (why: UpkeepWait, text: string, more: { job?: number } = {}): UpkeepStep => ({ do: 'wait', why, text, ...more })
  if (a.settings.runOn !== a.by) {
    return a.by === 'own_agent'
      ? wait('worker_lane', 'This app gives its upkeep jobs to a worker. To use your own agent, change that in the clean-up settings of the app.')
      : wait('own_agent', 'This app gives its upkeep jobs to your own agent. To use a worker, change that in the clean-up settings of the app.')
  }

  const jobs = a.run ? a.jobs.filter((j) => j.skill_run_id === a.run!.id) : []
  const kept = jobs.filter(isKept)
  if (a.run?.sealed_at) {
    if (a.run.stop_reason && !a.run.current_report_id) return wait('no_pull_request', 'This run is closed, but its pull request is not open. The page Code clean-up says why.')
    return wait('run_closed', `This run is closed. Its ${count(kept.length, 'change')} ${kept.length === 1 ? 'goes' : 'go'} out in one pull request. The next run starts when that is merged or closed.`)
  }

  const open = jobs.find(isOpen)
  if (open?.held_until) {
    if (Date.parse(open.held_until) <= now) return { do: 'take_over', job: open }
    return open.state === 'held'
      ? wait('job_open', `Job ${open.job} is being worked on until ${utc(open.held_until)}. One job at a time: the next one builds on it.`, { job: open.job })
      : wait('proof_owed', `Job ${open.job} waits for its proof until ${utc(open.held_until)}. Run this on a machine that can run your tests: mushi upkeep prove ${open.job} ${open.commit_sha?.slice(0, 12) ?? ''}`, { job: open.job })
  }

  if (failedInARow(jobs)) {
    return wait('failed_three_times', `${FAILED_IN_A_ROW} jobs in a row did not work out. Look at their reasons, then close this run in the console. The next one starts fresh.`)
  }

  const fails = a.jobs.filter((j) => j.reason === 'worker_failed' && now - Date.parse(j.created_at) < DAY_MS).map((j) => Date.parse(j.created_at)).sort((x, y) => x - y)
  if (a.by === 'lane' && fails.length >= WORKER_FAILS_A_DAY) {
    return wait('worker_fails', `The worker could not start a job ${fails.length} times in the last 24 hours. The jobs say why, and mushi work --daemon on that machine shows the same lines. It tries again at ${utc(fails[fails.length - WORKER_FAILS_A_DAY]! + DAY_MS)}.`)
  }

  if (upkeepRunIsFull(a.settings, kept, a.now)) return wait('waits_for_pull_request', `This run holds ${count(kept.length, 'change')} and takes no more. They go out in one pull request.`)

  const today = a.jobs
    .filter((j) => now - Date.parse(j.created_at) < DAY_MS && !(j.state === 'given_back' && NO_WORK.has(j.reason ?? '')))
    .map((j) => Date.parse(j.created_at))
    .sort((x, y) => x - y)
  if (today.length >= a.settings.jobsPerDay) {
    const free = today[today.length - a.settings.jobsPerDay]! + DAY_MS
    return wait('daily_limit', `${count(today.length, 'job')} in the last 24 hours is the most this app allows. The next one can start at ${utc(free)}.`)
  }

  if (!a.list) return wait('no_list', 'There is no list yet. Run this in the project: mushi code-health find --send')

  const { listed, why } = chooseFromList(a, a.list.items)
  const keptBack: Partial<Record<UpkeepNoJob, number>> = {}
  for (const w of why.values()) keptBack[w] = (keptBack[w] ?? 0) + 1
  if (listed) return { do: 'job', listed, kept: keptBack }
  return {
    do: 'wait',
    why: 'nothing_left',
    text: a.list.items.length === 0
      ? 'The tools found nothing. Good. After your next changes, run this again: mushi code-health find --send'
      : `Nothing on the list is left for a job. Each of its ${count(a.list.items.length, 'entry', 'entries')} says why. Items that were tried rest for ${UPKEEP_RUN.restDays} days.`,
    kept: keptBack,
  }
}
