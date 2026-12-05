/**
 * FILE: scheduled-jobs.test.ts
 * PURPOSE: Health → Scheduled jobs lists EVERY job the migrations schedule, each with one
 *          status word (OK / Needs you / Running / Not checked), its last run and a reason
 *          (_shared/scheduled-jobs.ts). 2026-12-05: the page listed three hand-picked jobs
 *          and said "Jobs OK 3/3" while 79 ran, one reading "running" for four days.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  type CatalogJob,
  cronCadenceMinutes,
  jobKey,
  type LatestRun,
  scheduledJobCounts,
  scheduledJobViews,
} from '../../supabase/functions/_shared/scheduled-jobs.ts'

const MIGRATIONS = fileURLToPath(new URL('../../supabase/migrations', import.meta.url))

/**
 * The ACTIVE pg_cron catalog the migrations leave behind, replayed in file order:
 * cron.schedule('<name>', '<expr>', …) adds a job; cron.unschedule('<name>'),
 * `cron.unschedule(jobname|jobid) … where jobname = '<name>'` / `in (…)` and
 * `cron.alter_job(jobid, active := false) … where jobname = …` take it out
 * (`active := true` brings it back). A schedule with a computed name is skipped.
 */
function catalogFromMigrations(dir = MIGRATIONS): Map<string, string> {
  const all = new Map<string, string>()
  const off = new Set<string>()
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
  const names = (eq?: string, list?: string) => (eq ? [eq] : [...(list ?? '').matchAll(/'([^']+)'/g)].map((n) => n[1]))
  const event =
    /cron\.schedule\s*\(\s*(?:job_name\s*=>\s*)?'([^']+)'\s*,\s*(?:schedule\s*=>\s*)?'([^']+)'|cron\.unschedule\s*\(\s*'([^']+)'\s*\)|cron\.unschedule\s*\(\s*job(?:name|id)\s*\)[^;]*?\bjobname\s*(?:=\s*'([^']+)'|in\s*\(([^)]*)\))|cron\.alter_job\s*\(\s*jobid\s*,\s*active\s*:=\s*(true|false)\s*\)[^;]*?\bjobname\s*(?:=\s*'([^']+)'|in\s*\(([^)]*)\))/gis
  for (const f of files) {
    const sql = readFileSync(join(dir, f), 'utf8').replace(/--[^\n]*/g, '')
    for (const m of sql.matchAll(event)) {
      if (m[1]) {
        all.set(m[1], m[2])
        off.delete(m[1])
      } else if (m[3]) all.delete(m[3])
      else if (m[4] || m[5]) for (const n of names(m[4], m[5])) all.delete(n)
      else if (m[6]) for (const n of names(m[7], m[8])) (m[6].toLowerCase() === 'false' ? off.add(n) : off.delete(n))
    }
  }
  for (const n of off) all.delete(n)
  return all
}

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
  const catalog = catalogFromMigrations()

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
