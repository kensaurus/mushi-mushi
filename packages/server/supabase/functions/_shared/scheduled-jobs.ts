/**
 * FILE: _shared/scheduled-jobs.ts
 * PURPOSE: One row per scheduled job in the pg_cron catalog, with one status word
 *          (OK / Needs you / Running / Not checked / Off, the console's shared vocabulary),
 *          the last run time and the reason. The Health page, its overview count, the
 *          stats banner and the server doctor all read these rows, so "N of M OK" counts
 *          every job, not a hand-picked three (2026-12-05: the page said "Jobs OK 3/3"
 *          while 79 jobs ran, one of them read "running" for four days).
 *
 * Sources, all read-only:
 *   - public.mushi_scheduled_jobs(): the active pg_cron jobs, the edge function each
 *     one calls (cron_http_post / edge_function_post), and pg_cron's own last run.
 *   - cron_runs_latest: the newest cron_runs row per job_name. A function writes its
 *     own `<fn>` rows; the cron watchdog writes `http:<fn>` (did the call answer).
 *   - MIGRATION_JOBS: what the migrations schedule. A job that is not in the scheduler has
 *     no row in either source, so without this list it was missing in silence.
 */

import { MIGRATION_JOBS } from './scheduled-jobs.generated.ts'

export type JobWord = 'OK' | 'Needs you' | 'Running' | 'Not checked' | 'Off'
export type JobTone = 'ok' | 'warn' | 'danger' | 'info' | 'off'

/** One active pg_cron job (public.mushi_scheduled_jobs()). */
export interface CatalogJob {
  jobname: string
  schedule: string
  /** The edge function the job calls, when it calls one. */
  target: string | null
  last_cron_at: string | null
  /** pg_cron: starting / running / sending / connecting / succeeded / failed. */
  last_cron_status: string | null
  last_cron_message: string | null
}

/** One cron_runs_latest row. */
export interface LatestRun {
  job_name: string
  status: string
  started_at: string
  duration_ms?: number | null
  error_message?: string | null
}

export interface ScheduledJobView {
  /** Short name: the pg_cron name without the `mushi-` prefix and cadence suffix. */
  key: string
  jobname: string
  schedule: string
  word: JobWord
  tone: JobTone
  reason: string
  lastRunAt: string | null
  /** Needs you because the last run failed or stopped. */
  failed: boolean
  /** Needs you because it has not run for 3 times its interval (or its nightly pause and one interval), or is not scheduled at all. */
  late: boolean
  /** Minutes between its runs, and after how many without one it is late; null for a schedule nobody can read. */
  everyMin?: number | null
  lateAfterMin?: number | null
  /** The migrations schedule it and the scheduler does not have it (or has it paused). */
  notScheduled?: true
}

/**
 * Jobs that are off on purpose, each with its reason. They get no row while they are off (a job
 * that never runs would read as a problem). Without an entry here a missing job is "Needs you",
 * and a job a migration pauses fails scheduled-jobs.test.ts.
 */
export const OFF_ON_PURPOSE: Readonly<Record<string, string>> = {
  'mushi-reward-payout-aggregator': 'Payouts have not launched. An operator turns it on (migration 20260922000010).',
  'tremendous-redemption-worker': 'It sends real gift-card orders, and payouts have not launched. An operator turns it on (migration 20261010181000).',
}

/**
 * Jobs that delete stored data and stay off until the owner of the server decides about it. While one is
 * off it is listed as "Off" with this reason, and counted nowhere: it needs nobody, and the doctor must not
 * tell anyone to schedule it.
 */
export const OFF_UNTIL_DECIDED: Readonly<Record<string, string>> = {
  'mushi-discovery-events-prune': 'Off until the owner decides: it deletes old found pages.',
  'prune-end-user-activity': 'Off until the owner decides: it deletes old visits and other activity.',
  prune_graph_edges_per_project: 'Off until the owner decides: it deletes old links between bugs, screens and code.',
}

