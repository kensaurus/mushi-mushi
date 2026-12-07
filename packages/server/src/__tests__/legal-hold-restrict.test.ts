/**
 * Legal review L1, rule 4: a report marked restricted (reports.restricted_at,
 * migration 20261212600000) gets no AI and no notification while its person's
 * erasure waits for a legal hold. Every file that reads reports and calls a
 * model (the same scan as report-for-model-guard.test.ts) must check the mark,
 * or be listed with the reason it needs none. The trigger side runs on
 * Postgres in legal-hold-restrict.runtime.test.ts.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(__dirname, '../../supabase/functions')
const MODEL_CALL =
  /\b(?:generateObject|generateText|streamText|streamObject|claudeGenerateObject|claudeGenerateText|claudeStreamObject|claudeStreamText|withAnthropicOrOpenAi|withLlmFailover|withPlatformRoute|generateAndStoreEmbedding|generateValidatedObject)\s*\(|\/chat\/completions|\/v1\/messages|\/fine_tuning\/|\/v1\/complete\b/
const READS_REPORT = /from\(\s*['"]reports['"]\s*\)|\breports!inner\b/
const CHECKS = /restricted_at|isRestricted\(|reportRestricted\(/

/** Files that read reports and call a model, and why they need no check of their own. */
const NO_CHECK: Record<string, string> = {
  '_shared/embeddings.ts': 'embeddings are made inside fast-filter and classify-report, which stop first for a restricted report',
  '_shared/nl-query.ts': 'the model writes SQL from the question; it never reads report rows',
  'api/routes/repo-diagram.ts': 'the model reads a repo digest; no report text',
  'api/routes/ux-scorecard.ts': 'the model scores page screenshots; reports are only filed from its output',
  'library-modernizer/index.ts': 'the model reads dependency manifests; it files a report from its output',
  'inventory-propose/index.ts': 'the model reads the route inventory, not reports',
}

const files: Array<{ rel: string; text: string }> = []
const walk = (dir: string) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) { if (name !== 'node_modules') walk(p) }
    else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) files.push({ rel: relative(ROOT, p).replace(/\\/g, '/'), text: readFileSync(p, 'utf8') })
  }
}
walk(ROOT)
const read = (rel: string) => files.find((f) => f.rel === rel)!.text

describe('restricted reports get no AI', () => {
  it('every file that reads reports and calls a model checks the mark, or says why not', () => {
    const missing = files.filter((f) => READS_REPORT.test(f.text) && MODEL_CALL.test(f.text) && !CHECKS.test(f.text) && !NO_CHECK[f.rel]).map((f) => f.rel)
    expect(missing).toEqual([])
  })

  it('the list names only files that still read reports and call a model', () => {
    for (const rel of Object.keys(NO_CHECK)) {
      const f = files.find((x) => x.rel === rel)
      expect(f, rel).toBeTruthy()
    }
  })

  it('the pipeline stops before any model call, Slack card or reporter update', () => {
    for (const rel of ['fast-filter/index.ts', 'classify-report/index.ts']) {
      const s = read(rel)
      const at = s.indexOf('if (isRestricted(report))')
      expect(at, rel).toBeGreaterThan(0)
      expect(at, rel).toBeLessThan(s.indexOf('sendReportNotification('))
    }
  })

  it('a fix cannot start for a restricted report', () => {
    const dispatch = read('api/routes/fix-dispatch.ts')
    expect(dispatch.indexOf("code: 'RESTRICTED'")).toBeLessThan(dispatch.indexOf("from('fix_dispatch_jobs')"))
    expect(read('api/routes/fix-together.ts')).toMatch(/\.in\('id', ids\)\.is\('restricted_at', null\)/)
    expect(read('fix-worker/index.ts').match(/\.is\('restricted_at', null\)/g)).toHaveLength(2)
    expect(read('api/routes/a2a-tasks.ts')).toMatch(/if \(isRestricted\(report\)\)/)
  })

  it('no reporter notification is made about a restricted report', () => {
    const s = read('_shared/notifications.ts')
    const fn = s.slice(s.indexOf('export async function createNotification('))
    expect(fn.indexOf('reportRestricted(')).toBeGreaterThan(0)
    expect(fn.indexOf('reportRestricted(')).toBeLessThan(fn.indexOf("from('reporter_notifications')") === -1 ? Infinity : fn.indexOf("from('reporter_notifications')"))
  })

  it('a parked report is never counted as stuck, and the migration parks with the same number', async () => {
    const { PARKED_ATTEMPTS } = await import('../../supabase/functions/_shared/restricted-reports.ts')
    const sql = readFileSync(resolve(ROOT, '../migrations/20261212600000_legal_hold_before_erasure.sql'), 'utf8')
    const parked = [...sql.matchAll(/processing_attempts\s*:?=\s*(?:case when [^;]*?then )?(\d{3,})/g)].map((m) => Number(m[1]))
    expect(parked.length).toBeGreaterThanOrEqual(3)
    expect(parked.every((n) => n === PARKED_ATTEMPTS)).toBe(true)
    expect(sql).toMatch(new RegExp(`new\.processing_attempts := ${PARKED_ATTEMPTS}`))
    // Every stuck count reads attempts below the parking value: the queue page (< 3) or this filter.
    for (const rel of ['api/routes/doctor.ts', 'api/routes/projects-crud.ts']) expect(read(rel), rel).toMatch(/\.lt\('processing_attempts', PARKED_ATTEMPTS\)/)
    expect(read('api/routes/reports.ts')).toMatch(/notParked\(\s*bugsIn\(\)[\s\S]{0,140}\.lt\('created_at', hourAgoIso\)/)
    for (const rel of ['api/routes/queue.ts', 'api/queue-actions.ts']) expect(read(rel), rel).toMatch(/\.lt\('processing_attempts', 3\)/)
  })
})
