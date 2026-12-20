/**
 * FILE: packages/server/src/__tests__/security-findings.test.ts
 * PURPOSE: Home's security line and the Bugs list it opens count the same rows (owner's review r5,
 *          2026-12-17). A hold alone is no security mark, and a written fix is not "being fixed".
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { parseFixStateFilter, parseRiskKindFilter, SECURITY_REPORT_SOURCES, securityFixStates, securityLine } from '../../supabase/functions/_shared/security-findings.ts'
import { isSecurityReason, SECURITY_REASON_WORDS } from '../../supabase/functions/_shared/security-words.ts'
import { SECURITY_REASON_WORDS as SCRIPT_WORDS } from '../../../../scripts/backfill-agent-report-provenance.mjs'

const P = '10000000-0000-4000-8000-000000000001'
const OTHER = '10000000-0000-4000-8000-000000000002'
let fake: ReturnType<typeof makeFakeDb>
let allowed = true

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => fake }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  jwtAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', 'u1')
    await next()
  },
}))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  parseUuidParam: (c: { req: { param: (k: string) => string } }) => ({ ok: true, value: c.req.param('id') }),
  userCanAccessProject: async () => ({ allowed }),
  dbError: (c: { json: (b: unknown, s: number) => Response }) => c.json({ ok: false }, 500),
  jsonError: (c: { json: (b: unknown, s: number) => Response }, code: string, message: string, status: number) => c.json({ ok: false, error: { code, message } }, status),
}))

const later = (reason: string, until = '2999-01-01') => ({ security_check: { later: { until, reason, at: null } } })
const report = (id: string, over: Record<string, unknown> = {}) => ({ id, project_id: P, lane: 'bug', status: 'classified', source: 'api', custom_metadata: { source: 'admin_file' }, ...over })
const attempt = (report_id: string, over: Record<string, unknown> = {}) => ({ report_id, status: 'completed', pr_state: 'open', merged_at: null, live_at: null, ...over })

const SEED = () => ({
  reports: [
    report('scan', { source: 'security_check', custom_metadata: null }),
    report('advisory', { source: 'security_advisory', status: 'triaged', custom_metadata: null }),
    report('held', { custom_metadata: { source: 'admin_file', ...later('Public repository: a security fix ships by hand.') } }),
    report('hold-over', { custom_metadata: { source: 'admin_file', ...later('Security: after the release.', '2020-01-01') } }),
    report('written', { source: 'security_check', status: 'fixing', custom_metadata: null }),
    report('draft', { source: 'security_check', status: 'fixing', custom_metadata: null }),
    report('running', { source: 'security_check', status: 'fixing', custom_metadata: null }),
    report('merged', { source: 'ai_scan', status: 'fixing', custom_metadata: null }),
    // Not counted: held for another reason, an ordinary bug, closed, a sample, a guess, another app.
    report('wrong-repo', { custom_metadata: { source: 'admin_file', ...later('Backend bug: fixes go to the frontend repo.') } }),
    report('plain'),
    report('closed', { source: 'security_check', status: 'fixed', custom_metadata: null }),
    report('sample', { source: 'security_check', custom_metadata: { source: 'mushi_sample' } }),
    report('guess', { source: 'security_check', lane: 'signal', custom_metadata: null }),
    report('elsewhere', { source: 'security_check', project_id: OTHER, custom_metadata: null }),
  ],
  fix_attempts: [attempt('written'), attempt('draft', { pr_state: 'draft' }), attempt('running', { status: 'running', pr_state: null }), attempt('merged', { pr_state: 'merged', merged_at: '2026-12-16T00:00:00Z' })],
})

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  const { registerSecurityLineRoute } = await import('../../supabase/functions/api/routes/security-line.ts')
  app = new Hono()
  registerSecurityLineRoute(app as never)
})
beforeEach(() => {
  allowed = true
  fake = makeFakeDb(SEED())
})
const get = () => app.request(`/v1/admin/projects/${P}/security-line`)

describe('GET /v1/admin/projects/:id/security-line', () => {
  it('counts the open security findings and what is being done, each one once', async () => {
    const body = (await (await get()).json()) as { data: Record<string, number> }
    expect(body.data).toEqual({ open: 8, reproduced: 0, verified: 0, suspected: 0, notRated: 8, held: 1, beingFixed: 1, fixWaiting: 2, waitingForRelease: 1, notStarted: 3, notStartedCritical: 0, notStartedHigh: 0, unsorted: null })
    const { held, beingFixed, fixWaiting, waitingForRelease, notStarted } = body.data as Record<string, number>
    expect(held! + beingFixed! + fixWaiting! + waitingForRelease! + notStarted!).toBe(body.data.open)
  })

  it('never carries a title or an id: the repository is public and a count is enough', async () => {
    expect(await (await get()).text()).not.toMatch(/scan|advisory|title|"id"/)
  })

  it('is an error, never a smaller number, when a read fails', async () => {
    for (const table of ['reports', 'fix_attempts']) {
      fake = makeFakeDb(SEED(), { failRead: (t) => (t === table ? 'boom' : null) })
      expect((await get()).status, table).toBe(500)
    }
  })

  it('answers 404 to someone who cannot open the app', async () => {
    allowed = false
    expect((await get()).status).toBe(404)
  })
})

describe('the rule', () => {
  it('a fix that is live no longer waits for a release', () => {
    const row = [{ id: 'a', status: 'classified', custom_metadata: null }]
    expect(securityLine(row, [attempt('a', { merged_at: 'x', live_at: 'y', pr_state: 'merged' })], new Date())).toMatchObject({ waitingForRelease: 0, notStarted: 1 })
  })

  it('names the not-started critical and high findings apart; a started or held one never counts there', () => {
    const rows = [
      { id: 'c', status: 'classified', custom_metadata: null, severity: 'critical' },
      { id: 'h1', status: 'classified', custom_metadata: null, severity: 'high' },
      { id: 'h2', status: 'classified', custom_metadata: null, severity: 'high' },
      { id: 'h-written', status: 'fixing', custom_metadata: null, severity: 'high' },
      { id: 'h-held', status: 'classified', custom_metadata: later('Security: ships by hand.'), severity: 'high' },
      { id: 'm', status: 'classified', custom_metadata: null, severity: 'medium' },
    ]
    const line = securityLine(rows, [attempt('h-written')], new Date())
    expect(line).toMatchObject({ notStarted: 4, notStartedCritical: 1, notStartedHigh: 2, fixWaiting: 1, held: 1 })
    expect(Object.fromEntries(securityFixStates(rows, [attempt('h-written')], new Date()))).toEqual({ c: 'not_started', h1: 'not_started', h2: 'not_started', 'h-written': 'fix_waiting', 'h-held': 'held', m: 'not_started' })
  })

  it('refuses an unknown fix_state instead of listing everything', () => {
    expect(parseFixStateFilter(undefined)).toEqual({ ok: true, state: null })
    expect(parseFixStateFilter('fix_waiting')).toEqual({ ok: true, state: 'fix_waiting' })
    expect(parseFixStateFilter('ready').ok).toBe(false)
  })

  it('splits by the stored evidence level; no level is not rated, never confirmed', () => {
    const rows = ['reproduced', 'verified', 'verified', 'suspected', null, 'made-up'].map((evidence_level, i) => ({ id: `r${i}`, status: 'classified', custom_metadata: null, evidence_level }))
    expect(securityLine(rows, [], new Date())).toMatchObject({ open: 6, reproduced: 1, verified: 2, suspected: 1, notRated: 2 })
  })

  it('a report marked as a security risk counts, whatever filed it', async () => {
    fake = makeFakeDb({ reports: [report('marked', { risk_kind: 'security', evidence_level: 'verified', custom_metadata: { source: 'admin_file' } })], fix_attempts: [] })
    expect(((await (await get()).json()) as { data: Record<string, number> }).data).toMatchObject({ open: 1, verified: 1, notRated: 0 })
  })

  it('a privacy problem is a security finding too, in English or Japanese', async () => {
    fake = makeFakeDb({
      reports: [
        report('privacy', { custom_metadata: { source: 'admin_file', ...later('Verified privacy problem (account switch).') } }),
        report('ja-security', { custom_metadata: { source: 'admin_file', ...later('セキュリティの修正は手で出す') } }),
        report('ja-privacy', { custom_metadata: { source: 'admin_file', ...later('プライバシー: 他人のデータが見える') } }),
        report('wrong-repo', { custom_metadata: { source: 'admin_file', ...later('Backend bug: fixes go to the frontend repo.') } }),
      ],
      fix_attempts: [],
    })
    expect(((await (await get()).json()) as { data: Record<string, number> }).data).toMatchObject({ open: 3, held: 3 })
    expect(isSecurityReason('PRIVACY: one user sees another')).toBe(true)
    expect(isSecurityReason('wrong repository')).toBe(false)
    expect(isSecurityReason(null)).toBe(false)
  })

  it('the relabelling script uses the same words', () => {
    expect(SCRIPT_WORDS).toEqual([...SECURITY_REASON_WORDS])
  })

  it('refuses an unknown risk_kind instead of listing everything', () => {
    expect(parseRiskKindFilter(undefined)).toEqual({ ok: true, security: false, dataLoss: false })
    expect(parseRiskKindFilter('security')).toEqual({ ok: true, security: true, dataLoss: false })
    expect(parseRiskKindFilter('data_loss')).toEqual({ ok: true, security: false, dataLoss: true })
    expect(parseRiskKindFilter('money').ok).toBe(false)
  })

  // autofix-brakes.ts leaves ai_scan out on purpose: its list is who skips the spending cap.
  it('knows every security source the fix gates name in their own copies', () => {
    const dir = join(__dirname, '../../supabase/functions/_shared')
    for (const f of ['ai-task-policy.ts', 'autofix-brakes.ts', 'report-risk.ts']) {
      const list = /const SECURITY_SOURCES: ReadonlySet<string> = new Set\(\[([^\]]*)\]\)/.exec(readFileSync(join(dir, f), 'utf8'))![1]!
      expect([...SECURITY_REPORT_SOURCES], f).toEqual(expect.arrayContaining([...list.matchAll(/'([^']+)'/g)].map((m) => m[1])))
    }
  })

  it('the Bugs list applies the same filter', () => {
    const list = readFileSync(join(__dirname, '../../supabase/functions/api/routes/reports.ts'), 'utf8')
    expect(list).toContain('if (riskKind.security) orGroups.push(SECURITY_FINDING_OR_FILTER)')
    expect(list).toContain("query.not('status', 'in', RESOLVED_STATUSES)")
  })
})

describe('audit filings nobody sorted yet', () => {
  it('one rule for the count and the list: an agent console filing, still the team\'s, with no risk kind', async () => {
    const { UNSORTED_FILING_FILTER, parseAuditFiledFilter } = await import('../../supabase/functions/_shared/security-findings')
    expect(UNSORTED_FILING_FILTER).toEqual({ eq: [['custom_metadata->>source', 'admin_file'], ['reporter_kind', 'operator']], isNull: ['risk_kind'] })
    // The count on Home and the list it links to apply the same list.
    const { readFileSync } = await import('node:fs')
    for (const file of ['api/routes/security-line.ts', 'api/routes/reports.ts']) {
      expect(readFileSync(new URL(`../../supabase/functions/${file}`, import.meta.url), 'utf8')).toContain('UNSORTED_FILING_FILTER.eq')
    }
    expect(parseAuditFiledFilter('unsorted')).toEqual({ ok: true, unsorted: true })
    const { unsortedFilers } = await import('../../supabase/functions/_shared/security-findings')
    const before = process.env.MUSHI_AGENT_USER_IDS
    process.env.MUSHI_AGENT_USER_IDS = ''
    expect(unsortedFilers()).toBeNull()
    process.env.MUSHI_AGENT_USER_IDS = '6c799457-32dc-4582-8a21-c877d252f1e6'
    expect(unsortedFilers()).toEqual(['6c799457-32dc-4582-8a21-c877d252f1e6'])
    process.env.MUSHI_AGENT_USER_IDS = before ?? ''
    expect(parseAuditFiledFilter(undefined)).toEqual({ ok: true, unsorted: false })
    expect(parseAuditFiledFilter('all').ok).toBe(false)
  })
})
