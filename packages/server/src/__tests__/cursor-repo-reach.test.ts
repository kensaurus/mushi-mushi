/**
 * FILE: cursor-repo-reach.test.ts
 * PURPOSE: A Cursor key whose account's GitHub cannot see the app's repo
 *          (owner, 2026-12-01: the "suzu.haruka" key reached three other
 *          owners' repos and no kensaurus/* one). The key test records the
 *          account's repos, kept 6 hours for Cursor's rate limit; spend-down
 *          passes such a key over for that app so a key that can reach it
 *          serves it; a body Cursor did not shape as a list never reads as
 *          "reaches nothing". Also who may move a user-level key.
 */

import { describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import {
  canReach,
  CURSOR_REACH_TTL_MS,
  fetchCursorRepoReach,
  parseCursorRepositories,
  reachNeedsCheck,
  reachSummary,
  refreshCursorReach,
  repoKey,
} from '../../supabase/functions/_shared/cursor-repo-reach.ts'
import { firstCursorKeyFor, spendDownProjectIds } from '../../supabase/functions/_shared/spend-down.ts'
import { mayMoveUniversalKey } from '../../supabase/functions/_shared/byok-scope.ts'

const now = new Date('2026-12-01T12:00:00Z')
const LIST = { repositories: [{ owner: 'apsakuramoto', name: 'REALe_remake', repository: 'https://github.com/apsakuramoto/REALe_remake' }, { owner: 'AtPeak-Co-Ltd', name: 'site', repository: 'https://github.com/AtPeak-Co-Ltd/site' }] }

describe('reading Cursor', () => {
  it('reads the repository list case-insensitively, and an unexpected body as unknown', () => {
    expect(parseCursorRepositories(LIST)).toEqual(['apsakuramoto/reale_remake', 'atpeak-co-ltd/site'])
    expect(parseCursorRepositories({ repositories: [] })).toEqual([])
    expect(parseCursorRepositories({ items: [] })).toBeNull()
    expect(repoKey('https://github.com/Kensaurus/glot.it.git')).toBe('kensaurus/glot.it')
  })

  it('records a list, a refusal, a rate limit, or a shape it cannot read', async () => {
    const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch
    expect(await fetchCursorRepoReach('k', now, answer(200, LIST))).toEqual({ checkedAt: now.toISOString(), repos: ['apsakuramoto/reale_remake', 'atpeak-co-ltd/site'] })
    expect(await fetchCursorRepoReach('k', now, answer(429, {}))).toMatchObject({ error: 'rate_limited' })
    expect(await fetchCursorRepoReach('k', now, answer(401, {}))).toMatchObject({ error: 'refused' })
    expect(await fetchCursorRepoReach('k', now, answer(200, { nope: true }))).toMatchObject({ error: 'unavailable' })
  })

  it('asks Cursor at most every 6 hours, and at most once a minute when asked again', () => {
    const at = (ms: number) => ({ checkedAt: new Date(now.getTime() - ms).toISOString(), repos: [] })
    expect(reachNeedsCheck(null, now, false)).toBe(true)
    expect(reachNeedsCheck(at(CURSOR_REACH_TTL_MS - 1000), now, false)).toBe(false)
    expect(reachNeedsCheck(at(CURSOR_REACH_TTL_MS + 1000), now, false)).toBe(true)
    expect(reachNeedsCheck(at(30_000), now, true)).toBe(false)
    expect(reachNeedsCheck(at(90_000), now, true)).toBe(true)
  })

  it('keeps the last list when Cursor rate-limits a re-check', async () => {
    const stored = { checkedAt: new Date(now.getTime() - 7 * 3_600_000).toISOString(), repos: ['kensaurus/glot.it'] }
    const db = makeFakeDb({ byok_keys: [{ id: 'k1', provider_slug: 'cursor', repo_reach: stored }] })
    const limited = (async () => new Response('{}', { status: 429 })) as unknown as typeof fetch
    expect(await refreshCursorReach(db as never, 'k1', 'secret', { now, fetcher: limited })).toEqual(stored)
    const ok = (async () => new Response(JSON.stringify(LIST), { status: 200 })) as unknown as typeof fetch
    const fresh = await refreshCursorReach(db as never, 'k1', 'secret', { now, fetcher: ok, force: true })
    expect(fresh).toMatchObject({ repos: ['apsakuramoto/reale_remake', 'atpeak-co-ltd/site'] })
    expect((db as unknown as { tables: Record<string, Array<Record<string, unknown>>> }).tables.byok_keys![0]!.repo_reach).toEqual(fresh)
  })
})

describe('what the key can reach', () => {
  const reach = { checkedAt: now.toISOString(), repos: ['apsakuramoto/reale_remake'] }
  it('blocks only on a recorded list without the repo; unknown never blocks', () => {
    expect(canReach(reach, 'https://github.com/kensaurus/glot.it')).toBe(false)
    expect(canReach(reach, 'https://github.com/ApSakuramoto/REALe_remake')).toBe(true)
    expect(canReach(null, 'https://github.com/kensaurus/glot.it')).toBeNull()
    expect(canReach({ checkedAt: now.toISOString(), error: 'rate_limited' }, 'kensaurus/glot.it')).toBeNull()
  })

  it('sums up the apps repos for the card', () => {
    expect(reachSummary(reach, ['https://github.com/kensaurus/glot.it', 'https://github.com/kensaurus/mushi-mushi', 'https://github.com/apsakuramoto/REALe_remake'])).toEqual({
      checkedAt: now.toISOString(),
      reachable: ['apsakuramoto/reale_remake'],
      unreachable: ['kensaurus/glot.it', 'kensaurus/mushi-mushi'],
      error: null,
    })
  })
})

describe('spend-down passes a key over for an app it cannot reach', () => {
  const app = { id: 'p1', organization_id: 'o1', autofix_enabled: true, has_repo: true, has_legacy_key: false, org_owner_ids: [] }
  const keys = [
    { id: 'first', project_id: null, organization_id: 'o1', priority: 10, status: 'active', test_status: 'ok' },
    { id: 'last', project_id: null, organization_id: 'o1', priority: 200, status: 'active', test_status: 'ok' },
  ]
  it('the next key that can reach becomes first, so the app stays served', () => {
    expect(firstCursorKeyFor(app, keys)).toBe('first')
    const reaches = (keyId: string) => keyId !== 'first'
    expect(firstCursorKeyFor(app, keys, now.getTime(), reaches)).toBe('last')
    expect(spendDownProjectIds({ id: 'first' }, [app], keys, reaches)).toEqual([])
    expect(spendDownProjectIds({ id: 'last' }, [app], keys, reaches)).toEqual(['p1'])
    expect(firstCursorKeyFor(app, keys, now.getTime(), () => false)).toBeNull()
  })
})

describe('Move to this workspace', () => {
  // The seed account is configuration (MUSHI_SEED_ACCOUNT_IDS), not a hard-coded id
  // (security pass 2026-12-14).
  const SEED = 'eb0c15cc-4139-490b-a335-35b3d87428df'
  const withSeedEnv = (value: string | undefined, run: () => void) => {
    vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'MUSHI_SEED_ACCOUNT_IDS' ? value : undefined) } })
    try { run() } finally { vi.unstubAllGlobals() }
  }

  it('its owner may; the person who added it only when the owner is the seed account', () => {
    withSeedEnv(`00000000-0000-4000-8000-000000000001, ${SEED.toUpperCase()}`, () => {
      expect(mayMoveUniversalKey({ viewerId: 'u1', ownerUserId: 'u1', createdBy: 'u2' })).toBe(true)
      expect(mayMoveUniversalKey({ viewerId: 'u1', ownerUserId: SEED, createdBy: 'u1' })).toBe(true)
      expect(mayMoveUniversalKey({ viewerId: 'u1', ownerUserId: 'u9', createdBy: 'u1' })).toBe(false)
      expect(mayMoveUniversalKey({ viewerId: 'u1', ownerUserId: SEED, createdBy: 'u2' })).toBe(false)
      expect(mayMoveUniversalKey({ viewerId: null, ownerUserId: SEED, createdBy: null })).toBe(false)
    })
  })

  it('with no seed account configured, only the owner may (fail closed)', () => {
    for (const unset of [undefined, '']) {
      withSeedEnv(unset, () => {
        expect(mayMoveUniversalKey({ viewerId: 'u1', ownerUserId: SEED, createdBy: 'u1' })).toBe(false)
        expect(mayMoveUniversalKey({ viewerId: 'u1', ownerUserId: 'u1', createdBy: 'u2' })).toBe(true)
      })
    }
  })
})
