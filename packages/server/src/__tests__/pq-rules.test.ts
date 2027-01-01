/**
 * FILE: pq-rules.test.ts
 * PURPOSE: Post-quantum readiness verdicts (ADR 0136, _shared/pq-check/rules.ts): one result per
 *          layer, never `error` severity, never OK from nothing, and the Chrome P-256 date logic:
 *          the app's OWN chain turns Needs you (warn) 60 days before 15 March 2027, while
 *          Supabase's chain stays information ("Waiting on Supabase") with no fix prompt.
 */
import { describe, expect, it } from 'vitest'
import { daysToChromeDistrust, evaluatePq, nodeVerdict, type PqInputs, type ProbedHost } from '../../supabase/functions/_shared/pq-check/rules.ts'
import { PQ_RULE_IDS } from '../../supabase/functions/_shared/radar/types.ts'
import type { RepoPqFacts } from '../../supabase/functions/_shared/pq-check/repo-scan.ts'

const REF = 'dxptnwrhwsqckaftyymj'
const emptyRepo: RepoPqFacts = { dbTls: [], pinning: [], ownKeys: [], node: [], mobile: { capacitor: false, capacitorHttp: null, reactNativeAndroid: null, okhttp: null, conscrypt: null, hasAndroid: false, hasIos: false } }

const own = (host: string, over: Partial<ProbedHost> = {}): ProbedHost => ({ host, own: true, kex: { kind: 'offered', via: 'hello_retry' }, chain: { kind: 'read', certs: 2, p256Cas: [] }, ...over })
const supabase = (over: Partial<ProbedHost> = {}): ProbedHost => ({ host: `${REF}.supabase.co`, own: false, kex: { kind: 'offered', via: 'hello_retry' }, chain: { kind: 'read', certs: 3, p256Cas: ['WE1'] }, ...over })

function inputs(over: Partial<PqInputs> = {}): PqInputs {
  return {
    now: new Date('2026-12-09T00:00:00Z'),
    hosts: [own('app.example.com'), supabase()],
    supabase: { ref: REF, jwks: { kind: 'signing_keys', algs: ['ES256'] }, ssl: { kind: 'enforced' }, signingKeys: { kind: 'no_token' } },
    repo: { kind: 'read', facts: emptyRepo, partial: false, filesRead: 12 },
    ...over,
  }
}
const layer = (i: PqInputs, id: string) => evaluatePq(i).find((r) => r.ruleId === id)!

describe('every layer', () => {
  it('answers once per rule, in order, and never with error severity', () => {
    const out = evaluatePq(inputs({ repo: { kind: 'read', facts: { ...emptyRepo, dbTls: [{ path: 'db.ts', line: 1, kind: 'no_verify' }] }, partial: false, filesRead: 3 } }))
    expect(out.map((r) => r.ruleId)).toEqual([...PQ_RULE_IDS])
    expect(out.flatMap((r) => r.findings).every((f) => f.severity !== 'error')).toBe(true)
  })

  it('with nothing connected, nothing reads OK', () => {
    const out = evaluatePq({ now: new Date('2026-12-09T00:00:00Z'), hosts: [], supabase: { ref: null, jwks: null, ssl: { kind: 'no_token' }, signingKeys: { kind: 'no_token' } }, repo: { kind: 'unavailable', why: 'connect GitHub to check the repo.', failed: false } })
    expect(out.every((r) => r.state === 'unknown')).toBe(true)
    expect(out.every((r) => r.reason.startsWith('Not checked'))).toBe(true)
  })

  it('never says secure or quantum-safe', () => {
    const text = JSON.stringify(evaluatePq(inputs()))
    expect(text).not.toMatch(/\bsecure\b|quantum-safe/i)
  })
})

