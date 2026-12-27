/**
 * FILE: scheduled-jobs.test.ts
 * PURPOSE: Health → Scheduled jobs lists EVERY job the migrations schedule, each with one
 *          status word (OK / Needs you / Running / Not checked), its last run and a reason
 *          (_shared/scheduled-jobs.ts). 2026-12-05: the page listed three hand-picked jobs
 *          and said "Jobs OK 3/3" while 79 ran, one reading "running" for four days.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { jobsFromMigrations, render } from '../../../../scripts/gen-scheduled-jobs.mjs'
import { scheduledJobsCheck } from '../../supabase/functions/_shared/doctor-checks.ts'
import { MIGRATION_JOBS, PAUSED_BY_MIGRATION } from '../../supabase/functions/_shared/scheduled-jobs.generated.ts'
import {
  type CatalogJob,
  cronCadenceMinutes,
  jobKey,
  type LatestRun,
  loadScheduledJobs,
  OFF_ON_PURPOSE,
  OFF_UNTIL_DECIDED,
  scheduledJobCounts,
  scheduledJobViews,
} from '../../supabase/functions/_shared/scheduled-jobs.ts'

const NOW = new Date('2026-12-05T06:00:00Z')
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString()
const job = (jobname: string, schedule: string, extra: Partial<CatalogJob> = {}): CatalogJob => ({
  jobname,
  schedule,
  target: null,
  last_cron_at: null,
  last_cron_status: null,
  last_cron_message: null,
  ...extra,
})
const run = (job_name: string, status: string, min: number, extra: Partial<LatestRun> = {}): LatestRun => ({
  job_name,
  status,
  started_at: ago(min),
  ...extra,
})

describe('every scheduled job is listed', () => {
  const catalog = jobsFromMigrations() as Map<string, string>

  it('the migrations schedule the jobs Health must show', () => {
    // The live catalog held 79 on 2026-12-05; the replay is the repo's own view of it.
    expect(catalog.size).toBeGreaterThanOrEqual(60)
    for (const name of ['mushi-fix-verifier', 'mushi-merge-queue', 'mushi-judge-batch-nightly', 'mushi-edge-call-watchdog']) {
      expect(catalog.has(name), name).toBe(true)
    }
  })

  it('one row per catalog job, each with a status word, a unique name and a reason', () => {
    const rows = scheduledJobViews(
      [...catalog].map(([name, schedule]) => job(name, schedule, { last_cron_at: ago(1), last_cron_status: 'succeeded' })),
      [],
      NOW,
    )
    expect(rows.map((r) => r.jobname).sort()).toEqual([...catalog.keys()].sort())
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length)
    for (const r of rows) {
      expect(['OK', 'Needs you', 'Running', 'Not checked']).toContain(r.word)
      expect(r.reason.length, r.jobname).toBeGreaterThan(0)
    }
  })

  it('every catalog schedule has a readable cadence, so a late job is caught', () => {
    const unreadable = [...catalog].filter(([, expr]) => cronCadenceMinutes(expr) == null)
    expect(unreadable).toEqual([])
  })
})

describe('cronCadenceMinutes', () => {
  it('reads the shapes the catalog uses', () => {
    expect(cronCadenceMinutes('* * * * *')).toBe(1)
    expect(cronCadenceMinutes('*/5 * * * *')).toBe(5)
    expect(cronCadenceMinutes('4-54/10 * * * *')).toBe(10)
    expect(cronCadenceMinutes('17 * * * *')).toBe(60)
    expect(cronCadenceMinutes('37 */6 * * *')).toBe(360)
    expect(cronCadenceMinutes('14 3 * * *')).toBe(1440)
    expect(cronCadenceMinutes('0 6 * * 1')).toBe(10080)
    expect(cronCadenceMinutes('not a schedule')).toBeNull()
  })
})

