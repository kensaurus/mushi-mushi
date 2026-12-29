/**
 * FILE: apps/admin/src/components/health/healthProblems.ts
 * PURPOSE: What is wrong with Mushi Mushi itself, worst first, each with its one way on: the rows of
 *          Health → Overview, the word in the tab's title and the number on Scheduled jobs all read this list.
 */

import type { HealthStats, HealthTabId } from './HealthStatsTypes'
import type { RunnableJob } from './scheduledJobs'
import { stuckSummary, type QueueStats } from './stuckReports'

/** Scheduled jobs by what they do, not their function name. */
const JOB_LABEL: Record<string, string> = {
  'judge-batch': 'Triage grading',
  'intelligence-report': 'Weekly summary',
  'data-retention': 'Data clean-up',
}

export const jobName = (job: string) => JOB_LABEL[job] ?? job
const names = (jobs: readonly string[]) => jobs.map(jobName).join(', ')
export const isRunnable = (job: string): job is RunnableJob => job === 'judge-batch' || job === 'intelligence-report'

/** More failed AI calls than this, in percent, is an outage and not noise. */
export const ERROR_LIMIT_PCT = 5
/** And more answered by the backup model than this: the first model has a problem. */
export const BACKUP_LIMIT_PCT = 10
/** Under this many calls one job moves the share past the limit: shown, not judged (server: llm-window-stats.ts). */
const BACKUP_MIN_CALLS = 100
export const backupModelOverLimit = (s: Pick<HealthStats, 'fallbackRatePct' | 'totalCalls'>) => s.totalCalls >= BACKUP_MIN_CALLS && s.fallbackRatePct > BACKUP_LIMIT_PCT

type HealthAction =
  | { kind: 'run'; job: RunnableJob; label: string }
  | { kind: 'tab'; tab: HealthTabId; label: string }
  | { kind: 'recover'; label: string }
  | { kind: 'reload'; label: string }
  | { kind: 'setup'; label: string }

export interface HealthProblem {
  id: 'stuck' | 'jobs' | 'jobs-unread' | 'calls' | 'never-run' | 'backup' | 'idle' | `calls-${string}`
  /** `info`: nothing is broken, there is just nothing to judge. */
  tone: 'danger' | 'warn' | 'info'
  title: string
  detail: string
  action: HealthAction
  /** Under its limit, or nothing to judge: worth reading, but nobody has to act. */
  noAct?: true
}

export interface HealthInput {
  stats: Pick<HealthStats, 'errorRatePct' | 'fallbackRatePct' | 'totalCalls'>
  /** Reports waiting before triage; null while not read. */
  stuck?: QueueStats | null
  failing: readonly string[]
  overdue: readonly string[]
  /** Jobs with no run on record. Outside review §4.11: "All systems nominal" sat above three jobs that never ran. */
  neverRun?: readonly string[]
  /** How many scheduled jobs there are, to say "none has run yet". */
  jobCount?: number
  /** The answer about the jobs never came: nothing is said about them, so that is said. */
  jobsUnread?: boolean
  window: string
}

const count = (n: number) => (n === 1 ? '1 scheduled job' : `${n} scheduled jobs`)

