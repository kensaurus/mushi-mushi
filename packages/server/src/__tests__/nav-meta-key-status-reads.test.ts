/**
 * FILE: nav-meta-key-status-reads.test.ts
 * PURPOSE: BL-265 part 1 (2026-11-30). One nav-meta recompute ran
 *          `loadIntegrationSignals` (setup signals) and `loadReportFixTruths`
 *          (fix truths) side by side. Both read the same AI-key status rows
 *          (an app's own keys, its organization's shared keys, its
 *          organization owners' universal keys), with different columns, so
 *          `fanoutCoalescingFetch` could not share them: 6 byok_keys reads and
 *          2 organization-owner reads per recompute. Both now read through
 *          `keyStatusRows` (_shared/byok-scope.ts), so inside a fan-out the
 *          second loader's reads are answered from the first's.
 *
 *          Runs the real supabase-js client over a small PostgREST stand-in,
 *          so the test counts the URLs that would leave the worker.
 */
import { createClient } from '@supabase/supabase-js'
import { describe, expect, it } from 'vitest'

;(globalThis as typeof globalThis & { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno ??= {
  env: { get: (key: string) => process.env[key] },
}

const { fanoutCoalescingFetch, withFanoutMemo } = await import('../../supabase/functions/_shared/request-memo.ts')
const { loadIntegrationSignals } = await import('../../supabase/functions/_shared/setup-signals.ts')
const { loadReportFixTruths } = await import('../../supabase/functions/_shared/fix-report-truth-load.ts')

const ORG_DOGFOOD = '5de684b4-0000-4000-8000-000000000001'
const ORG_MUSHI = '7a7b7991-0000-4000-8000-000000000002'
const ORG_OTHER = '0c0c0c0c-0000-4000-8000-000000000003'
const OWNER = 'aaaaaaaa-0000-4000-8000-00000000000a'
const OTHER_OWNER = 'bbbbbbbb-0000-4000-8000-00000000000b'
const P_DOGFOOD = '10000000-0000-4000-8000-000000000001'
const P_MUSHI = '10000000-0000-4000-8000-000000000002'
const P_OTHER = '10000000-0000-4000-8000-000000000003'
const R = (p: string) => p.replace(/^10000000/, '20000000')

type Row = Record<string, unknown>
const key = (id: string, owner: { project_id?: string; organization_id?: string; owner_user_id?: string }, provider = 'anthropic', test_status = 'ok') => ({
  id,
  provider_slug: provider,
  project_id: owner.project_id ?? null,
  organization_id: owner.organization_id ?? null,
  owner_user_id: owner.owner_user_id ?? null,
  status: 'active',
  test_status,
})

function seed(): Record<string, Row[]> {
  const projectIds = [P_DOGFOOD, P_MUSHI, P_OTHER]
  const orgOf: Record<string, string> = { [P_DOGFOOD]: ORG_DOGFOOD, [P_MUSHI]: ORG_MUSHI, [P_OTHER]: ORG_OTHER }
  return {
    projects: projectIds.map((id) => ({ id, organization_id: orgOf[id], owner_id: OWNER })),
    organization_members: [
      { organization_id: ORG_DOGFOOD, user_id: OWNER, role: 'owner' },
      { organization_id: ORG_MUSHI, user_id: OWNER, role: 'owner' },
      { organization_id: ORG_OTHER, user_id: OTHER_OWNER, role: 'owner' },
      // The owner only administers the other organization: their universal key does not serve it.
      { organization_id: ORG_OTHER, user_id: OWNER, role: 'admin' },
    ],
    byok_keys: [
      key('own', { project_id: P_DOGFOOD }), // dogfood: its own Anthropic key
      key('universal', { owner_user_id: OWNER }), // mushi: only the owner's universal key
      key('shared-openai', { organization_id: ORG_OTHER }, 'openai'), // other: an OpenAI key, no Anthropic one
    ],
    // One failed fix per app that needed an Anthropic key, so each truth names the key's health.
    reports: projectIds.map((p) => ({ id: R(p), project_id: p, status: 'classified', summary: 'bug', description: null, sentry_issue_url: null, component: null })),
    fix_attempts: projectIds.map((p, i) => ({
      id: `a${i}`,
      report_id: R(p),
      project_id: p,
      status: 'failed',
      pr_url: null,
      pr_number: null,
      pr_state: null,
      merged_at: null,
      check_run_conclusion: null,
      ci_infra: null,
      failure_category: null,
      error: 'claude_code_agent requires an Anthropic API key',
      created_at: '2026-11-29T00:00:00Z',
      started_at: null,
    })),
  }
}

/**
 * A PostgREST stand-in for the filters these loaders use (`in.`, `eq.`,
 * `limit`), behind the same coalescing fetch the service client uses.
 * `seen` lists the requests that reached it, i.e. that would leave the worker.
 */
function postgrest(tables: Record<string, Row[]>, fail: (table: string, query: URLSearchParams) => boolean = () => false) {
  const seen: string[] = []
  const base = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    seen.push(decodeURIComponent(`${url.pathname}${url.search}`))
    const table = url.pathname.replace('/rest/v1/', '')
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    if (fail(table, url.searchParams)) return json({ code: 'XX000', message: 'read failed' }, 500)
    let rows = [...(tables[table] ?? [])]
    let limit: number | null = null
    for (const [k, v] of url.searchParams) {
      if (k === 'limit') limit = Number(v)
      const m = /^(eq|in)\.(.*)$/.exec(v)
      if (!m || k === 'select') continue
      if (m[1] === 'eq') rows = rows.filter((r) => String(r[k]) === m[2])
      else {
        const ids = new Set(m[2].replace(/^\(|\)$/g, '').split(',').map((x) => x.replace(/^"|"$/g, '')))
        rows = rows.filter((r) => ids.has(String(r[k])))
      }
    }
    return json(limit === null ? rows : rows.slice(0, limit))
  }) as typeof fetch
  const db = createClient('http://postgrest.test', 'service-role-key', {
    global: { fetch: fanoutCoalescingFetch(base) },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const count = () => ({
    byokKeys: seen.filter((u) => u.startsWith('/rest/v1/byok_keys?')).length,
    orgOwners: seen.filter((u) => u.startsWith('/rest/v1/organization_members?') && u.includes('role=eq.owner')).length,
  })
  return { db, seen, count }
}

const ids = [P_DOGFOOD, P_MUSHI, P_OTHER]
// The app order differs between the two loaders, as in nav-meta.
const reportIds = [R(P_OTHER), R(P_DOGFOOD), R(P_MUSHI)]

describe('nav-meta: one set of AI-key status reads per recompute (BL-265 part 1)', () => {
  it('the second loader makes no byok_keys or organization-owner read inside a fan-out', async () => {
    const pg = postgrest(seed())
    await withFanoutMemo('u1', async () => {
      await loadIntegrationSignals(pg.db as never, ids)
      const afterSignals = pg.count()
      await loadReportFixTruths(pg.db as never, reportIds)
      expect(pg.count(), 'fix truths re-read key rows the setup signals already read').toEqual(afterSignals)
    })
    // Per recompute: own, organization and universal keys once, and the owners once (was 6 and 2).
    expect(pg.count()).toEqual({ byokKeys: 3, orgOwners: 1 })
  })

  it('shares them when the two loaders run at the same time, as the fan-out does', async () => {
    const pg = postgrest(seed())
    await withFanoutMemo('u1', () => Promise.all([loadIntegrationSignals(pg.db as never, ids), loadReportFixTruths(pg.db as never, reportIds)]))
    expect(pg.count()).toEqual({ byokKeys: 3, orgOwners: 1 })
  })

  it('reads the owners once whatever order the organization ids come in', async () => {
    // Production saw 2 owner reads a recompute: the two loaders listed the same
    // organizations in different orders, so their URLs differed.
    const { organizationOwnersByOrg } = await import('../../supabase/functions/_shared/byok-scope.ts')
    const pg = postgrest(seed())
    await withFanoutMemo('u1', async () => {
      await organizationOwnersByOrg(pg.db as never, [ORG_OTHER, ORG_DOGFOOD, ORG_MUSHI])
      await organizationOwnersByOrg(pg.db as never, [ORG_MUSHI, ORG_OTHER, ORG_DOGFOOD, ORG_MUSHI])
    })
    expect(pg.count().orgOwners).toBe(1)
  })

  it('outside a fan-out each loader still reads for itself', async () => {
    const pg = postgrest(seed())
    await loadIntegrationSignals(pg.db as never, ids)
    await loadReportFixTruths(pg.db as never, reportIds)
    expect(pg.count()).toEqual({ byokKeys: 6, orgOwners: 2 })
  })
})

describe('the same attribution as before', () => {
  it('own, organization-owner universal, and admin-only organizations; Anthropic only for setup signals', async () => {
    const pg = postgrest(seed())
    const signals = await loadIntegrationSignals(pg.db as never, ids)
    expect(signals.get(P_DOGFOOD)?.hasByok).toBe(true)
    expect(signals.get(P_MUSHI)?.hasByok).toBe(true)
    // An OpenAI key is no Anthropic key, and the owner's universal key does not serve an organization they only administer.
    expect(signals.get(P_OTHER)?.hasByok).toBe(false)

    const { truths } = await loadReportFixTruths(pg.db as never, reportIds)
    expect(truths.get(R(P_DOGFOOD))?.credential).toEqual({ provider: 'anthropic', keyHealthy: true })
    expect(truths.get(R(P_MUSHI))?.credential).toEqual({ provider: 'anthropic', keyHealthy: true })
    expect(truths.get(R(P_OTHER))?.credential).toEqual({ provider: 'anthropic', keyHealthy: null })
  })

  it('an organization key counts for its apps; a key that failed its test is checked, not healthy', async () => {
    const data = seed()
    data.byok_keys = [key('org', { organization_id: ORG_MUSHI }), key('bad', { project_id: P_DOGFOOD }, 'anthropic', 'failed')]
    const pg = postgrest(data)
    const signals = await loadIntegrationSignals(pg.db as never, ids)
    expect(signals.get(P_MUSHI)?.hasByok).toBe(true)
    const { truths } = await loadReportFixTruths(pg.db as never, reportIds)
    expect(truths.get(R(P_MUSHI))?.credential).toEqual({ provider: 'anthropic', keyHealthy: true })
    expect(truths.get(R(P_DOGFOOD))?.credential).toEqual({ provider: 'anthropic', keyHealthy: false })
  })

  it('a failed read degrades that scope to "absent", never a fake key', async () => {
    const data = seed()
    data.byok_keys.push(key('org', { organization_id: ORG_MUSHI }))
    // The organization-key and owner reads fail; the app's own key still counts.
    const pg = postgrest(data, (table, q) => (table === 'byok_keys' && q.has('organization_id')) || table === 'organization_members')
    const signals = await loadIntegrationSignals(pg.db as never, ids)
    expect(signals.get(P_DOGFOOD)?.hasByok).toBe(true)
    expect(signals.get(P_MUSHI)?.hasByok).toBe(false)
    const { truths } = await loadReportFixTruths(pg.db as never, reportIds)
    expect(truths.get(R(P_DOGFOOD))?.credential).toEqual({ provider: 'anthropic', keyHealthy: true })
    expect(truths.get(R(P_MUSHI))?.credential).toEqual({ provider: 'anthropic', keyHealthy: null })
  })

  it('reads a report description only when the report has no summary and the caller shows titles (egress, 2026-12-02)', async () => {
    const { reportTitle } = await import('../../supabase/functions/_shared/fix-report-truth-load.ts')
    const data = seed()
    data.reports = data.reports.map((r) => (r.id === R(P_DOGFOOD) ? { ...r, summary: '  ', description: 'Checkout button does nothing on Safari' } : r))
    const counting = postgrest(data)
    await loadReportFixTruths(counting.db as never, reportIds)
    // A caller that only counts (the sidebar, /fixes/stats) never reads a description.
    const countingReads = counting.seen.filter((u) => u.startsWith('/rest/v1/reports?'))
    expect(countingReads).toHaveLength(1)
    expect(countingReads[0]).not.toContain('description')
    const pg = postgrest(data)
    const loaded = await loadReportFixTruths(pg.db as never, reportIds, { titles: true })
    const reportReads = pg.seen.filter((u) => u.startsWith('/rest/v1/reports?'))
    expect(reportReads).toHaveLength(2)
    // The read every report gets leaves the description out; the second asks only for the report with no summary.
    const [all, untitled] = [reportReads.find((u) => !u.includes('description')), reportReads.filter((u) => u.includes('description'))]
    expect(all).toBeDefined()
    expect(untitled).toHaveLength(1)
    expect(untitled[0]).toContain('select=id,description')
    expect(untitled[0]).toContain(R(P_DOGFOOD))
    expect(untitled[0]).not.toContain(R(P_MUSHI))
    expect(reportTitle(loaded.reports.get(R(P_DOGFOOD)))).toBe('Checkout button does nothing on Safari')
    expect(reportTitle(loaded.reports.get(R(P_MUSHI)))).toBe('bug')
  })

  it('a database without owner_user_id yet loses universal keys only', async () => {
    const pg = postgrest(seed(), (table, q) => table === 'byok_keys' && (q.get('select') ?? '').includes('owner_user_id'))
    const signals = await loadIntegrationSignals(pg.db as never, ids)
    expect(signals.get(P_DOGFOOD)?.hasByok).toBe(true)
    expect(signals.get(P_MUSHI)?.hasByok).toBe(false)
  })
})