describe('the Chrome P-256 date', () => {
  it('counts days to 15 March 2027', () => {
    expect(daysToChromeDistrust(new Date('2027-03-14T00:00:00Z'))).toBe(1)
    expect(daysToChromeDistrust(new Date('2027-01-14T00:00:00Z'))).toBe(60)
  })

  it("Supabase's P-256 chain: information, nothing for you to do, no fix prompt", () => {
    const r = layer(inputs(), 'pq_cert_p256_ca')
    expect(r.reason).toBe('Chrome will stop trusting the certificate Supabase uses on 15 March 2027. Supabase has to replace it; nothing for you to do yet.')
    expect(r.findings.map((f) => [f.severity, f.fix])).toEqual([['info', '']])
  })

  it("the app's own P-256 chain: information with a fix until 60 days before, then Needs you", () => {
    const hosts = [own('app.example.com', { chain: { kind: 'read', certs: 2, p256Cas: ['E5'] } })]
    const early = layer(inputs({ hosts, now: new Date('2027-01-13T00:00:00Z') }), 'pq_cert_p256_ca')
    expect(early.findings[0].severity).toBe('info')
    expect(early.findings[0].fix).toContain('before that date')
    expect(early.reason).toBe('Chrome will stop trusting your certificate on 15 March 2027: a CA in its chain uses a P-256 key. Replace it before then.')
    const near = layer(inputs({ hosts, now: new Date('2027-01-14T00:00:00Z') }), 'pq_cert_p256_ca')
    expect(near.findings[0].severity).toBe('warn')
    expect(near.reason).toContain('in 60 days')
    const after = layer(inputs({ hosts, now: new Date('2027-03-20T00:00:00Z') }), 'pq_cert_p256_ca')
    expect(after.findings[0].severity).toBe('warn')
    expect(after.reason).toContain('no longer trusts')
  })

  it('a chain that could not be read is Not checked, never OK', () => {
    const r = layer(inputs({ hosts: [own('app.example.com', { chain: { kind: 'tls13_only' } })] }), 'pq_cert_p256_ca')
    expect(r.state).toBe('unknown')
    expect(r.reason).toBe('Not checked: app.example.com: the server speaks only TLS 1.3, which encrypts its certificates.')
  })
})

describe('key exchange', () => {
  it('visitors already use it when every own host offers it', () => {
    expect(layer(inputs(), 'pq_https_kex')).toMatchObject({ state: 'ok', reason: "Visitors' browsers already use the new key exchange." })
  })

  it('a host that refuses it: Needs you, with a fix prompt naming the host', () => {
    const r = layer(inputs({ hosts: [own('app.example.com', { kex: { kind: 'not_offered', why: 'the server refused with handshake_failure' } })] }), 'pq_https_kex')
    expect(r.state).toBe('finding')
    expect(r.findings[0].severity).toBe('warn')
    expect(r.findings[0].fix).toContain('app.example.com')
    expect(r.findings[0].fix).toContain("Mushi Mushi's")
  })

  it('a dropped connection is Not checked', () => {
    const r = layer(inputs({ hosts: [own('app.example.com', { kex: { kind: 'dropped' } })] }), 'pq_https_kex')
    expect(r.reason).toBe('Not checked: app.example.com: the server dropped the connection.')
  })
})

describe('Supabase layers', () => {
  it('empty JWKS: the legacy shared secret signs sign-ins', () => {
    const r = layer(inputs({ supabase: { ref: REF, jwks: { kind: 'legacy_only' }, ssl: { kind: 'no_token' }, signingKeys: { kind: 'no_token' } } }), 'pq_jwt_legacy_secret')
    expect(r.reason).toBe('Sign-ins are signed with the legacy shared secret. Move to signing keys (Supabase guide).')
    expect(r.findings[0].fix).toContain(`https://${REF}.supabase.co/auth/v1/.well-known/jwks.json`)
  })

  it('a 403 on SSL enforcement names the permission the token needs', () => {
    const r = layer(inputs({ supabase: { ref: REF, jwks: { kind: 'signing_keys', algs: ['ES256'] }, ssl: { kind: 'forbidden', permission: 'Database: Read only' }, signingKeys: { kind: 'forbidden', permission: 'Auth: Read only' } } }), 'pq_db_ssl_enforcement')
    expect(r).toMatchObject({ state: 'unknown', reason: 'Not checked: the saved token needs Database: Read only.' })
  })
})