describe('jobKey', () => {
  it('drops the prefix and the cadence suffix', () => {
    expect(jobKey('mushi-judge-batch-nightly')).toBe('judge-batch')
    expect(jobKey('mushi-ci-sync-10m')).toBe('ci-sync')
    expect(jobKey('qa-story-runner-tick')).toBe('qa-story-runner')
    expect(jobKey('cli-auth-expire')).toBe('cli-auth-expire')
  })
})

describe('one status per job', () => {
  const verifier = job('mushi-fix-verifier', '4-54/10 * * * *', { target: 'fix-verifier', last_cron_at: ago(6), last_cron_status: 'succeeded' })
  const view = (j: CatalogJob, rows: LatestRun[]) => scheduledJobViews([j], rows, NOW)[0]

  it('OK with how long the run took', () => {
    expect(view(verifier, [run('fix-verifier', 'success', 6, { duration_ms: 13_548 })])).toMatchObject({ word: 'OK', tone: 'ok', reason: 'Finished in 14 s' })
  })

  it('Running under 30 minutes, Needs you (stopped) after', () => {
    expect(view(verifier, [run('fix-verifier', 'running', 2)])).toMatchObject({ word: 'Running', reason: 'Started 2 min ago' })
    const stuck = job('mushi-fix-verifier', '4-54/10 * * * *', { target: 'fix-verifier', last_cron_at: ago(4 * 24 * 60), last_cron_status: 'succeeded' })
    expect(view(stuck, [run('fix-verifier', 'running', 4 * 24 * 60)])).toMatchObject({ word: 'Needs you', tone: 'danger', reason: 'Stopped without finishing', failed: true })
  })

  it('a failed call names its reason; a timed-out call whose own run succeeded is OK', () => {
    const ci = job('mushi-ci-sync-10m', '2-52/10 * * * *', { target: 'ci-sync', last_cron_at: ago(8), last_cron_status: 'succeeded' })
    expect(view(ci, [run('http:ci-sync', 'error', 8, { error_message: '1 of 1 calls returned non-2xx [504]' })])).toMatchObject({
      word: 'Needs you',
      tone: 'danger',
      reason: '1 of 1 calls returned non-2xx [504]',
    })
    expect(view(verifier, [run('http:fix-verifier', 'degraded', 6, { error_message: '1 of 2 calls timed out' }), run('fix-verifier', 'success', 6)]).word).toBe('OK')
    expect(view(verifier, [run('http:fix-verifier', 'degraded', 6, { error_message: '1 of 2 calls timed out' })])).toMatchObject({
      word: 'Needs you',
      tone: 'warn',
      reason: 'No answer within the time limit',
    })
  })

  it('an old failure that a newer settled tick replaced is history', () => {
    const daily = job('mushi-vuln-watch', '25 5 * * *', { target: 'vuln-watch', last_cron_at: ago(35), last_cron_status: 'succeeded' })
    expect(view(daily, [run('http:vuln-watch', 'degraded', 25 * 60)]).word).toBe('OK')
  })

  it('Needs you when the scheduler itself failed, or when the job is 3 intervals late', () => {
    const broken = job('cli-auth-expire', '*/5 * * * *', { last_cron_at: ago(2), last_cron_status: 'failed', last_cron_message: 'ERROR: relation "x" does not exist' })
    expect(view(broken, [])).toMatchObject({ word: 'Needs you', tone: 'danger', reason: 'The scheduler could not run it: relation "x" does not exist' })
    const late = job('mushi-judge-batch-nightly', '14 3 * * *', { target: 'judge-batch', last_cron_at: ago(4 * 24 * 60), last_cron_status: 'succeeded' })
    expect(view(late, [])).toMatchObject({ word: 'Needs you', tone: 'warn', late: true, reason: 'Last ran 4 days ago; it runs every 24 h' })
  })

  it('says how often a job runs and after how long it is late, and late starts there', () => {
    const hourly = (min: number) => view(job('mushi-ci-sync-hourly', '0 * * * *', { last_cron_at: ago(min), last_cron_status: 'succeeded' }), [])
    expect(hourly(180)).toMatchObject({ everyMin: 60, lateAfterMin: 180, late: false })
    expect(hourly(181)).toMatchObject({ everyMin: 60, lateAfterMin: 180, late: true })
    expect(view(job('mushi-tick', '* * * * *'), [])).toMatchObject({ everyMin: 1, lateAfterMin: 11 })
    expect(view(job('mushi-odd', '@reboot'), [])).toMatchObject({ everyMin: null, lateAfterMin: null })
  })

  it('a job that runs in some hours only is not late in its own pause, and late when it misses a night', () => {
    const night = (min: number, schedule = '41 19-22 * * *') => view(job('mushi-cron-history-prune', schedule, { last_cron_at: ago(min), last_cron_status: 'succeeded' }), [])
    expect(night(7 * 60 + 19)).toMatchObject({ word: 'OK', late: false, lateAfterMin: 22 * 60 })
    expect(night(21 * 60)).toMatchObject({ word: 'OK', late: false })
    expect(night(22 * 60 + 1)).toMatchObject({ word: 'Needs you', late: true })
    // Every 6 hours from 8 to 20: its last run is at 20:00, so the pause is 12 hours.
    expect(night(12 * 60, '0 8-23/6 * * *')).toMatchObject({ late: false })
  })

  it('Not checked when nothing ran yet', () => {
    expect(view(job('mushi-new-job', '0 * * * *'), [])).toMatchObject({ word: 'Not checked', reason: 'No run on record yet' })
  })

  it('a retired job (no longer in the catalog) never shows, however red its last row', () => {
    const rows = scheduledJobViews([verifier], [run('fix-verifier', 'success', 6), run('http:story-mapper', 'error', 60 * 24 * 40)], NOW)
    expect(rows.map((r) => r.key)).toEqual(['fix-verifier'])
  })

  it('counts come from the same rows: Needs you first, then the rest', () => {
    const rows = scheduledJobViews(
      [verifier, job('cli-auth-expire', '*/5 * * * *', { last_cron_at: ago(2), last_cron_status: 'failed' }), job('mushi-new-job', '0 * * * *')],
      [run('fix-verifier', 'success', 6)],
      NOW,
    )
    expect(rows.map((r) => r.word)).toEqual(['Needs you', 'Not checked', 'OK'])
    expect(scheduledJobCounts(rows)).toEqual({ total: 3, ok: 1, failed: 1, needsLook: 0 })
  })
})