/** A run with no result after this long was stopped (no job has taken 5 minutes). */
const RUN_STOPPED_AFTER_MIN = 30
/** A function's own row this close to the watchdog's row describes the same call. */
const SAME_CALL_WINDOW_MIN = 15

const CADENCE_SUFFIX = /-(daily|nightly|weekly|hourly|tick|\d+m)$/

/** `mushi-judge-batch-nightly` → `judge-batch`; `qa-story-runner-tick` → `qa-story-runner`. */
export function jobKey(jobname: string): string {
  return jobname.replace(/^mushi-/, '').replace(CADENCE_SUFFIX, '') || jobname
}

function stepOf(field: string): number | null {
  const m = /^(?:\*|\d+-\d+)\/(\d+)$/.exec(field)
  return m ? Number(m[1]) : null
}

/**
 * Minutes between runs for a 5-field cron expression, or null when it is not one of
 * the shapes the catalog uses. Conservative: a list counts as evenly spaced.
 */
export function cronCadenceMinutes(schedule: string): number | null {
  const f = schedule.trim().split(/\s+/)
  if (f.length !== 5) return null
  const [min, hour, dom, mon, dow] = f
  const count = (field: string) => (/^[\d,]+$/.test(field) ? field.split(',').length : null)

  let minuteCadence: number | null
  if (min === '*') minuteCadence = 1
  else if (stepOf(min) != null) minuteCadence = stepOf(min)
  else if (count(min) != null) minuteCadence = 60 / count(min)!
  else return null

  let cadence: number
  if (hour === '*') cadence = minuteCadence!
  else if (stepOf(hour) != null) cadence = 60 * stepOf(hour)!
  else if (count(hour) != null) cadence = (60 * 24) / count(hour)!
  else if (/^\d+-\d+$/.test(hour)) cadence = 60
  else return null

  if (dow !== '*') {
    const days = count(dow)
    if (days == null) return null
    cadence = Math.max(cadence, (60 * 24 * 7) / days)
  }
  if (dom !== '*' || mon !== '*') cadence = Math.max(cadence, 60 * 24 * 31)
  return Math.round(cadence)
}

/** Minutes from the last run of one day to the first of the next, for a job that runs in some hours only ('41 19-22 * * *'); else 0. */
function quietMinutes(schedule: string): number {
  const m = /^(\d+)-(\d+)(?:\/(\d+))?$/.exec(schedule.trim().split(/\s+/)[1] ?? '')
  if (!m) return 0
  const [from, to, step] = [Number(m[1]), Number(m[2]), Number(m[3] ?? 1)]
  return (24 - Math.floor((to - from) / step) * step) * 60
}

/** Late after 3 intervals, or one interval past the longest pause its schedule has by itself. */
function lateAfterMinutes(cadence: number, schedule: string): number {
  return Math.max(cadence * 3, cadence + 10, quietMinutes(schedule) && quietMinutes(schedule) + cadence)
}

function minutesSince(iso: string, now: number): number {
  return Math.max(0, (now - Date.parse(iso)) / 60_000)
}

/** "45 min", "5 h", "9 days". */
export function ageText(minutes: number): string {
  if (minutes < 60) return `${Math.max(1, Math.round(minutes))} min`
  if (minutes < 60 * 48) return `${Math.round(minutes / 60)} h`
  return `${Math.round(minutes / (60 * 24))} days`
}

/** The first clause of a stored error, without SQL prefixes. */
function firstClause(message: string | null | undefined): string {
  const line = (message ?? '').split('\n')[0].replace(/^ERROR:\s*/, '').trim()
  const cut = line.search(/[:.](\s|$)/)
  return (cut > 0 ? line.slice(0, cut) : line).slice(0, 160)
}

function newest(rows: Array<LatestRun | undefined>): LatestRun | undefined {
  return rows
    .filter((r): r is LatestRun => !!r)
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at))[0]
}

