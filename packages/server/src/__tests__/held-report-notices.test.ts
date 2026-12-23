/**
 * A report on hold (a security finding put off until its fix ships) is told to
 * nobody outside the console: no channel card, no webhook, no issue tracker.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sendWeeklyFindings } from '../../supabase/functions/api/routes/ops-sweep.ts'
import { reportHeld } from '../../supabase/functions/_shared/team-card-gate.ts'
import { filedReportRow, parseFileReportBody } from '../../supabase/functions/_shared/report-file.ts'
import { putOffUntil } from '../../supabase/functions/_shared/security-check/later.ts'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const NOW = new Date('2026-12-17T00:00:00Z')
const HOLD = { security_check: { later: { until: '2027-01-15', reason: 'r', at: 'x' } } }
const db = (answer: { data: unknown; error: unknown }) => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => answer }) }) }) })

describe('reportHeld', () => {
  it('sees a hold set after triage loaded the report', async () => {
    expect(await reportHeld(db({ data: { custom_metadata: HOLD }, error: null }), 'r', {}, NOW)).toBe(true)
  })

  it('a lifted, past or missing hold does not count', async () => {
    expect(await reportHeld(db({ data: { custom_metadata: {} }, error: null }), 'r', HOLD, NOW)).toBe(false)
    expect(await reportHeld(db({ data: { custom_metadata: HOLD }, error: null }), 'r', {}, new Date('2027-01-15T00:00:00Z'))).toBe(false)
    expect(await reportHeld(db({ data: { custom_metadata: null }, error: null }), 'r', null, NOW)).toBe(false)
  })

  it('falls back to the loaded row when the read fails', async () => {
    expect(await reportHeld(db({ data: null, error: { message: 'down' } }), 'r', HOLD, NOW)).toBe(true)
  })
})

describe('triage asks before it tells anyone', () => {
  const read = (rel: string) => readFileSync(resolve(__dirname, '../../supabase/functions', rel), 'utf8')

  it.each(['classify-report/index.ts', 'fast-filter/index.ts'])('%s: every team card, webhook and triage post is behind it', (rel) => {
    const src = read(rel)
    expect(src).toMatch(/const notifyClassified =\s*!held &&/)
    for (const call of src.matchAll(/if \(([^\n]*isTriageConfigured\(\)[^\n]*)\) \{/g)) expect(call[1]).toMatch(/!held|reportHeld\(/)
    for (const m of src.matchAll(/if \((.*(?:discord_webhook_url|teams_webhook_url|slack_webhook_url).*)\) \{/g)) expect(m[1]).toContain('notifyClassified')
  })

  it('classify-report: plugins and issue trackers too', () => {
    const src = read('classify-report/index.ts')
    expect(src).toMatch(/if \(!held\) try \{\s*dispatchPluginEventDetached\(/)
    const at = src.indexOf('void keepAlive(openIssuesForNewReport(')
    expect(at, 'the call that files the issue').toBeGreaterThan(0)
    expect(src.slice(src.lastIndexOf('// Fan-out to external issue trackers', at), at)).toMatch(/if \(\s*!held &&/)
  })
})

describe('the weekly findings message', () => {
  it('leaves a finding on hold out of the count and the titles', async () => {
    const row = (id: string, custom_metadata: unknown) => ({ id, project_id: 'p', title: `Finding ${id}`, summary: null, severity: 'low', source: 'code_audit', status: 'new', created_at: NOW.toISOString(), custom_metadata })
    const db = makeFakeDb({ projects: [{ id: 'p', name: 'App', organization_id: 'o' }], reports: [row('open', {}), row('held', HOLD)] })
    const sent: string[] = []
    const fetchImpl = async (_url: unknown, init?: RequestInit) => (sent.push(String(init?.body)), new Response(JSON.stringify({ ok: true })))
    const n = await sendWeeklyFindings(db as never, { organization_id: 'o', channel_alerts: 'C1' } as never, 't', { fetchImpl, adminBaseUrl: null } as never, NOW)
    expect(n).toBe(1)
    expect(sent.join()).toContain('Finding open')
    expect(sent.join()).not.toContain('Finding held')
  })
})

describe('filing a report on hold', () => {
  const body = { title: 'A finding', description: 'What it is' }
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)

  it('the hold is in the row that is inserted, so triage never sees it without one', () => {
    const parsed = parseFileReportBody({ ...body, hold: { until: day(30), reason: 'ships first' } })
    if (!parsed.ok) throw new Error(parsed.error.message)
    const row = filedReportRow(parsed.value, { reportId: 'r', projectId: 'p', actorId: 'u', via: 'console', now: new Date() })
    expect(putOffUntil(row.custom_metadata as Record<string, unknown>, new Date())).toBe(day(30))
  })

  it('refuses a past day, a missing reason, and a hold together with a lane', () => {
    for (const bad of [{ hold: { until: day(-1), reason: 'x' } }, { hold: { until: day(3) } }, { hold: { until: 'soon', reason: 'x' } }, { hold: { until: day(3), reason: 'x' }, queue: { laneId: '11111111-1111-4111-8111-111111111111' } }]) {
      expect(parseFileReportBody({ ...body, ...bad }).ok).toBe(false)
    }
    expect(parseFileReportBody(body).ok).toBe(true)
  })
})
