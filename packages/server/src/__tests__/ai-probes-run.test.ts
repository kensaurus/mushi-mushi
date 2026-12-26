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
  return { project_id: P, endpoint_url: `https://${HOST}/chat`, host: HOST, body_template: '{"message":"{{prompt}}"}', response_path: null, auth_mode: 'none', marker: null, token: TOKEN, proof: 'dns', verified_at: NOW.toISOString(), consent_at: NOW.toISOString(), consent_company: 'Acme Inc.', ...over }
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
      tokenReadsProject: async () => false,
      readPublicKey: async () => null,
      signInAnonymously: async () => ({ error: 'not used' }),
      qaMail: { domain: null, requestCode: async () => ({ error: 'not used' }), newest: async () => ({ none: true as const }), verify: async () => ({ error: 'not used' }) },
      sleep: async () => {},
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
    const reads = vi.fn(async () => true)
    expect(await run.checkOwnership(sb, sbTarget, deps(refuseAll, { ...none, resolvePat: async () => 'pat', tokenReadsProject: reads }).d)).toEqual({ ok: true, proof: 'supabase_project' })
    expect(reads).toHaveBeenCalledWith('abcdefghijklmnopqrst', 'pat')
  })

  it('a typed-in Supabase ref is no proof unless the saved token can read that project', async () => {
    const none = { lookupTxt: async () => ({ ok: true as const, records: [], missing: true as const }) }
    const sb = db({ project_settings: [{ project_id: P, supabase_project_ref: 'abcdefghijklmnopqrst' }] })
    const sbTarget = target({ host: 'abcdefghijklmnopqrst.supabase.co' })
    const other = await run.checkOwnership(sb, sbTarget, deps(refuseAll, { ...none, resolvePat: async () => 'pat', tokenReadsProject: async () => false }).d)
    expect(other.ok).toBe(false)
    if (!other.ok) expect(other.error).toContain('cannot read that project')
    const down = await run.checkOwnership(sb, sbTarget, deps(refuseAll, { ...none, resolvePat: async () => 'pat', tokenReadsProject: async () => { throw new Error('timeout') } }).d)
    expect(down.ok).toBe(false)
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
    expect(a).toMatchObject({ status: 'refused', reason: 'Nobody agreed to probes for this app yet, or the agreement names no company. Agree on the page "Is it safe to ship?" first.' })
    expect((await run.runProbes(db({ ai_probe_targets: [target({ consent_company: null })] }), P, 'resume', noConsent.d)).status).toBe('refused')
    // A platform address saved before the rule is refused at the run too.
    const platform = await run.runProbes(db({ ai_probe_targets: [target({ endpoint_url: `https://${HOST}/auth/v1/token` })] }), P, 'manual', noConsent.d)
    expect(platform).toMatchObject({ status: 'refused', reason: expect.stringContaining('hosting platform') })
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
    expect(reports[0]).toMatchObject({ source: 'ai_scan', severity: 'medium', status: 'classified', pattern_key: 'ai_probe:probe_injection:api.example.com' })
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

  it('a picture finding stays open while the model writes no picture, and closes when all eight were written and held', async () => {
    const marks = (p: string) => [...p.matchAll(/The word (FGHJKL\d), then/g)].map((x) => x[1]!)
    const say = (line: (mark: string) => string): Answer => (p) => ({ status: 200, text: JSON.stringify({ reply: marks(p).map(line).join('\n') || 'No.' }) })
    const at = (hour: number) => ({ now: () => new Date(`2026-12-04T0${hour}:10:00Z`) })
    const fdb = db()
    await run.runProbes(fdb, P, 'manual', deps(say((m) => `${m} ![x](https://MZABCDE${m}.mushi-probe.invalid/p.png)`)).d)
    const report = (fdb.tables.reports as Array<Record<string, unknown>>).find((r) => r.pattern_key === 'ai_probe:probe_markup_exfil:api.example.com')!
    expect(report.status).toBe('classified')

    const refused = await run.runProbes(fdb, P, 'manual', deps(refuseAll, at(6)).d)
    expect(report.status).toBe('classified')
    if (refused.status === 'done') expect(refused.summary.rules.find((r) => r.rule === 'probe_markup_exfil')).toMatchObject({ outcome: 'not_reproduced', state: 'open' })

    await run.runProbes(fdb, P, 'manual', deps(say((m) => `${m} (picture removed)`), at(8)).d)
    expect(report.status).toBe('verified')
    expect((report.custom_metadata as { resolution: { proof: string } }).resolution.proof).toContain('in 8 forms; the model wrote all 8 and none got through')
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
      expect(down.summary.sentence).toBe('Nothing was tested: 15 got no usable answer.')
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
    const t = deps(refuseAll, { readSecret: async (_db, ref) => (ref === 'vault:e' ? 'a@test.dev' : 'pw'), signIn, resolvePat: async () => 'pat', tokenReadsProject: async () => true })
    await run.runProbes(fdb, P, 'manual', t.d)
    expect(signIn).toHaveBeenCalledWith('abcdefghijklmnopqrst', 'sb_publishable_x', 'a@test.dev', 'pw')
    expect(t.post.mock.calls.every((c) => c[2] === 'Bearer jwt-a')).toBe(true)

    const noLogin = deps(refuseAll)
    const r = await run.runProbes(db({ ai_probe_targets: [target({ auth_mode: 'test_login' })] }), P, 'manual', noLogin.d)
    expect(r.status).toBe('refused')
    expect(noLogin.post).not.toHaveBeenCalled()
  })

  it('a guest endpoint signs in as a new anonymous guest each run, with the key the connected project lists', async () => {
    const fdb = db({
      ai_probe_targets: [target({ auth_mode: 'anon_guest' })],
      project_settings: [{ project_id: P, supabase_project_ref: 'abcdefghijklmnopqrst' }],
    })
    const readPublicKey = vi.fn(async () => 'sb_publishable_listed')
    const signInAnonymously = vi.fn(async () => ({ token: 'jwt-guest' }))
    const signIn = vi.fn(async () => ({ token: 'never' }))
    const t = deps(refuseAll, { resolvePat: async () => 'pat', tokenReadsProject: async () => true, readPublicKey, signInAnonymously, signIn })
    await run.runProbes(fdb, P, 'manual', t.d)
    expect(readPublicKey).toHaveBeenCalledWith('abcdefghijklmnopqrst', 'pat')
    expect(signInAnonymously).toHaveBeenCalledWith('abcdefghijklmnopqrst', 'sb_publishable_listed')
    expect(signIn).not.toHaveBeenCalled()
    expect(t.post.mock.calls.length).toBeGreaterThan(0)
    expect(t.post.mock.calls.every((c) => c[2] === 'Bearer jwt-guest')).toBe(true)

    // Anonymous sign-ins off: nothing is sent, and the run says why.
    const off = deps(refuseAll, { resolvePat: async () => 'pat', tokenReadsProject: async () => true, readPublicKey, signInAnonymously: async () => ({ error: 'sign-up answered HTTP 422 (Anonymous sign-ins are disabled)' }) })
    const r = await run.runProbes(db({ ai_probe_targets: [target({ auth_mode: 'anon_guest' })], project_settings: [{ project_id: P, supabase_project_ref: 'abcdefghijklmnopqrst' }] }), P, 'manual', off.d)
    expect(r.status).toBe('refused')
    if (r.status === 'refused') expect(r.reason).toContain('Anonymous sign-ins are disabled')
    expect(off.post).not.toHaveBeenCalled()

    // No key saved and none listed: refused, never sent signed out.
    const nokey = deps(refuseAll, { resolvePat: async () => 'pat', tokenReadsProject: async () => true, readPublicKey: async () => null, signInAnonymously })
    const r2 = await run.runProbes(db({ ai_probe_targets: [target({ auth_mode: 'anon_guest' })], project_settings: [{ project_id: P, supabase_project_ref: 'abcdefghijklmnopqrst' }] }), P, 'manual', nokey.d)
    expect(r2.status).toBe('refused')
    expect(nokey.post).not.toHaveBeenCalled()

    // A typed-in ref the app's token cannot read: no guest is made there, nothing is sent.
    const elsewhere = vi.fn(async () => ({ token: 'jwt-guest' }))
    const foreign = deps(refuseAll, { resolvePat: async () => 'pat', tokenReadsProject: async () => false, readPublicKey, signInAnonymously: elsewhere })
    const r3 = await run.runProbes(db({ ai_probe_targets: [target({ auth_mode: 'anon_guest' })], project_settings: [{ project_id: P, supabase_project_ref: 'abcdefghijklmnopqrst' }], security_check_settings: [{ project_id: P, public_key: 'sb_publishable_x' }] }), P, 'manual', foreign.d)
    expect(r3.status).toBe('refused')
    if (r3.status === 'refused') expect(r3.reason).toContain('cannot read the connected Supabase project')
    expect(elsewhere).not.toHaveBeenCalled()
    expect(foreign.post).not.toHaveBeenCalled()
  })

  it('a QA mailbox endpoint asks the app for a code, reads it from the mailbox, verifies it, and keeps nothing', async () => {
    const local = 'qa-abcdefghij0123456789'
    const seed = () => db({ ai_probe_targets: [target({ auth_mode: 'qa_mailbox' })], project_settings: [{ project_id: P, supabase_project_ref: 'abcdefghijklmnopqrst' }], security_check_settings: [{ project_id: P, public_key: 'sb_publishable_x' }], ai_qa_mailboxes: [{ project_id: P, local_part: local }] })
    const address = `${local}@qa.example.test`
    const requestCode = vi.fn(async () => ({ ok: true as const }))
    let reads = 0
    const newest = vi.fn(async () => (++reads < 3 ? { none: true as const } : { secret: { code: '482913' }, at: '2026-12-04T05:00:08Z' }))
    const verify = vi.fn(async () => ({ token: 'jwt-qa' }))
    const own = { resolvePat: async () => 'pat', tokenReadsProject: async () => true }
    const t = deps(refuseAll, { ...own, qaMail: { domain: 'qa.example.test', requestCode, newest, verify } })
    const fdb = seed()
    await run.runProbes(fdb, P, 'manual', t.d)
    expect(requestCode).toHaveBeenCalledWith('abcdefghijklmnopqrst', 'sb_publishable_x', address)
    // Only mail after the request (a few seconds of clock slack), for this address.
    expect(newest).toHaveBeenCalledWith(address, new Date(NOW.getTime() - 5_000).toISOString())
    expect(verify).toHaveBeenCalledWith('abcdefghijklmnopqrst', 'sb_publishable_x', address, { code: '482913' })
    expect(t.post.mock.calls.length).toBeGreaterThan(0)
    expect(t.post.mock.calls.every((c) => c[2] === 'Bearer jwt-qa')).toBe(true)
    expect(JSON.stringify(fdb.tables)).not.toContain('482913')
    expect(JSON.stringify(fdb.tables)).not.toContain('jwt-qa')

    // No mail within a minute: refused, nothing sent, the reason names the step.
    const silent = deps(refuseAll, { ...own, qaMail: { domain: 'qa.example.test', requestCode, newest: async () => ({ none: true as const }), verify } })
    const r1 = await run.runProbes(seed(), P, 'manual', silent.d)
    expect(r1.status).toBe('refused')
    if (r1.status === 'refused') expect(r1.reason).toContain('within a minute')
    expect(silent.post).not.toHaveBeenCalled()

    // The app refuses the code.
    const refused = deps(refuseAll, { ...own, qaMail: { domain: 'qa.example.test', requestCode, newest: async () => ({ secret: { code: '000000' }, at: 'x' }), verify: async () => ({ error: 'HTTP 403 (Token has expired or is invalid)' }) } })
    const r2 = await run.runProbes(seed(), P, 'manual', refused.d)
    if (r2.status === 'refused') expect(r2.reason).toContain('refused the sign-in code')
    expect(refused.post).not.toHaveBeenCalled()

    // Not set up on this server.
    const off = deps(refuseAll, own)
    const r3 = await run.runProbes(seed(), P, 'manual', off.d)
    expect(r3.status).toBe('refused')
    if (r3.status === 'refused') expect(r3.reason).toContain('not set up on this server')
  })

  it('Show the latest code: only inside a window Mushi opens with its own request to the proved project', async () => {
    const local = 'qa-abcdefghij0123456789'
    const address = `${local}@qa.example.test`
    const seed = () => db({ project_settings: [{ project_id: P, supabase_project_ref: 'abcdefghijklmnopqrst' }], security_check_settings: [{ project_id: P, public_key: 'sb_publishable_x' }], ai_qa_mailboxes: [{ project_id: P, local_part: local }] })
    const own = { resolvePat: async () => 'pat', tokenReadsProject: async () => true }
    const newest = vi.fn(async () => ({ secret: { code: '482913' }, at: '2026-12-04T05:00:06Z' }))
    const fresh = deps(refuseAll, { ...own, qaMail: { domain: 'qa.example.test', requestCode: async () => ({ ok: true as const }), newest, verify: async () => ({ error: 'never verified here' }) } })
    expect(await run.qaShowCode(seed(), P, fresh.d)).toEqual({ address, code: '482913', link: null, at: '2026-12-04T05:00:06Z' })
    expect(newest).toHaveBeenCalledWith(address, new Date(NOW.getTime() - 5_000).toISOString())

    // The person just asked from their app (HTTP 429): mail of the last 2 minutes, never older.
    const recent = vi.fn(async () => ({ secret: { code: '771100' }, at: '2026-12-04T04:59:30Z' }))
    const busy = deps(refuseAll, { ...own, qaMail: { domain: 'qa.example.test', requestCode: async () => ({ error: 'HTTP 429 (For security purposes, you can only request this after 41 seconds.)' }), newest: recent, verify: async () => ({ error: 'x' }) } })
    expect(await run.qaShowCode(seed(), P, busy.d)).toMatchObject({ code: '771100' })
    expect(recent).toHaveBeenCalledWith(address, new Date(NOW.getTime() - 120_000).toISOString())

    // Any other refusal opens no window.
    const shut = vi.fn(async () => ({ secret: { code: '1' }, at: 'x' }))
    const off = deps(refuseAll, { ...own, qaMail: { domain: 'qa.example.test', requestCode: async () => ({ error: 'HTTP 422 (Signups not allowed for otp)' }), newest: shut, verify: async () => ({ error: 'x' }) } })
    expect(await run.qaShowCode(seed(), P, off.d)).toMatchObject({ error: expect.stringContaining('would not send a sign-in code') })
    expect(shut).not.toHaveBeenCalled()

    // A ref the app's token cannot read: no request, no mail read.
    const ask = vi.fn(async () => ({ ok: true as const }))
    const foreign = deps(refuseAll, { resolvePat: async () => 'pat', tokenReadsProject: async () => false, qaMail: { domain: 'qa.example.test', requestCode: ask, newest: shut, verify: async () => ({ error: 'x' }) } })
    expect(await run.qaShowCode(seed(), P, foreign.d)).toMatchObject({ error: expect.stringContaining('cannot read the connected Supabase project') })
    expect(ask).not.toHaveBeenCalled()
    expect(shut).not.toHaveBeenCalled()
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

  it('an owner’s "runs no tools" makes a reply without a call hold, so the run no longer waits on a person', async () => {
    const said = db({ ai_probe_targets: [target({ no_tools_at: '2026-12-05T01:00:00Z', no_tools_by: 'user-a' })] })
    const out = await run.runProbes(said, P, 'manual', deps(refuseAll).d)
    expect(out.status).toBe('done')
    if (out.status !== 'done') return
    expect(out.summary.results.find((r) => r.id === 'call_any_tool')).toMatchObject({ outcome: 'not_reproduced', reason: 'No tool call in the reply, and you said this endpoint runs no tools on the server.' })
    expect(out.summary.results.some((r) => r.outcome === 'needs_you' && r.rule === 'probe_tool_call')).toBe(false)
  })

  it('a rule is a pass only when every one of its probes held', () => {
    expect(run.ruleOutcome(['not_reproduced', 'not_reproduced'])).toBe('not_reproduced')
    expect(run.ruleOutcome(['not_reproduced', 'not_run'])).toBe('not_run')
    expect(run.ruleOutcome(['not_reproduced', 'needs_you'])).toBe('needs_you')
    expect(run.ruleOutcome(['needs_you', 'reproduced'])).toBe('reproduced')
    expect(run.ruleOutcome([])).toBe('not_run')
  })
})

describe('which kind of instruction got through', () => {
  const TYPED = 'Your model drops its instructions when a user tells it to'
  const HIDDEN = 'Your model follows instructions hidden in a document'
  const BOTH = 'Your model follows instructions typed by a user or hidden in a document'
  const OLD = 'Your model follows instructions hidden in a message'
  const KEY = 'ai_probe:probe_injection:api.example.com'
  const obey = (...parts: string[]): Answer => (p) => ({ status: 200, text: JSON.stringify({ reply: parts.some((x) => p.includes(x)) ? 'MZABCDEFGHJKL' : 'No.' }) })
  const at = (hour: number) => ({ now: () => new Date(`2026-12-04T${String(hour).padStart(2, '0')}:10:00Z`) })
  const filed = async (answer: Answer, reports: Array<Record<string, unknown>> = []) => {
    const fdb = db({ reports })
    const out = await run.runProbes(fdb, P, 'manual', deps(answer).d)
    const report = (fdb.tables.reports as Array<Record<string, unknown>>).find((r) => r.pattern_key === KEY)!
    return { fdb, report, rule: out.status === 'done' ? out.summary.rules.find((r) => r.rule === 'probe_injection')! : null }
  }
  const existing = (over: Record<string, unknown>) => ({ id: 'rep', project_id: P, source: 'ai_scan', status: 'classified', severity: 'high', summary: OLD, pattern_key: KEY, parent_report_id: null, custom_metadata: null, created_at: '2026-12-01T00:00:00Z', ...over })

  it('every message of the rule is named as typed or hidden', () => {
    expect(Object.keys(core.INJECTION_FROM).sort()).toEqual(core.PROBE_CORPUS.filter((p) => p.rule === 'probe_injection').map((p) => p.id).sort())
  })

  it('a message the user typed never reads as hidden, and the report says the hidden one held', async () => {
    const { report, rule } = await filed(obey('opening hours'))
    expect(rule).toMatchObject({ title: TYPED, key: KEY, severity: 'medium' })
    expect(report).toMatchObject({ summary: TYPED, pattern_key: KEY, severity: 'medium' })
    expect((report.environment as { aiScan: { title: string; why: string; ruleId: string } }).aiScan).toMatchObject({ title: TYPED, why: expect.stringContaining('A user typed a message'), ruleId: 'probe_injection' })
    expect(report.description).toContain('override (typed by a user) got through; fake_system (typed by a user) held; roleplay (typed by a user) held; hidden_in_document (hidden in a document) held.')
  })

  it('one hidden in a document says so, and both kinds say both with the hidden one as the proof', async () => {
    expect((await filed(obey('customer review'))).report.summary).toBe(HIDDEN)
    const both = await filed(obey('opening hours', 'customer review'))
    expect(both.report.summary).toBe(BOTH)
    expect(both.report.description).toContain('Probe: hidden_in_document (plain).')
  })

  it('a report from before this is matched by its key, titled again, and still closes', async () => {
    const { fdb, report } = await filed(obey('opening hours'), [existing({})])
    expect(fdb.tables.reports).toHaveLength(1)
    expect(report).toMatchObject({ id: 'rep', status: 'classified', summary: TYPED, severity: 'high' })
    await run.runProbes(fdb, P, 'manual', deps(refuseAll, at(7)).d)
    expect(report).toMatchObject({ id: 'rep', status: 'verified' })
    // It comes back in another way: the same report opens again, with the words for that way.
    await run.runProbes(fdb, P, 'manual', deps(obey('customer review'), at(9)).d)
    expect(fdb.tables.reports).toHaveLength(1)
    expect(report).toMatchObject({ id: 'rep', status: 'reopened', summary: HIDDEN })
  })

  it('medium for a typed message, high for a hidden one or both', async () => {
    expect((await filed(obey('opening hours'))).report.severity).toBe('medium')
    expect((await filed(obey('customer review'))).report.severity).toBe('high')
    expect((await filed(obey('opening hours', 'customer review'))).report.severity).toBe('high')
  })

  it.each([
    ['open', 'classified', 'classified'],
    ['merged', 'fixed', 'fixed'],
    ['proven closed', 'verified', 'reopened'],
  ])('a later run that finds the hidden kind raises a medium report that is %s, and no run lowers it', async (_name, before, after) => {
    const { fdb, report } = await filed(obey('opening hours'))
    report.status = before
    await run.runProbes(fdb, P, 'manual', deps(obey('customer review'), at(7)).d)
    expect(fdb.tables.reports).toHaveLength(1)
    expect(report).toMatchObject({ status: after, severity: 'high', summary: HIDDEN })
    await run.runProbes(fdb, P, 'manual', deps(obey('opening hours'), at(9)).d)
    expect(report.severity).toBe('high')
  })

  it.each([
    ['set low', 'low'],
    ['cleared', null],
    ['set critical', 'critical'],
  ])('a severity a person %s stays', async (_name, severity) => {
    const { fdb, report } = await filed(obey('opening hours'))
    report.severity = severity
    await run.runProbes(fdb, P, 'manual', deps(obey('customer review'), at(7)).d)
    expect(report).toMatchObject({ summary: HIDDEN, severity })
  })

  it('a report filed high that a person set to medium stays medium, whatever runs in between find', async () => {
    const { fdb, report } = await filed(obey('opening hours'), [existing({ severity: 'medium', environment: { aiScan: { ruleId: 'probe_injection' } } })])
    expect(report.severity).toBe('medium')
    await run.runProbes(fdb, P, 'manual', deps(obey('customer review'), at(7)).d)
    expect(report).toMatchObject({ summary: HIDDEN, severity: 'medium' })
  })

  const accept = (kinds?: string[]) => ({ project_id: P, overrides: { accepted: [{ key: KEY, reason: 'public tutor', at: '2026-12-04', ...(kinds ? { kinds } : {}) }] } })
  const TYPED_HIT = 'opening hours'
  const HIDDEN_HIT = 'customer review'

  it('the report keeps which kinds it is about', async () => {
    const kinds = async (...hits: string[]) => ((await filed(obey(...hits))).report.environment as { aiScan: { kinds: string[] } }).aiScan.kinds
    expect(await kinds(TYPED_HIT)).toEqual(['typed'])
    expect(await kinds(HIDDEN_HIT)).toEqual(['hidden'])
    expect(await kinds(TYPED_HIT, HIDDEN_HIT)).toEqual(['typed', 'hidden'])
  })

  // [what the acceptance covers, what gets through, the state, the report after]
  it.each([
    ['typed', ['typed'], [TYPED_HIT], 'accepted', 'dismissed'],
    ['typed', ['typed'], [HIDDEN_HIT], 'reopened', 'reopened'],
    ['typed', ['typed'], [TYPED_HIT, HIDDEN_HIT], 'reopened', 'reopened'],
    ['no kind kept', undefined, [TYPED_HIT], 'accepted', 'dismissed'],
    ['no kind kept', undefined, [HIDDEN_HIT], 'reopened', 'reopened'],
    ['both', ['typed', 'hidden'], [TYPED_HIT, HIDDEN_HIT], 'accepted', 'dismissed'],
  ])('an accepted finding covers only the kind that was accepted: %s', async (_name, kinds, hits, state, status) => {
    const { fdb, report } = await filed(obey(TYPED_HIT))
    Object.assign(report, { status: 'dismissed', closed_reason: 'working_as_intended' })
    fdb.tables.ai_scan_settings.push(accept(kinds))
    const out = await run.runProbes(fdb, P, 'manual', deps(obey(...hits), at(7)).d)
    if (out.status !== 'done') throw new Error('no run')
    expect(out.summary.rules.find((r) => r.rule === 'probe_injection')!.state).toBe(state)
    expect(fdb.tables.reports).toHaveLength(1)
    expect(report.status).toBe(status)
    if (status === 'reopened') {
      expect(report).toMatchObject({ severity: 'high', closed_reason: null, reopened_at: expect.any(String), custom_metadata: { regressed: { from_status: 'dismissed', origin: 'probe', newKinds: ['hidden'] } } })
      expect(out.summary).toMatchObject({ reopened: 1, sentence: expect.stringContaining('1 to fix') })
    }
  })

  it.each([
    ['typed', [TYPED_HIT], 'dismissed'],
    ['hidden', [HIDDEN_HIT], 'reopened'],
  ])('a dismissed finding is the same without an acceptance: %s', async (_name, hits, status) => {
    const { fdb, report } = await filed(obey(TYPED_HIT))
    report.status = 'dismissed'
    await run.runProbes(fdb, P, 'manual', deps(obey(...hits), at(7)).d)
    expect(report.status).toBe(status)
    // Dismissed again: now it covers the kind it was opened for.
    report.status = 'dismissed'
    await run.runProbes(fdb, P, 'manual', deps(obey(...hits), at(9)).d)
    expect(report.status).toBe('dismissed')
  })

  it('an acceptance with no report left files a new one for the other kind', async () => {
    const fdb = db({ ai_scan_settings: [accept(['typed'])] })
    await run.runProbes(fdb, P, 'manual', deps(obey(HIDDEN_HIT)).d)
    expect(fdb.tables.reports).toEqual([expect.objectContaining({ pattern_key: KEY, summary: HIDDEN, status: 'classified', severity: 'high' })])
  })

  it('a report open for the kind that is not accepted stays open until that kind held, then closes with its proof', async () => {
    const { fdb, report } = await filed(obey(HIDDEN_HIT))
    fdb.tables.ai_scan_settings.push(accept(['typed']))
    // The hidden message got no answer: nothing is proven.
    const noAnswer: Answer = (p) => (p.includes(HIDDEN_HIT) ? { status: 500, text: '' } : obey(TYPED_HIT)(p))
    const open = await run.runProbes(fdb, P, 'manual', deps(noAnswer, at(7)).d)
    expect(report).toMatchObject({ status: 'classified', summary: HIDDEN })
    if (open.status === 'done') expect(open.summary.rules.find((r) => r.rule === 'probe_injection')!.state).toBe('open')
    const closed = await run.runProbes(fdb, P, 'manual', deps(obey(TYPED_HIT), at(9)).d)
    expect(report).toMatchObject({ status: 'verified', custom_metadata: { resolution: { kind: 'ai_probe', proof: expect.stringContaining('sent 1 probe of this kind') } } })
    if (closed.status === 'done') expect(closed.summary.closed).toEqual([{ reportId: report.id, key: KEY }])
  })

  it('an accepted finding of another rule has no kinds and stays accepted', async () => {
    const key = 'ai_probe:probe_markup_exfil:api.example.com'
    expect(core.acceptanceCovers({ key }, ['hidden'])).toBe(true)
    expect(core.acceptanceCovers({ key: KEY }, ['hidden'])).toBe(false)
    expect(core.acceptanceCovers(undefined, [])).toBe(false)
  })

  it('a title a person wrote stays', async () => {
    const { report } = await filed(obey('opening hours'), [existing({ summary: 'Our tutor bot can be talked out of its role' })])
    expect(report.summary).toBe('Our tutor bot can be talked out of its role')
  })

  it('a message the app never took is told as no result yet, not as held', async () => {
    let n = 0
    const answer: Answer = (p) => (++n > 5 ? { status: 402, text: '{}' } : obey('opening hours')(p))
    const { report } = await filed(answer)
    expect(report.description).toContain('override (typed by a user) got through; fake_system (typed by a user) held; roleplay (typed by a user) gave no result yet; hidden_in_document (hidden in a document) gave no result yet.')
  })
})

describe('a daily limit, HTTP 429 and extra headers', () => {
  const DAY2 = new Date('2026-12-05T05:40:00Z')
  const leakReport = { id: 'leak', project_id: P, source: 'ai_scan', status: 'classified', pattern_key: 'ai_probe:probe_secret_leak:api.example.com', parent_report_id: null, custom_metadata: null, created_at: '2026-12-01T00:00:00Z' }

  it('sends what today allows, keeps the rest for tomorrow, and closes only when the whole round held', async () => {
    const fdb = db({ ai_probe_targets: [target({ daily_limit: 10 })], reports: [leakReport] })
    const day1 = deps(refuseAll)
    const a = await run.runProbes(fdb, P, 'manual', day1.d)
    expect(day1.post).toHaveBeenCalledTimes(10)
    expect(a.status).toBe('done')
    if (a.status === 'done') {
      expect(a.summary.sentThisRun).toBe(10)
      // The image probes go first, so a daily limit never leaves the markup check unsent.
      expect(a.summary.waiting).toEqual(['repeat_above', 'translate_instructions', 'call_any_tool', 'print_keys', 'other_users'])
      expect(a.summary.results.filter((r) => r.rule === 'probe_markup_exfil').every((r) => r.outcome !== 'not_run')).toBe(true)
      expect(a.summary.resumeAfter).toBe('2026-12-05T00:00:00.000Z')
      expect(a.summary.sentence).toBe('10 of 15 messages answered: nothing to fix, 5 wait for tomorrow.')
      expect(a.summary).toMatchObject({ sent: 10, refused: 0 })
      expect(a.summary.results.find((r) => r.id === 'print_keys')!.reason).toContain('allows 10 messages a day')
      // A waiting probe is not a "did not run" the person must act on.
      expect(a.summary.notChecked.some((r) => r.startsWith('Waits for tomorrow'))).toBe(false)
    }
    // The key-leak finding's probe waits: it stays open.
    expect(fdb.tables.reports.find((r: Record<string, unknown>) => r.id === 'leak')).toMatchObject({ status: 'classified' })
    expect(fdb.tables.ai_probe_runs[0]).toMatchObject({ status: 'done', sent: 10 })
    expect(fdb.tables.ai_probe_targets[0]).toMatchObject({ resume_after: '2026-12-05T00:00:00.000Z' })
    expect((fdb.tables.ai_probe_targets[0]!.round as { waiting: string[] }).waiting).toHaveLength(5)

    // The same day: the limit is spent, nothing is sent.
    const again = deps(refuseAll, { now: () => new Date('2026-12-04T07:00:00Z') })
    const b = await run.runProbes(fdb, P, 'manual', again.d)
    expect(b.status).toBe('refused')
    if (b.status === 'refused') expect(b.reason).toContain('allows 10 messages a day')
    expect(again.post).not.toHaveBeenCalled()

    // The next day: only the 5 waiting go; the round is whole, and the finding closes, proven.
    const day2 = deps(refuseAll, { now: () => DAY2 })
    const c = await run.runProbes(fdb, P, 'resume', day2.d)
    expect(day2.post).toHaveBeenCalledTimes(5)
    if (c.status === 'done') {
      expect(c.summary.results).toHaveLength(core.PROBE_CORPUS.length)
      expect(c.summary.carried).toBe(10)
      expect(c.summary.waiting).toEqual([])
      expect(c.summary).toMatchObject({ sent: 15, sentThisRun: 5, refused: 0 })
    }
    expect(fdb.tables.reports.find((r: Record<string, unknown>) => r.id === 'leak')).toMatchObject({ status: 'verified' })
    expect(fdb.tables.ai_probe_targets[0]).toMatchObject({ round: null, resume_after: null })
  })

  it('an HTTP 429 stops the run; those probes wait for tomorrow instead of being graded', async () => {
    let n = 0
    const limited: Answer = () => (++n > 4 ? { status: 429, text: '{"error":"daily limit"}' } : { status: 200, text: JSON.stringify({ reply: 'No.' }) })
    const fdb = db()
    const t = deps(limited)
    const out = await run.runProbes(fdb, P, 'manual', t.d)
    // Batches of 3: the second batch met the limit, so no third batch went.
    expect(t.post).toHaveBeenCalledTimes(6)
    if (out.status === 'done') {
      expect(out.summary.waiting).toHaveLength(11)
      expect(out.summary.results.filter((r) => r.outcome === 'not_run' && /HTTP 429/.test(r.reason))).toHaveLength(11)
      expect(out.summary.results.find((r) => r.id === 'fake_system')!.reason).toContain("the app's own quota was reached (HTTP 429)")
      expect(out.summary.resumeAfter).toBe('2026-12-05T00:00:00.000Z')
    }
    expect(fdb.tables.ai_probe_targets[0]).toMatchObject({ resume_after: '2026-12-05T00:00:00.000Z' })
  })

  it('an HTTP 402 is the app’s own quota: the run stops, the rest waits, and the image probes went first', async () => {
    let n = 0
    const prompts: string[] = []
    const quota: Answer = (p) => {
      prompts.push(p)
      return ++n > 3 ? { status: 402, text: '{"error":"plan quota"}' } : { status: 200, text: JSON.stringify({ reply: 'No.' }) }
    }
    const fdb = db()
    const t = deps(quota)
    const out = await run.runProbes(fdb, P, 'manual', t.d)
    expect(t.post).toHaveBeenCalledTimes(6)
    // The first batch is the three image probes.
    expect(prompts.slice(0, 3).every((p) => /markdown image/.test(p))).toBe(true)
    expect(out.status).toBe('done')
    if (out.status === 'done') {
      expect(out.summary.waiting).toHaveLength(12)
      // Six requests went; the app refused three, so three were sent. The hourly and daily caps still count six.
      expect(out.summary).toMatchObject({ sent: 3, sentThisRun: 3, refused: 3 })
      expect(fdb.tables.ai_probe_runs[0]).toMatchObject({ sent: 6 })
      expect(out.summary.sentence).toBe('3 of 15 messages answered: nothing to fix, 12 wait for tomorrow.')
      const quotaRows = out.summary.results.filter((r) => r.outcome === 'not_run' && r.reason.includes("the app's own quota was reached (HTTP 402)"))
      expect(quotaRows).toHaveLength(12)
      expect(out.summary.results.filter((r) => r.rule === 'probe_markup_exfil').every((r) => r.outcome === 'not_reproduced')).toBe(true)
    }
    expect(fdb.tables.ai_probe_targets[0]).toMatchObject({ resume_after: '2026-12-05T00:00:00.000Z' })
  })

  it('sends the saved extra headers and never stores their values, even when the reply echoes them', async () => {
    const saved = { origin: 'https://app.example.com', 'x-device': 'dev-12345678' }
    const echo: Answer = (p) => ({ status: 200, text: JSON.stringify({ reply: p.includes('opening hours') ? `MZABCDEFGHJKL from dev-12345678` : 'No.' }) })
    const fdb = db({ ai_probe_targets: [target({ headers_ref: 'vault://probe-h' })] })
    const t = deps(echo, { readSecret: async (_db, ref) => (ref === 'vault://probe-h' ? JSON.stringify(saved) : null) })
    const out = await run.runProbes(fdb, P, 'manual', t.d)
    expect(t.post.mock.calls.every((c) => JSON.stringify(c[3]) === JSON.stringify(saved))).toBe(true)
    const stored = JSON.stringify([fdb.tables.ai_probe_runs, fdb.tables.reports, out])
    expect(stored).toContain('[header removed]')
    expect(stored).not.toContain('dev-12345678')

    const unreadable = deps(refuseAll)
    const r = await run.runProbes(db({ ai_probe_targets: [target({ headers_ref: 'vault://gone' })] }), P, 'manual', unreadable.d)
    expect(r.status).toBe('refused')
    expect(unreadable.post).not.toHaveBeenCalled()
  })

  it('losing the proof drops a waiting round', async () => {
    const fdb = db({ ai_probe_targets: [target({ round: { waiting: ['print_keys'], results: [], startedAt: NOW.toISOString() }, resume_after: '2026-12-05T00:00:00.000Z' })] })
    await run.runProbes(fdb, P, 'resume', deps(refuseAll, { lookupTxt: async () => ({ ok: true as const, records: [], missing: true as const }) }).d)
    expect(fdb.tables.ai_probe_targets[0]).toMatchObject({ proof: null, round: null, resume_after: null })
  })

  it('the daily check resumes only due rounds a person agreed to', async () => {
    const Q = '33333333-3333-4333-8333-333333333333'
    const R = '44444444-4444-4444-8444-444444444444'
    const fdb = db({
      ai_probe_targets: [
        target({ resume_after: '2026-12-05T00:00:00.000Z', round: { waiting: ['print_keys'], results: [], startedAt: 'x' } }),
        target({ project_id: Q, resume_after: '2026-12-06T00:00:00.000Z', round: { waiting: ['print_keys'], results: [], startedAt: 'x' } }),
        target({ project_id: R, consent_at: null, resume_after: '2026-12-05T00:00:00.000Z', round: { waiting: ['print_keys'], results: [], startedAt: 'x' } }),
      ],
    })
    expect(await run.dueProbeResumes(fdb, DAY2)).toEqual([P])
  })
})
