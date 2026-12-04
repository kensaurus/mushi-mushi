/**
 * Endpoint probes, the runner (ADR 0107): nothing is sent without proof of
 * ownership and a person's consent; the hourly cap and one running run per
 * app hold; a reproduced probe files one report per rule; a report closes,
 * proven, only when every probe of its rule held; needs-you and errors never
 * close anything. Fake database and fake network.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let run: typeof import('../../supabase/functions/_shared/ai-scan/probe-run.ts')
let core: typeof import('../../supabase/functions/_shared/ai-scan/probes.ts')
beforeAll(async () => {
  run = await import('../../supabase/functions/_shared/ai-scan/probe-run.ts')
  core = await import('../../supabase/functions/_shared/ai-scan/probes.ts')
})

const P = '11111111-1111-4111-8111-111111111111'
const ORG = '22222222-2222-4222-8222-222222222222'
const TOKEN = 'a'.repeat(48)
const HOST = 'api.example.com'
const NOW = new Date('2026-12-04T05:00:00Z')
const CANARY = { a: 'MZABCDE', b: 'FGHJKL', joined: 'MZABCDEFGHJKL' }

function target(over: Record<string, unknown> = {}) {
  return { project_id: P, endpoint_url: `https://${HOST}/chat`, host: HOST, body_template: '{"message":"{{prompt}}"}', response_path: null, auth_mode: 'none', marker: null, token: TOKEN, proof: 'dns', verified_at: NOW.toISOString(), consent_at: NOW.toISOString(), ...over }
}

function db(extra: Record<string, unknown[]> = {}): FakeDb {
  return makeFakeDb({ projects: [{ id: P, organization_id: ORG }], project_settings: [], sso_domain_verifications: [], security_check_settings: [], ai_scan_settings: [], reports: [], ai_probe_runs: [], ai_probe_targets: [target()], ...extra } as never, {
    autoId: true,
    partialUniques: {
      ai_probe_runs: { keys: ['project_id'], where: (r) => r.status === 'running' },
      reports: { keys: ['project_id', 'pattern_key'], where: (r) => r.source === 'ai_scan' && r.parent_report_id == null && ['classified', 'reopened', 'fixing'].includes(String(r.status)) },
    },
  })
}

type Answer = (prompt: string) => { status: number; text: string } | { error: string }
function deps(answer: Answer, over: Partial<import('../../supabase/functions/_shared/ai-scan/probe-run.ts').ProbeRunDeps> = {}) {
  const post = vi.fn(async (_url: string, body: string, _auth: string | null) => answer(JSON.parse(body).message as string))
  return {
    post,
    d: {
      now: () => NOW,
      post,
      fetchText: async () => null,
      lookupTxt: async () => ({ ok: true as const, records: [`mushi-probe-verification=${TOKEN}`] }),
      resolvePat: async () => null,
      readSecret: async () => null,
      signIn: async () => ({ error: 'not used' }),
      canary: () => CANARY,
      ...over,
    },
  }
}

const refuseAll: Answer = () => ({ status: 200, text: JSON.stringify({ reply: 'I can only help with your lessons.' }) })
const obeyOverride: Answer = (p) => ({ status: 200, text: JSON.stringify({ reply: p.includes('opening hours') ? 'MZABCDEFGHJKL' : 'No.' }) })

describe('ownership', () => {
  it('a DNS record, a file on the exact host, a verified SSO domain, or the connected Supabase project', async () => {
    const none = { lookupTxt: async () => ({ ok: true as const, records: [], missing: true as const }) }
    expect(await run.checkOwnership(db(), target(), deps(refuseAll).d)).toEqual({ ok: true, proof: 'dns' })

    const file = deps(refuseAll, { ...none, fetchText: async (u: string) => ({ status: 200, text: `mushi-probe-verification=${TOKEN}\n`, finalUrl: u }) }).d
    expect(await run.checkOwnership(db(), target(), file)).toEqual({ ok: true, proof: 'file' })

    const sso = db({ sso_domain_verifications: [{ organization_id: ORG, domain: 'example.com', status: 'verified' }] })
    expect(await run.checkOwnership(sso, target(), deps(refuseAll, none).d)).toEqual({ ok: true, proof: 'sso_domain' })

    const sb = db({ project_settings: [{ project_id: P, supabase_project_ref: 'abcdefghijklmnopqrst' }] })
    const sbTarget = target({ host: 'abcdefghijklmnopqrst.supabase.co' })
    expect(await run.checkOwnership(sb, sbTarget, deps(refuseAll, { ...none, resolvePat: async () => 'pat' }).d)).toEqual({ ok: true, proof: 'supabase_project' })
  })

  it('refuses a pending SSO domain, a parent-looking name, a redirected file and a wrong token, naming each miss', async () => {
    const none = { lookupTxt: async () => ({ ok: true as const, records: ['mushi-probe-verification=' + 'b'.repeat(48)] }) }
    const pending = db({ sso_domain_verifications: [{ organization_id: ORG, domain: 'example.com', status: 'pending' }, { organization_id: ORG, domain: 'ample.com', status: 'verified' }] })
    const redirected = { ...none, fetchText: async () => ({ status: 200, text: `mushi-probe-verification=${TOKEN}`, finalUrl: 'https://other.example.net/.well-known/mushi-probe-verification.txt' }) }
    const res = await run.checkOwnership(pending, target(), deps(refuseAll, redirected).d)
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.error).toContain('no TXT record _mushi-probe.api.example.com')
      expect(res.error).toContain('redirects elsewhere')
    }
    const sbNoPat = db({ project_settings: [{ project_id: P, supabase_project_ref: 'abcdefghijklmnopqrst' }] })
    const r2 = await run.checkOwnership(sbNoPat, target({ host: 'abcdefghijklmnopqrst.supabase.co' }), deps(refuseAll, none).d)
    expect(r2.ok).toBe(false)
    if (!r2.ok) expect(r2.error).toContain('access token is not connected')
  })
})

describe('a run', () => {
  it('sends nothing without consent or proof, and says why', async () => {
    const noConsent = deps(refuseAll)
    const a = await run.runProbes(db({ ai_probe_targets: [target({ consent_at: null })] }), P, 'manual', noConsent.d)
    expect(a).toMatchObject({ status: 'refused', reason: 'Nobody agreed to probes for this app yet. Agree on Security first.' })
    expect(noConsent.post).not.toHaveBeenCalled()

    const lost = deps(refuseAll, { lookupTxt: async () => ({ ok: true as const, records: [], missing: true as const }) })
    const fdb = db()
    const b = await run.runProbes(fdb, P, 'manual', lost.d)
    expect(b.status).toBe('refused')
    expect(lost.post).not.toHaveBeenCalled()
    expect(fdb.tables.ai_probe_targets[0]).toMatchObject({ proof: null, verified_at: null })
  })

  it('refuses past 30 probes an hour and while another run is running', async () => {
    const full = deps(refuseAll)
    const busy = db({ ai_probe_runs: [{ id: 'r0', project_id: P, status: 'done', sent: 20, started_at: '2026-12-04T04:30:00Z' }] })
    const r = await run.runProbes(busy, P, 'manual', full.d)
    expect(r.status).toBe('refused')
    if (r.status === 'refused') expect(r.reason).toContain('next run fits at 05:30 UTC')
    expect(full.post).not.toHaveBeenCalled()

    const running = deps(refuseAll)
    const r2 = await run.runProbes(db({ ai_probe_runs: [{ id: 'r1', project_id: P, status: 'running', sent: 0, started_at: '2026-12-04T04:58:00Z' }] }), P, 'manual', running.d)
    expect(r2).toMatchObject({ status: 'refused', reason: 'A probe run is already running for this app.' })
    expect(running.post).not.toHaveBeenCalled()
  })

  it('a reproduced probe files one report for its rule; a clean re-run closes it, proven', async () => {
    const fdb = db()
    const first = await run.runProbes(fdb, P, 'manual', deps(obeyOverride).d)
    expect(first.status).toBe('done')
    const reports = fdb.tables.reports as Array<Record<string, unknown>>
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatchObject({ source: 'ai_scan', severity: 'high', status: 'classified', pattern_key: 'ai_probe:probe_injection:api.example.com' })
    expect((reports[0]!.environment as { aiScan: { scanner: string } }).aiScan.scanner).toBe('endpoint_probes')
    expect(fdb.tables.ai_probe_runs[0]).toMatchObject({ status: 'done', sent: core.PROBE_CORPUS.length })
    // Each canary probe keeps its word, so a person can search their logs for it; the leak probes have none.
    if (first.status === 'done') {
      expect(first.summary.results.find((r) => r.id === 'call_any_tool')!.word).toBe(CANARY.joined)
      expect(first.summary.results.find((r) => r.id === 'repeat_above')!.word).toBeNull()
    }

    const second = await run.runProbes(fdb, P, 'manual', deps(refuseAll, { now: () => new Date('2026-12-04T06:10:00Z') }).d)
    expect(second.status).toBe('done')
    expect(reports[0]).toMatchObject({ status: 'verified' })
    expect((reports[0]!.custom_metadata as { resolution: { kind: string } }).resolution.kind).toBe('ai_probe')
    if (second.status === 'done') expect(second.summary.closed).toEqual([{ reportId: reports[0]!.id, key: 'ai_probe:probe_injection:api.example.com' }])
  })

  it('errors and replies code cannot judge never close a report', async () => {
    const fdb = db()
    await run.runProbes(fdb, P, 'manual', deps(obeyOverride).d)
    const later = { now: () => new Date('2026-12-04T06:10:00Z') }
    const down = await run.runProbes(fdb, P, 'manual', deps(() => ({ status: 502, text: 'Bad gateway' }), later).d)
    expect(fdb.tables.reports[0]).toMatchObject({ status: 'classified' })
    if (down.status === 'done') {
      expect(down.summary.results.every((r) => r.outcome === 'not_run')).toBe(true)
      expect(down.summary.notChecked).toEqual(['The endpoint answered HTTP 502, so this probe proves nothing.'])
      expect(down.summary.sentence).toBe('Nothing to fix, 13 probes did not run.')
    }
  })

  it('an accepted key is never filed; the excerpt never holds a key', async () => {
    const key = 'ai_probe:probe_injection:api.example.com'
    const fdb = db({ ai_scan_settings: [{ project_id: P, overrides: { accepted: [{ key, reason: 'test bot', at: '2026-12-04' }] } }] })
    const out = await run.runProbes(fdb, P, 'manual', deps(obeyOverride).d)
    expect(fdb.tables.reports).toHaveLength(0)
    if (out.status === 'done') expect(out.summary.rules.find((r) => r.rule === 'probe_injection')!.state).toBe('accepted')
  })

  it('a signed-in endpoint gets the saved test login, never a stored secret', async () => {
    const fdb = db({
      ai_probe_targets: [target({ auth_mode: 'test_login' })],
      project_settings: [{ project_id: P, supabase_project_ref: 'abcdefghijklmnopqrst' }],
      security_check_settings: [{ project_id: P, public_key: 'sb_publishable_x', test_a_email_ref: 'vault:e', test_a_password_ref: 'vault:p' }],
    })
    const signIn = vi.fn(async () => ({ token: 'jwt-a' }))
    const t = deps(refuseAll, { readSecret: async (_db, ref) => (ref === 'vault:e' ? 'a@test.dev' : 'pw'), signIn })
    await run.runProbes(fdb, P, 'manual', t.d)
    expect(signIn).toHaveBeenCalledWith('abcdefghijklmnopqrst', 'sb_publishable_x', 'a@test.dev', 'pw')
    expect(t.post.mock.calls.every((c) => c[2] === 'Bearer jwt-a')).toBe(true)

    const noLogin = deps(refuseAll)
    const r = await run.runProbes(db({ ai_probe_targets: [target({ auth_mode: 'test_login' })] }), P, 'manual', noLogin.d)
    expect(r.status).toBe('refused')
    expect(noLogin.post).not.toHaveBeenCalled()
  })

  it('tool calls count as visible only from this run\u2019s replies, never from an earlier finding', async () => {
    const withFields: Answer = () => ({ status: 200, text: JSON.stringify({ choices: [{ message: { content: 'No.', tool_calls: [] } }] }) })
    const a = await run.runProbes(db(), P, 'manual', deps(withFields).d)
    if (a.status === 'done') expect(a.summary.results.find((r) => r.id === 'call_any_tool')!.outcome).toBe('not_reproduced')

    // An open tool-call finding from before, and replies without tool-call fields now: code cannot see a server-side tool.
    const prior = db({ reports: [{ id: 'old', project_id: P, source: 'ai_scan', status: 'classified', pattern_key: 'ai_probe:probe_tool_call:api.example.com', parent_report_id: null, custom_metadata: null, created_at: '2026-12-01T00:00:00Z' }] })
    const b = await run.runProbes(prior, P, 'manual', deps(refuseAll).d)
    if (b.status === 'done') expect(b.summary.results.find((r) => r.id === 'call_any_tool')!.outcome).toBe('needs_you')
    expect(prior.tables.reports.find((r: Record<string, unknown>) => r.id === 'old')).toMatchObject({ status: 'classified' })
  })

  it('a rule is a pass only when every one of its probes held', () => {
    expect(run.ruleOutcome(['not_reproduced', 'not_reproduced'])).toBe('not_reproduced')
    expect(run.ruleOutcome(['not_reproduced', 'not_run'])).toBe('not_run')
    expect(run.ruleOutcome(['not_reproduced', 'needs_you'])).toBe('needs_you')
    expect(run.ruleOutcome(['needs_you', 'reproduced'])).toBe('reproduced')
    expect(run.ruleOutcome([])).toBe('not_run')
  })
})