describe('repo layers', () => {
  it('one script that turns off certificate checks', () => {
    const r = layer(inputs({ repo: { kind: 'read', facts: { ...emptyRepo, dbTls: [{ path: 'scripts/migrate.sh', line: 3, kind: 'no_verify' }] }, partial: false, filesRead: 4 } }), 'pq_db_tls')
    expect(r.reason).toBe('This script turns off certificate checks for the database connection: use sslmode=verify-full.')
    expect(r.findings[0]).toMatchObject({ filePath: 'scripts/migrate.sh', line: 3, severity: 'warn' })
  })

  it('a scan cut short by the file cap never reads OK, and an OK says which files it covers', () => {
    expect(layer(inputs({ repo: { kind: 'read', facts: emptyRepo, partial: true, filesRead: 80 } }), 'pq_db_tls').state).toBe('unknown')
    expect(layer(inputs(), 'pq_db_tls').reason).toBe('No database connection in the 12 files Mushi Mushi read (config, and code named for databases, keys or TLS) turns off certificate checks.')
  })

  it('Android through the platform TLS: something to know, not a risk to act on, with the fix kept', () => {
    const facts: RepoPqFacts = { ...emptyRepo, mobile: { ...emptyRepo.mobile, capacitor: true, capacitorHttp: { path: 'capacitor.config.ts', line: 5, kind: 'found' }, hasAndroid: true, hasIos: true } }
    const r = layer(inputs({ repo: { kind: 'read', facts, partial: false, filesRead: 4 } }), 'pq_mobile_stack')
    expect(r.reason).toBe("Your Android app's own requests use the older key exchange for now. Not urgent: a later app update can add the new one.")
    expect(r.findings.map((f) => f.severity)).toEqual(['info'])
    expect(r.findings[0].fix).toContain('CapacitorHttp off')
  })

  it('Capacitor without CapacitorHttp goes through the WebView: OK', () => {
    const facts: RepoPqFacts = { ...emptyRepo, mobile: { ...emptyRepo.mobile, capacitor: true, hasAndroid: true, hasIos: true } }
    expect(layer(inputs({ repo: { kind: 'read', facts, partial: false, filesRead: 4 } }), 'pq_mobile_stack').state).toBe('ok')
  })

  it('Node: 22.20 and 24.5 offer it, a bare 22 is OK if kept patched, 20 does not', () => {
    expect(['22.20.0', '24.5.0', '25.1.0', '22', '24', '22.19.0', '20', '23.9.0'].map(nodeVerdict)).toEqual(['pq', 'pq', 'pq', 'if_patched', 'if_patched', 'old', 'old', 'old'])
    const pin = (version: string) => ({ runtime: 'node' as const, version, exact: false, cycle: version, source: 'serverless.yml', line: 3, how: 'lambda_runtime' as const })
    expect(layer(inputs({ repo: { kind: 'read', facts: { ...emptyRepo, node: [pin('22')] }, partial: false, filesRead: 2 } }), 'pq_runtime').reason).toBe('OK if kept patched: Node.js 22 offers the new key exchange from 22.20.')
    expect(layer(inputs({ repo: { kind: 'read', facts: { ...emptyRepo, node: [pin('20')] }, partial: false, filesRead: 2 } }), 'pq_runtime').findings[0].severity).toBe('warn')
  })

  it('Node: a version CI only tests on is not what the server runs, unless nothing else says', () => {
    const pin = (version: string, how: 'nvmrc' | 'workflow_node_version') => ({ runtime: 'node' as const, version, exact: false, cycle: version.split('.')[0], source: how === 'nvmrc' ? '.nvmrc' : '.github/workflows/ci.yml', line: 1, how })
    const read = (node: RepoPqFacts['node']) => layer(inputs({ repo: { kind: 'read', facts: { ...emptyRepo, node }, partial: false, filesRead: 2 } }), 'pq_runtime')
    expect(read([pin('22', 'nvmrc'), pin('20.19.0', 'workflow_node_version')]).state).toBe('ok')
    expect(read([pin('20', 'nvmrc'), pin('24', 'workflow_node_version')]).findings.map((f) => f.filePath)).toEqual(['.nvmrc'])
    expect(read([pin('20.19.0', 'workflow_node_version')]).state).toBe('finding')
  })

  it('own keys are information only', () => {
    const r = layer(inputs({ repo: { kind: 'read', facts: { ...emptyRepo, ownKeys: [{ path: 'src/sign.ts', line: 3, kind: 'create_sign' }] }, partial: false, filesRead: 2 } }), 'pq_own_keys')
    expect(r.findings.map((f) => f.severity)).toEqual(['info'])
    expect(r.reason).toContain('Nothing to change now')
  })
})