export function healthProblems({ stats, stuck, failing, overdue, neverRun = [], jobCount, jobsUnread = false, window }: HealthInput): HealthProblem[] {
  const out: HealthProblem[] = []
  const jobAction = (jobs: readonly string[]): HealthAction => {
    const runnable = jobs.find(isRunnable)
    return jobs.length === 1 && runnable ? { kind: 'run', job: runnable, label: 'Run now' } : { kind: 'tab', tab: 'cron', label: 'Open jobs' }
  }
  // A person's report that nobody will see comes before Mushi Mushi's own upkeep.
  if (stuck && stuck.recoverable > 0) {
    out.push({ id: 'stuck', tone: stuck.strandedReports > 0 || stuck.retryableFailed > 0 ? 'danger' : 'warn', title: stuckSummary(stuck), detail: 'Recovery sends them to triage again.', action: { kind: 'recover', label: 'Run recovery now' } })
  }
  // One row for all of them, and its number is every job that is not OK: "2 need you" stood over three names,
  // beside "76 of 79 OK" (2026-12-25).
  const parts = [
    failing.length > 0 ? `${failing.length} failed on ${failing.length === 1 ? 'its' : 'their'} last run: ${names(failing)}.` : '',
    overdue.length > 0 ? `${overdue.length} ${overdue.length === 1 ? 'is' : 'are'} overdue: ${names(overdue)}.` : '',
    neverRun.length > 0 ? `${neverRun.length} ${neverRun.length === 1 ? 'has' : 'have'} never run: ${names(neverRun)}.` : '',
  ].filter(Boolean)
  const jobs = [...failing, ...overdue, ...neverRun]
  const jobsRow = (tone: 'danger' | 'warn', title: string): HealthProblem =>
    parts.length > 1
      ? { id: 'jobs', tone, title: `${count(jobs.length)} are not OK`, detail: parts.join(' '), action: jobAction(jobs) }
      : { id: 'jobs', tone, title, detail: names(jobs), action: jobAction(jobs) }
  if (failing.length > 0) out.push(jobsRow('danger', `${count(failing.length)} failed on ${failing.length === 1 ? 'its' : 'their'} last run`))
  if (jobsUnread) out.push({ id: 'jobs-unread', tone: 'warn', title: 'The scheduled jobs could not be read', detail: 'Whether they ran is not known.', action: { kind: 'reload', label: 'Try again' } })
  const failed = `${stats.errorRatePct}% of AI calls failed in the last ${window}`
  const seeFailed: HealthAction = { kind: 'tab', tab: 'llm', label: 'See failed calls' }
  if (stats.errorRatePct > ERROR_LIMIT_PCT) out.push({ id: 'calls', tone: 'danger', title: failed, detail: 'Usually a provider outage or an expired key.', action: seeFailed })
  if (overdue.length > 0 && failing.length === 0) out.push(jobsRow('warn', `${count(overdue.length)} ${overdue.length === 1 ? 'is' : 'are'} overdue`))
  // Beside a failed or late job the ones that never ran are counted and named in its row.
  if (neverRun.length > 0 && failing.length + overdue.length === 0) {
    const none = jobCount != null && neverRun.length >= jobCount
    out.push({
      id: 'never-run',
      tone: 'warn',
      title: none ? 'No scheduled job has run yet' : `${count(neverRun.length)} ${neverRun.length === 1 ? 'has' : 'have'} never run`,
      detail: names(neverRun),
      action: jobAction(neverRun),
    })
  }
  // Under its limit a share needs nobody: it stands beside the calls, and is a row only when there is no other,
  // so the page never says that all is well over it. It is information, never a warning.
  if (out.length === 0 && stats.errorRatePct > 0) out.push({ id: 'calls', tone: 'info', title: failed, detail: `Under the limit of ${ERROR_LIMIT_PCT}%.`, action: seeFailed, noAct: true })
  const over = backupModelOverLimit(stats)
  if (over || (out.length === 0 && stats.fallbackRatePct > 0)) {
    const few = stats.fallbackRatePct > BACKUP_LIMIT_PCT ? `Only ${stats.totalCalls} ${stats.totalCalls === 1 ? 'call' : 'calls'} in the last ${window}: too few to judge.` : `In the last ${window}, under the limit of ${BACKUP_LIMIT_PCT}%.`
    out.push({ id: 'backup', tone: over ? 'warn' : 'info', title: `The backup model answered ${stats.fallbackRatePct}% of AI calls`, detail: over ? `In the last ${window}.` : few, action: { kind: 'tab', tab: 'llm', label: 'See AI calls' }, ...(over ? {} : { noAct: true as const }) })
  }
  if (stats.totalCalls === 0) {
    out.push({ id: 'idle', tone: 'info', title: `No AI calls in the last ${window}`, detail: 'There is nothing to judge yet. A test report shows the whole way, from a report to its diagnosis.', action: { kind: 'setup', label: 'Open setup wizard' }, noAct: true })
  }
  return out
}

/** "Needs you" stood over a share that its own row called under the limit (walk of 2026-12-27). */
export function healthHeading(problems: readonly Pick<HealthProblem, 'noAct'>[]): string {
  if (problems.length === 0) return 'All clear'
  return problems.every((p) => p.noAct) ? 'Nothing needs you now' : 'Needs you'
}

/** The page in a word (the tab's title): never "All systems nominal" while a row names a problem (review §4.11). */
export function healthVerdict(stats: Pick<HealthStats, 'redCount' | 'amberCount'>, problems: readonly Pick<HealthProblem, 'tone'>[]): string {
  if (stats.redCount > 0) return 'Critical probes failing'
  if (problems.some((p) => p.tone === 'danger')) return 'Something is failing'
  if (stats.amberCount > 0) return 'Degraded probes'
  if (problems.some((p) => p.tone === 'warn')) return 'Needs a look'
  return 'All systems nominal'
}