describe('a job the migrations schedule and the scheduler does not have', () => {
  const ran = (name: string, schedule: string) => job(name, schedule, { last_cron_at: ago(1), last_cron_status: 'succeeded' })
  const db = (jobs: CatalogJob[]) => ({
    rpc: async () => ({ data: jobs, error: null }),
    from: () => ({ select: async () => ({ data: [], error: null }) }),
  })

  it('the generated list is what the migrations leave behind', () => {
    expect(readFileSync(new URL('../../supabase/functions/_shared/scheduled-jobs.generated.ts', import.meta.url), 'utf8'), 'run: pnpm gen:scheduled-jobs').toBe(render())
  })

  it('is "Needs you" on Health and in the doctor, and counts as one that needs a look', async () => {
    const [gone, ...there] = MIGRATION_JOBS
    const rows = (await loadScheduledJobs(db(there.map(([n, s]) => ran(n, s))), NOW))!
    expect(rows).toHaveLength(MIGRATION_JOBS.length)
    const needs = rows.filter((r) => r.word === 'Needs you')
    expect(needs.map((r) => r.jobname)).toEqual([gone![0]])
    expect(needs[0]).toMatchObject({ tone: 'warn', late: true, failed: false, lastRunAt: null, notScheduled: true })
    expect(needs[0]!.reason).toMatch(/^Not in the scheduler/)
    expect(scheduledJobCounts(rows)).toMatchObject({ total: MIGRATION_JOBS.length, failed: 0, needsLook: 1 })
    const check = scheduledJobsCheck(rows)
    expect(check.status).toBe('warn')
    expect(check.summary).toContain('Not in the scheduler')
    expect(check.hint).toContain('does not come back by itself')
  })

  it('three that delete data are "Off" until the owner decides: listed, and nobody is asked to act', async () => {
    const off = Object.keys(OFF_UNTIL_DECIDED)
    expect(off).toHaveLength(3)
    const without = (gone: string[]) => MIGRATION_JOBS.filter(([n]) => !gone.includes(n)).map(([n, s]) => ran(n, s))
    const rows = (await loadScheduledJobs(db(without(off)), NOW))!
    expect(rows.slice(-3).map((r) => [r.word, r.tone, r.jobname]).sort()).toEqual(off.map((n) => ['Off', 'off', n]).sort())
    for (const r of rows.slice(-3)) expect(r.reason).toMatch(/^Off until the owner decides: it deletes old /)
    expect(scheduledJobCounts(rows)).toEqual({ total: MIGRATION_JOBS.length - 3, ok: MIGRATION_JOBS.length - 3, failed: 0, needsLook: 0 })
    const quiet = scheduledJobsCheck(rows)
    expect(quiet).toMatchObject({ status: 'pass', summary: `${MIGRATION_JOBS.length - 3} of ${MIGRATION_JOBS.length - 3} scheduled jobs OK; none needs you.` })
    expect(quiet.hint).toBeUndefined()

    const fourth = MIGRATION_JOBS.find(([n]) => !off.includes(n))![0]
    const more = (await loadScheduledJobs(db(without([...off, fourth])), NOW))!
    expect(scheduledJobCounts(more).needsLook).toBe(1)
    const check = scheduledJobsCheck(more)
    expect(check.summary).toMatch(/^1 scheduled job needs you: /)
    for (const name of off) expect(JSON.stringify(check)).not.toContain(jobKey(name))
  })

  it('one of those three has a normal row while it runs', async () => {
    const rows = (await loadScheduledJobs(db(MIGRATION_JOBS.map(([n, s]) => ran(n, s))), NOW))!
    expect(rows.filter((r) => r.word === 'Off')).toEqual([])
  })

  it('says nothing when every job is there, whatever else the scheduler runs', async () => {
    const rows = (await loadScheduledJobs(db([...MIGRATION_JOBS.map(([n, s]) => ran(n, s)), ran('an-extra-job', '0 1 * * *')]), NOW))!
    expect(rows.filter((r) => r.notScheduled)).toEqual([])
    expect(scheduledJobsCheck(rows).status).toBe('pass')
  })

  it('is no problem while it is off on purpose, and has a normal row once it runs', () => {
    const expected = [['mushi-example-daily', '0 1 * * *']] as const
    const off = { 'mushi-example-daily': 'replaced by a webhook' }
    expect(scheduledJobViews([], [], NOW, expected, off)).toEqual([])
    expect(scheduledJobViews([ran(...expected[0])], [], NOW, expected, off)).toEqual([expect.objectContaining({ key: 'example', word: 'OK' })])
  })

  it('a job a migration pauses has a recorded reason, and every reason names a real job', () => {
    expect(PAUSED_BY_MIGRATION.length).toBeGreaterThan(0)
    for (const name of PAUSED_BY_MIGRATION) expect(OFF_ON_PURPOSE, name).toHaveProperty([name])
    const names = new Set([...MIGRATION_JOBS.map(([n]) => n), ...PAUSED_BY_MIGRATION])
    for (const [name, reason] of Object.entries(OFF_ON_PURPOSE)) {
      expect(names.has(name), name).toBe(true)
      expect(reason.length, name).toBeGreaterThan(20)
    }
  })

  it('keeps its full name when a running job has the same short one', () => {
    const rows = scheduledJobViews([ran('mushi-example-hourly', '5 * * * *')], [], NOW, [['mushi-example-daily', '0 1 * * *']])
    expect(new Set(rows.map((r) => r.key))).toEqual(new Set(['example', 'mushi-example-daily']))
  })
})