/** The result row that says how the job's last run went (see the file header). */
function resultRow(job: CatalogJob, key: string, latest: ReadonlyMap<string, LatestRun>): { row?: LatestRun; viaWatchdog: boolean } {
  const own = newest([job.target ? latest.get(job.target) : undefined, latest.get(key), latest.get(job.jobname)])
  const http = job.target ? latest.get(`http:${job.target}`) : undefined
  if (own && (!http || Date.parse(own.started_at) >= Date.parse(http.started_at) - SAME_CALL_WINDOW_MIN * 60_000)) {
    return { row: own, viaWatchdog: false }
  }
  return { row: http ?? own, viaWatchdog: !!http }
}

function view(job: CatalogJob, key: string, latest: ReadonlyMap<string, LatestRun>, now: number): ScheduledJobView {
  const cadence = cronCadenceMinutes(job.schedule)
  const base = { key, jobname: job.jobname, schedule: job.schedule, everyMin: cadence, lateAfterMin: cadence == null ? null : lateAfterMinutes(cadence, job.schedule) }
  const found = resultRow(job, key, latest)
  // A failure from an older tick that a newer, settled tick has replaced is history: the
  // watchdog records every failed call within 30 minutes, so none since means none.
  const superseded =
    !!found.row &&
    found.row.status !== 'success' &&
    job.last_cron_status === 'succeeded' &&
    !!job.last_cron_at &&
    Date.parse(found.row.started_at) < Date.parse(job.last_cron_at) - SAME_CALL_WINDOW_MIN * 60_000 &&
    minutesSince(job.last_cron_at, now) > RUN_STOPPED_AFTER_MIN
  const row = superseded ? undefined : found.row
  const viaWatchdog = found.viaWatchdog
  const times = [job.last_cron_at, row?.started_at].filter((t): t is string => !!t)
  const lastRunAt = times.length ? times.reduce((a, b) => (Date.parse(a) >= Date.parse(b) ? a : b)) : null
  const needs = (tone: 'warn' | 'danger', reason: string, failed: boolean, late = false): ScheduledJobView => ({
    ...base, word: 'Needs you', tone, reason, lastRunAt, failed, late,
  })

  // The scheduler itself could not run the command (its newest record, not an older one).
  if (
    job.last_cron_status === 'failed' &&
    job.last_cron_at &&
    (!row || Date.parse(job.last_cron_at) >= Date.parse(row.started_at) - 60_000)
  ) {
    return needs('danger', `The scheduler could not run it: ${firstClause(job.last_cron_message) || 'no reason given'}`, true)
  }

  if (row) {
    const age = minutesSince(row.started_at, now)
    if (row.status === 'running') {
      if (age < RUN_STOPPED_AFTER_MIN) {
        return { ...base, word: 'Running', tone: 'info', reason: `Started ${ageText(age)} ago`, lastRunAt, failed: false, late: false }
      }
      return needs('danger', 'Stopped without finishing', true)
    }
    if (row.status === 'error') return needs('danger', firstClause(row.error_message) || 'The last run failed', true)
    if (row.status === 'degraded') {
      return needs('warn', viaWatchdog ? 'No answer within the time limit' : firstClause(row.error_message) || 'Finished with problems', false)
    }
  } else if (job.last_cron_status && job.last_cron_status !== 'succeeded' && job.last_cron_status !== 'failed' && job.last_cron_at) {
    const age = minutesSince(job.last_cron_at, now)
    if (age < RUN_STOPPED_AFTER_MIN) {
      return { ...base, word: 'Running', tone: 'info', reason: `Started ${ageText(age)} ago`, lastRunAt, failed: false, late: false }
    }
  }

  if (!lastRunAt) {
    return { ...base, word: 'Not checked', tone: 'off', reason: 'No run on record yet', lastRunAt: null, failed: false, late: false }
  }

  const since = minutesSince(lastRunAt, now)
  if (cadence != null && since > lateAfterMinutes(cadence, job.schedule)) {
    return needs('warn', `Last ran ${ageText(since)} ago; it runs every ${ageText(cadence)}`, false, true)
  }

  // A gated job's tick often calls nothing: then the scheduler's tick is the news, not an old result.
  const current = row && Date.parse(row.started_at) >= Date.parse(lastRunAt) - SAME_CALL_WINDOW_MIN * 60_000
  const took = current && row?.duration_ms && row.duration_ms > 0 ? ` in ${Math.max(1, Math.round(row.duration_ms / 1000))} s` : ''
  return { ...base, word: 'OK', tone: 'ok', reason: current ? `Finished${took}` : 'Ran on schedule', lastRunAt, failed: false, late: false }
}

