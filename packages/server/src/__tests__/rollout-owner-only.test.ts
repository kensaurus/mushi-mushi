/**
 * FILE: rollout-owner-only.test.ts
 * PURPOSE: An ownerOnly release flag reaches only apps a Mushi operator owns
 *          while it is in ring 0. Any app's admin can opt into ring 0, and on
 *          2026-12-07 one outside app had.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { RELEASE_FLAGS } from '../../supabase/functions/_shared/rollout-flags.ts'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const OWNER = '2000000c-0000-4000-8000-000000000000'
;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => (k === 'MUSHI_OPERATOR_USER_IDS' ? OWNER : undefined) } }
const { releaseFlagOn, resetRolloutCache } = await import('../../supabase/functions/_shared/rollout.ts')

const on = (o: { owner?: string; ring?: number; stage?: string; flag?: string }) =>
  releaseFlagOn(
    makeFakeDb({
      release_flags: o.stage ? [{ name: 'ask_continues_pr', stage: o.stage }] : [],
      project_settings: [{ project_id: 'p1', release_ring: o.ring ?? 0 }],
      projects: [{ id: 'p1', owner_id: o.owner ?? OWNER }],
    }) as never,
    'p1',
    o.flag ?? 'ask_continues_pr',
  )

describe('an ownerOnly flag', () => {
  beforeEach(() => resetRolloutCache())
  it("the owner's app in ring 0", async () => expect(await on({})).toBe(true))
  it('not another account that opted into ring 0', async () => expect(await on({ owner: 'someone-else' })).toBe(false))
  it('an early-access flag still reaches every app that opted in', async () => expect(await on({ owner: 'someone-else', flag: 'public_reports_wait' })).toBe(true))
  it('the flags that can spend our money, or merge or close by themselves, are ownerOnly', () => {
    expect(RELEASE_FLAGS.filter((f) => f.ownerOnly).map((f) => f.name).sort()).toEqual(['ask_continues_pr', 'ebt_sys1_shadow', 'ebt_v1', 'fix_role_router', 'outside_fix_pr_adopt', 'pairwise_screen_hold', 'pq_readiness', 'scan_closes_advisory', 'screens_explore'])
  })
  it("not the owner's app outside ring 0, nor when switched off", async () => {
    expect(await on({ ring: 1 })).toBe(false)
    resetRolloutCache()
    expect(await on({ stage: 'off' })).toBe(false)
  })
  it('every app once it is for everyone', async () => expect(await on({ owner: 'someone-else', ring: 1, stage: 'everyone' })).toBe(true))
  it('Integrations leaves the fallback model out by the same answer', () => {
    const src = readFileSync(new URL('../../supabase/functions/api/routes/integrations.ts', import.meta.url), 'utf8')
    expect(src).toContain("releaseFlagOn(db, project.id as string, 'ask_continues_pr')")
    expect(src).toContain('if (!askContinues) delete platform.cursor_cloud?.cursor_fallback_model;')
  })
})
