/**
 * FILE: apps/admin/src/components/health/scheduledJobs.ts
 * PURPOSE: Health → Scheduled jobs from the server's per-job rows (GET /v1/admin/health/cron
 *          `jobs`, built by _shared/scheduled-jobs.ts from the pg_cron catalog): every job,
 *          one status word, its last run and the reason. The tab's list, the overview's
 *          "N/M" and the status line all read this one summary, so they never disagree
 *          (2026-12-05: the page listed three jobs and said "Jobs OK 3/3" while 79 ran).
 *
 *          Words: OK / Needs you / Running / Not checked / Off, the console's shared status
 *          vocabulary (docs/DESIGN-SYSTEM.md "One status language").
 */

import type { SignalTone } from '../signal/StatusGlyph'

/** One row of `jobs` from GET /v1/admin/health/cron. */
export interface ScheduledJobRow {
  key: string
  jobname: string
  schedule: string
  /** Off: it deletes data and waits for the owner's decision. Listed, never counted. */
  word: 'OK' | 'Needs you' | 'Running' | 'Not checked' | 'Off'
  tone: 'ok' | 'warn' | 'danger' | 'info' | 'off'
  reason: string
  lastRunAt: string | null
  failed: boolean
  late: boolean
}

export interface ScheduledJobsSummary {
  ok: number
  total: number
  failed: number
  /** Keys, for the status line (healthLead). */
  failing: string[]
  overdue: string[]
  neverRun: string[]
  /** One mark per job that is not OK, at most `MAX_MARKS`: 79 marks in a stat read as noise. */
  marks: Array<{ job: string; tone: SignalTone; label: string }>
}

const MAX_MARKS = 8

export function summarizeScheduledJobs(rows: ReadonlyArray<ScheduledJobRow>): ScheduledJobsSummary {
  const counted = rows.filter((r) => r.word !== 'Off')
  const notOk = counted.filter((r) => r.word !== 'OK')
  return {
    ok: counted.length - notOk.length,
    total: counted.length,
    failed: rows.filter((r) => r.word === 'Needs you' && r.tone === 'danger').length,
    // R6-CRON (2026-12-06): a run that got no answer failed its last run; only a job that has not
    // run for longer than its schedule allows (late) is overdue. Health said "3 scheduled jobs are
    // overdue" for three that had each run on time and got no answer.
    failing: rows.filter((r) => r.word === 'Needs you' && !r.late).map((r) => r.key),
    overdue: rows.filter((r) => r.word === 'Needs you' && r.late).map((r) => r.key),
    neverRun: rows.filter((r) => r.word === 'Not checked').map((r) => r.key),
    marks: notOk.slice(0, MAX_MARKS).map((r) => ({ job: r.key, tone: r.tone, label: `${r.word}: ${r.reason}` })),
  }
}
