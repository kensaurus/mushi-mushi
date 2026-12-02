/**
 * ADR 0093: an SSO email domain routes sign-in only after a DNS TXT record
 * proves the team controls it, and keeps routing only while the record is
 * there. Pure checks, the DNS-over-HTTPS reader, the Supabase Auth sync, and
 * the daily re-check.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  LAPSE_AFTER_FAILURES,
  checkDomainTxt,
  domainChallenge,
  lookupTxt,
  mintDomainToken,
  nextStateAfterCheck,
  normalizeSsoDomain,
  parseTxtData,
  routableDomains,
  syncOrgProviderDomains,
} from '../../supabase/functions/_shared/sso-domains.ts'
import { runSsoDomainCheck } from '../../supabase/functions/sso-domain-check/run.ts'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const TOKEN = 'a'.repeat(48)

describe('normalizeSsoDomain', () => {
  it('accepts plain domains and normalises case, @ and a trailing dot', () => {
    expect(normalizeSsoDomain('Acme.COM')).toBe('acme.com')
    expect(normalizeSsoDomain('@acme.co.uk.')).toBe('acme.co.uk')
  })
  it('refuses anything that is not a multi-label host name', () => {
    for (const bad of ['acme', '*.acme.com', 'https://acme.com', 'a@acme.com', '10.0.0.1', 'acme.com/x', '', ' ', 'acme..com', '-acme.com', 42]) {
      expect(normalizeSsoDomain(bad)).toBeNull()
    }
  })
})

describe('challenge and token', () => {
  it('names the record under _mushi-verification and prefixes the value', () => {
    expect(domainChallenge('acme.com', TOKEN)).toEqual({
      recordName: '_mushi-verification.acme.com',
      recordType: 'TXT',
      recordValue: `mushi-domain-verification=${TOKEN}`,
    })
  })
  it('mints a 48-character hex token, different every time', () => {
    const a = mintDomainToken()
    expect(a).toMatch(/^[0-9a-f]{48}$/)
    expect(mintDomainToken()).not.toBe(a)
  })
  it('joins split TXT strings', () => {
    expect(parseTxtData('"mushi-domain-verification=" "abc"')).toBe('mushi-domain-verification=abc')
  })
})

describe('checkDomainTxt', () => {
  it('is verified only when the exact value is published', async () => {
    const lookup = vi.fn(async () => ({ ok: true as const, records: ['v=spf1 -all', `mushi-domain-verification=${TOKEN}`] }))
    expect(await checkDomainTxt('acme.com', TOKEN, lookup)).toEqual({ outcome: 'verified' })
    expect(lookup).toHaveBeenCalledWith('_mushi-verification.acme.com')
  })
  it('is not found when another team’s token is published', async () => {
    const lookup = async () => ({ ok: true as const, records: [`mushi-domain-verification=${'b'.repeat(48)}`] })
    expect((await checkDomainTxt('acme.com', TOKEN, lookup)).outcome).toBe('not_found')
  })
  it('is unreachable, not a miss, when no resolver answers', async () => {
    const lookup = async () => ({ ok: false as const, error: 'timeout' })
    expect((await checkDomainTxt('acme.com', TOKEN, lookup)).outcome).toBe('unreachable')
  })
})

describe('lookupTxt over DNS-over-HTTPS', () => {
  it('reads TXT answers and asks for TXT by name', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ Status: 0, Answer: [{ type: 16, data: `"mushi-domain-verification=${TOKEN}"` }] })))
    const res = await lookupTxt('_mushi-verification.acme.com', fetcher)
    expect(res).toEqual({ ok: true, records: [`mushi-domain-verification=${TOKEN}`] })
    expect(String(fetcher.mock.calls[0]![0])).toContain('name=_mushi-verification.acme.com&type=TXT')
  })
  it('reads NXDOMAIN as a definite miss', async () => {
    const fetcher = async () => new Response(JSON.stringify({ Status: 3 }))
    expect(await lookupTxt('x.acme.com', fetcher)).toEqual({ ok: true, records: [], missing: true })
  })
  it('falls back to the second resolver, and fails only when both fail', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 502 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ Status: 0, Answer: [{ type: 16, data: '"x"' }] })))
    expect(await lookupTxt('x.acme.com', fetcher)).toEqual({ ok: true, records: ['x'] })
    const down = vi.fn(async () => {
      throw new Error('offline')
    })
    expect((await lookupTxt('x.acme.com', down)).ok).toBe(false)
    expect(down).toHaveBeenCalledTimes(2)
  })
})

describe('nextStateAfterCheck', () => {
  it(`lapses a verified domain only after ${LAPSE_AFTER_FAILURES} misses in a row`, () => {
    let row = { status: 'verified' as const, consecutive_failures: 0 } as { status: 'verified' | 'pending' | 'lapsed'; consecutive_failures: number }
    for (let i = 1; i < LAPSE_AFTER_FAILURES; i++) {
      const next = nextStateAfterCheck(row, { outcome: 'not_found', detail: 'gone' })
      expect(next.status).toBe('verified')
      row = next
    }
    const last = nextStateAfterCheck(row, { outcome: 'not_found', detail: 'gone' })
    expect(last).toMatchObject({ status: 'lapsed', changed: true })
  })
  it('a resolver outage changes nothing; a found record resets the count', () => {
    expect(nextStateAfterCheck({ status: 'verified', consecutive_failures: 2 }, { outcome: 'unreachable', detail: 'x' })).toMatchObject({ status: 'verified', consecutive_failures: 2, changed: false })
    expect(nextStateAfterCheck({ status: 'verified', consecutive_failures: 2 }, { outcome: 'verified' })).toMatchObject({ status: 'verified', consecutive_failures: 0, changed: false })
    expect(nextStateAfterCheck({ status: 'pending', consecutive_failures: 0 }, { outcome: 'verified' })).toMatchObject({ status: 'verified', changed: true })
  })
})

describe('routableDomains', () => {
  it('routes only requested domains that are verified', () => {
    expect(routableDomains(['acme.com', 'Other.com', 'bad domain'], new Set(['acme.com', 'unrequested.com']))).toEqual(['acme.com'])
    expect(routableDomains(null, new Set(['acme.com']))).toEqual([])
  })
})

const ORG = 'a0000000-0000-4000-8000-000000000001'
const P = 'a0000000-0000-4000-8000-0000000000aa'
const PROVIDER = 'b0000000-0000-4000-8000-000000000001'

function ssoDb(proofs: Array<Record<string, unknown>>) {
  return makeFakeDb(
    {
      projects: [{ id: P, organization_id: ORG }],
      enterprise_sso_configs: [{ id: 'cfg1', project_id: P, sso_provider_id: PROVIDER, domains: ['acme.com', 'acme.io'], is_active: true }],
      sso_domain_verifications: proofs,
    },
    { autoId: true },
  )
}

describe('syncOrgProviderDomains', () => {
  it('sets the provider to exactly its verified domains (an empty list removes them all)', async () => {
    const db = ssoDb([{ id: 'v1', organization_id: ORG, domain: 'acme.com', token: TOKEN, status: 'verified' }])
    const fetcher = vi.fn(async () => new Response('{}', { status: 200 }))
    const res = await syncOrgProviderDomains(db, ORG, { url: 'https://auth.test', serviceKey: 'svc', fetcher })
    expect(res).toEqual({ updated: 1, failed: [] })
    expect(fetcher).toHaveBeenCalledWith(`https://auth.test/auth/v1/admin/sso/providers/${PROVIDER}`, expect.objectContaining({ method: 'PUT' }))
    expect(JSON.parse(String((fetcher.mock.calls[0]![1] as RequestInit).body))).toEqual({ domains: ['acme.com'] })

    const none = ssoDb([{ id: 'v1', organization_id: ORG, domain: 'acme.com', token: TOKEN, status: 'pending' }])
    const f2 = vi.fn(async () => new Response('{}', { status: 200 }))
    await syncOrgProviderDomains(none, ORG, { url: 'https://auth.test', serviceKey: 'svc', fetcher: f2 })
    expect(JSON.parse(String((f2.mock.calls[0]![1] as RequestInit).body))).toEqual({ domains: [] })
  })
})

describe('runSsoDomainCheck (daily)', () => {
  function deps(outcome: 'verified' | 'not_found' | 'unreachable') {
    return {
      check: vi.fn(async () => (outcome === 'verified' ? { outcome } : { outcome, detail: 'no record' }) as never),
      nextState: nextStateAfterCheck,
      sync: vi.fn(async () => ({ updated: 1, failed: [] })),
      now: () => new Date('2026-12-03T05:00:00Z'),
    }
  }
  // The fake db cannot embed projects!inner; the sync list is read from it.
  function withConfigs(db: ReturnType<typeof ssoDb>) {
    const from = db.from.bind(db)
    ;(db as unknown as { from: (t: string) => unknown }).from = (t: string) => {
      if (t !== 'enterprise_sso_configs') return from(t)
      const chain = { select: () => chain, not: () => chain, eq: () => Promise.resolve({ data: [{ project_id: P, projects: { organization_id: ORG } }], error: null }) }
      return chain
    }
    return db
  }

  it('lapses a verified domain whose record is gone for the third day, and re-syncs the team', async () => {
    const db = withConfigs(ssoDb([{ id: 'v1', organization_id: ORG, domain: 'acme.com', token: TOKEN, status: 'verified', consecutive_failures: 2, last_checked_at: '2026-12-02T04:52:00Z', verified_at: '2026-11-01T00:00:00Z', created_at: '2026-11-01T00:00:00Z' }]))
    const d = deps('not_found')
    const summary = await runSsoDomainCheck(db, d)
    expect(summary).toMatchObject({ checked: 1, lapsed: 1, teamsSynced: 1 })
    expect(db.tables.sso_domain_verifications![0]).toMatchObject({ status: 'lapsed', consecutive_failures: 3 })
    expect(d.sync).toHaveBeenCalledWith(ORG)
  })

  it('does not count a resolver outage', async () => {
    const db = withConfigs(ssoDb([{ id: 'v1', organization_id: ORG, domain: 'acme.com', token: TOKEN, status: 'verified', consecutive_failures: 2, last_checked_at: '2026-12-02T04:52:00Z', verified_at: '2026-11-01T00:00:00Z', created_at: '2026-11-01T00:00:00Z' }]))
    const summary = await runSsoDomainCheck(db, deps('unreachable'))
    expect(summary).toMatchObject({ checked: 1, unreachable: 1, lapsed: 0 })
    expect(db.tables.sso_domain_verifications![0]).toMatchObject({ status: 'verified', consecutive_failures: 2 })
  })

  it('verifies a pending domain once its record shows up, and skips one checked recently', async () => {
    const db = withConfigs(
      ssoDb([
        { id: 'v1', organization_id: ORG, domain: 'acme.io', token: TOKEN, status: 'pending', consecutive_failures: 0, last_checked_at: null, verified_at: null, created_at: '2026-12-02T00:00:00Z' },
        { id: 'v2', organization_id: ORG, domain: 'acme.com', token: TOKEN, status: 'verified', consecutive_failures: 0, last_checked_at: '2026-12-03T01:00:00Z', verified_at: '2026-11-01T00:00:00Z', created_at: '2026-11-01T00:00:00Z' },
      ]),
    )
    const d = deps('verified')
    const summary = await runSsoDomainCheck(db, d)
    expect(summary).toMatchObject({ checked: 1, verified: 1 })
    expect(db.tables.sso_domain_verifications!.find((r) => r.id === 'v1')).toMatchObject({ status: 'verified', verified_at: '2026-12-03T05:00:00.000Z' })
  })
})
