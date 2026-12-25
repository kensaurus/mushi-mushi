/**
 * FILE: rollout-owner-only.test.ts
 * PURPOSE: What only a Mushi operator's own apps get in ring 0: a feature on the
 *          operators' list, and an ownerOnly release flag. Any app's admin can opt
 *          into ring 0, and on 2026-12-07 one outside app had.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/rollout-flags.ts', () => ({
  RELEASE_FLAGS: [
    { name: 'early_flag', description: 'A change some apps get early.', stage: 'ring0', added: '2026-12-01', removeBy: '2026-12-31' },
    { name: 'owner_flag', description: 'A change that spends money.', ownerOnly: true, stage: 'ring0', added: '2026-12-01', removeBy: '2026-12-31' },
  ],
}))

const OWNER = '2000000c-0000-4000-8000-000000000000'
;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => (k === 'MUSHI_OPERATOR_USER_IDS' ? OWNER : undefined) } }
const { releaseFlagOn, resetRolloutCache } = await import('../../supabase/functions/_shared/rollout.ts')
const { OPERATOR_FLAGS } = await import('../../supabase/functions/_shared/operator-flags.ts')
const { RELEASE_FLAGS: realFlags } = await vi.importActual<typeof import('../../supabase/functions/_shared/rollout-flags.ts')>('../../supabase/functions/_shared/rollout-flags.ts')

const on = (flag: string, o: { owner?: string; ring?: number; stage?: string } = {}) =>
  releaseFlagOn(
    makeFakeDb({
      release_flags: o.stage ? [{ name: flag, stage: o.stage }] : [],
      project_settings: [{ project_id: 'p1', release_ring: o.ring ?? 0 }],
      projects: [{ id: 'p1', owner_id: o.owner ?? OWNER }],
    }) as never,
    'p1',
    flag,
  )

describe.each([['owner_flag', 'an ownerOnly release flag'], ['pairwise_screen_hold', "a feature on the operators' list"]])('%s: %s', (flag) => {
  beforeEach(() => resetRolloutCache())
  it("reaches the owner's app in ring 0", async () => expect(await on(flag)).toBe(true))
  it('not another account that opted into ring 0', async () => expect(await on(flag, { owner: 'someone-else' })).toBe(false))
  it("not the owner's app outside ring 0, nor when switched off", async () => {
    expect(await on(flag, { ring: 1 })).toBe(false)
    resetRolloutCache()
    expect(await on(flag, { stage: 'off' })).toBe(false)
  })
})

describe('who gets what', () => {
  beforeEach(() => resetRolloutCache())
  it('an early-access flag still reaches every app that opted in', async () => expect(await on('early_flag', { owner: 'someone-else' })).toBe(true))
  it('a release flag set to everyone reaches every app', async () => expect(await on('owner_flag', { owner: 'someone-else', ring: 1, stage: 'everyone' })).toBe(true))
  it("an operators' feature never does, whatever its row says", async () => {
    expect(await on('pairwise_screen_hold', { owner: 'someone-else', stage: 'everyone' })).toBe(false)
    resetRolloutCache()
    expect(await on('pairwise_screen_hold', { ring: 1, stage: 'everyone' })).toBe(false)
  })
  it('the features and flags that reach only an operator are exactly these', () => {
    expect(OPERATOR_FLAGS.map((f) => f.name).sort()).toEqual([
      'ask_continues_pr', 'attention_budget', 'bug_guard_registry', 'ebt_v1', 'fix_guard_gate', 'fix_role_router', 'guard_recurrence_link',
      'held_prs_do_not_count', 'low_risk_holds_to_agent', 'outside_fix_pr_adopt', 'override_carry_forward', 'pairwise_screen_hold',
      'pr_check_api_contract', 'pr_check_bug_guards', 'scan_closes_advisory', 'screens_explore', 'starting_point', 'verdict_auto_close',
    ])
    expect(realFlags.filter((f) => f.ownerOnly).map((f) => f.name).sort()).toEqual([])
  })
  it('Integrations leaves the fallback model out by the same answer', () => {
    const src = readFileSync(new URL('../../supabase/functions/api/routes/integrations.ts', import.meta.url), 'utf8')
    expect(src).toContain("releaseFlagOn(db, project.id as string, 'ask_continues_pr')")
    expect(src).toContain('if (!askContinues) delete platform.cursor_cloud?.cursor_fallback_model;')
  })
})
