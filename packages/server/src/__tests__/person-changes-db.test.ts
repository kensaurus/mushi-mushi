/**
 * FILE: packages/server/src/__tests__/person-changes-db.test.ts
 * PURPOSE: An ask for changes holds its pull request in every path that can
 *          close or merge it (MB-007), and a failed read never reads as "none".
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { activeAskRefusal, fixesWithActiveAsk } from '../../supabase/functions/_shared/person-changes-db.ts'

const now = new Date('2026-12-07T12:00:00Z')
const db = (res: { data?: unknown; error?: { code?: string; message: string } }) => {
  const q = { select: () => q, in: () => q, then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null, ...res }).then(ok) }
  return { from: () => q } as never
}
const ask = (created_at: string) => ({ fix_attempt_id: 'f1', status: 'running', created_at })

describe('an active ask', () => {
  it('holds the fix it is about, until its age limit', async () => {
    expect([...(await fixesWithActiveAsk(db({ data: [ask('2026-12-07T11:00:00Z')] }), ['f1'], now))]).toEqual(['f1'])
    expect((await fixesWithActiveAsk(db({ data: [ask('2026-12-06T11:00:00Z')] }), ['f1'], now)).size).toBe(0)
    expect(await activeAskRefusal(db({ data: [ask('2026-12-07T11:00:00Z')] }), ['f1'], now)).toMatchObject({ code: 'CHANGES_IN_PROGRESS', overridable: true })
    expect(await activeAskRefusal(db({ data: [] }), ['f1'], now)).toBeNull()
  })

  it('a missing table is no asks; any other failed read is not', async () => {
    expect((await fixesWithActiveAsk(db({ error: { code: '42P01', message: 'x' } }), ['f1'], now)).size).toBe(0)
    await expect(fixesWithActiveAsk(db({ error: { code: '57014', message: 'timeout' } }), ['f1'], now)).rejects.toThrow('timeout')
    expect(await activeAskRefusal(db({ error: { code: '57014', message: 'timeout' } }), ['f1'], now)).toMatchObject({ code: 'CHANGES_UNREADABLE' })
  })
})

describe('wiring', () => {
  const src = (p: string) => readFileSync(new URL(`../../supabase/functions/${p}`, import.meta.url), 'utf8')
  it('auto-decide, a single merge and a train each read it', () => {
    expect(src('merge-queue/auto-decide.ts')).toContain('askActive: asked.has(a.id)')
    const merge = src('_shared/gated-merge.ts')
    expect(merge).toContain('activeAskRefusal(db, [...(input.fixAttemptId ? [input.fixAttemptId] : []), ...gate.attemptIds])')
    expect(merge).toContain('activeAskRefusal(db, [m.fixAttemptId])')
  })
})