function notScheduledView(jobname: string, schedule: string): ScheduledJobView {
  return {
    key: jobKey(jobname), jobname, schedule, word: 'Needs you', tone: 'warn', lastRunAt: null, failed: false, late: true, notScheduled: true,
    reason: 'Not in the scheduler, or paused there, although a migration schedules it',
  }
}

function offView(jobname: string, schedule: string, reason: string): ScheduledJobView {
  return { key: jobKey(jobname), jobname, schedule, word: 'Off', tone: 'off', reason, lastRunAt: null, failed: false, late: false }
}

/**
 * Every active pg_cron job and every job of `expected` that is not among them and not off on purpose, sorted:
 * Needs you first, then Running, Not checked, OK, Off; then by name.
 */
export function scheduledJobViews(
  catalog: ReadonlyArray<CatalogJob>,
  latestRows: ReadonlyArray<LatestRun>,
  now: Date,
  expected: ReadonlyArray<readonly [jobname: string, schedule: string]> = [],
  offOnPurpose: Readonly<Record<string, string>> = OFF_ON_PURPOSE,
): ScheduledJobView[] {
  const active = new Set(catalog.map((j) => j.jobname))
  const missing = expected
    .filter(([name]) => !active.has(name) && !offOnPurpose[name])
    .map(([name, schedule]) => (OFF_UNTIL_DECIDED[name] ? offView(name, schedule, OFF_UNTIL_DECIDED[name]) : notScheduledView(name, schedule)))
  const latest = new Map(latestRows.map((r) => [r.job_name, r]))
  const seen = new Map<string, number>()
  for (const j of catalog) seen.set(jobKey(j.jobname), (seen.get(jobKey(j.jobname)) ?? 0) + 1)
  const order: Record<JobWord, number> = { 'Needs you': 0, Running: 1, 'Not checked': 2, OK: 3, Off: 4 }
  return catalog
    .map((j) => view(j, (seen.get(jobKey(j.jobname)) ?? 0) > 1 ? j.jobname : jobKey(j.jobname), latest, now.getTime()))
    .concat(missing.map((m) => (seen.has(m.key) ? { ...m, key: m.jobname } : m)))
    .sort((a, b) => order[a.word] - order[b.word] || (a.tone === 'danger' ? -1 : 0) - (b.tone === 'danger' ? -1 : 0) || a.key.localeCompare(b.key))
}

/** Counts for the overview and the stats banner, from the same rows; a job that is "Off" is in none of them. */
export function scheduledJobCounts(views: ReadonlyArray<ScheduledJobView>) {
  return {
    total: views.filter((v) => v.word !== 'Off').length,
    ok: views.filter((v) => v.word === 'OK').length,
    failed: views.filter((v) => v.word === 'Needs you' && v.tone === 'danger').length,
    needsLook: views.filter((v) => v.word === 'Needs you' && v.tone === 'warn').length,
  }
}

type Db = {
  rpc: (fn: string) => PromiseLike<{ data: unknown; error: { message: string } | null }>
  from: (table: string) => { select: (cols: string) => PromiseLike<{ data: unknown; error: { message: string } | null }> }
}

/** Both reads; null when either is unreadable (the caller says "could not read", never "all OK"). */
export async function loadScheduledJobs(db: Db, now = new Date()): Promise<ScheduledJobView[] | null> {
  try {
    const [catalog, latest] = await Promise.all([
      db.rpc('mushi_scheduled_jobs'),
      db.from('cron_runs_latest').select('job_name, status, started_at, duration_ms, error_message'),
    ])
    if (catalog.error || latest.error) return null
    return scheduledJobViews((catalog.data ?? []) as CatalogJob[], (latest.data ?? []) as LatestRun[], now, MIGRATION_JOBS)
  } catch {
    return null
  }
}
