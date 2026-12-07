/**
 * FILE: ask-flag.test.ts
 * PURPOSE: MB-007: "Ask for changes" continues a pull request only in the
 *          owner's own apps. Any app's admin can opt into ring 0.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const OWNER = '2000000c-0000-4000-8000-000000000000'
;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => (k === 'MUSHI_OPERATOR_USER_IDS' ? OWNER : undefined) } }
const { asksContinuePr } = await import('../../supabase/functions/_shared/ask-flag.ts')
const { resetRolloutCache } = await import('../../supabase/functions/_shared/rollout.ts')

const on = (o: { owner?: string; ring?: number; stage?: string }) =>
  asksContinuePr(
    makeFakeDb({
      release_flags: o.stage ? [{ name: 'ask_continues_pr', stage: o.stage }] : [],
      project_settings: [{ project_id: 'p1', release_ring: o.ring ?? 0 }],
      projects: [{ id: 'p1', owner_id: o.owner ?? OWNER }],
    }) as never,
    'p1',
  )

describe('who gets "Ask for changes" that continues the pull request', () => {
  beforeEach(() => resetRolloutCache())
  it("the owner's app in ring 0", async () => expect(await on({})).toBe(true))
  it('not another account that opted into ring 0', async () => expect(await on({ owner: 'someone-else' })).toBe(false))
  it("not the owner's app outside ring 0, nor when switched off", async () => {
    expect(await on({ ring: 1 })).toBe(false)
    resetRolloutCache()
    expect(await on({ stage: 'off' })).toBe(false)
  })
  it('every app once it is for everyone', async () => expect(await on({ owner: 'someone-else', ring: 1, stage: 'everyone' })).toBe(true))
  it('Integrations leaves the fallback model out by the same answer', () => {
    const src = readFileSync(new URL('../../supabase/functions/api/routes/integrations.ts', import.meta.url), 'utf8')
    expect(src).toContain('asksContinuePr(db, project.id as string),')
    expect(src).toContain('if (!askContinues) delete platform.cursor_cloud?.cursor_fallback_model;')
  })
})
