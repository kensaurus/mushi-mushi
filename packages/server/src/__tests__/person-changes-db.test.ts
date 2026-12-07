/**
 * FILE: packages/server/src/__tests__/person-changes-db.test.ts
 * PURPOSE: An ask for changes holds its pull request in every path that can
 *          close or merge it (MB-007), and a failed read never reads as "none".
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { activeAskRefusal, ASKS_NOT_SET_UP, fixesWithActiveAsk } from '../../supabase/functions/_shared/person-changes-db.ts'
import { exportSubjectData } from '../../supabase/functions/_shared/report-objects.ts'

const now = new Date('2026-12-07T12:00:00Z')
const db = (res: { data?: unknown; error?: { code?: string; message: string } }) => {
  const q = { select: () => q, in: () => q, eq: () => q, then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null, ...res }).then(ok) }
  return { from: () => q } as never
}
const ask = (created_at: string) => ({ fix_attempt_id: 'f1', status: 'running', created_at })

describe('an active ask', () => {
  it('holds the fix it is about, until its age limit', async () => {
    expect([...(await fixesWithActiveAsk(db({ data: [ask('2026-12-07T11:00:00Z')] }), ['f1'], now))]).toEqual(['f1'])
    expect((await fixesWithActiveAsk(db({ data: [ask('2026-12-06T11:00:00Z')] }), ['f1'], now)).size).toBe(0)
    expect(await activeAskRefusal(db({ data: [ask('2026-12-07T11:00:00Z')] }), ['f1'], null, now)).toMatchObject({ code: 'CHANGES_IN_PROGRESS', overridable: true })
    expect(await activeAskRefusal(db({ data: [] }), ['f1'], null, now)).toBeNull()
  })

  it('is found by the pull request when its fix was deleted', async () => {
    const url = 'https://github.com/O/R/pull/7'
    expect(await activeAskRefusal(db({ data: [ask('2026-12-07T11:00:00Z')] }), [], url, now)).toMatchObject({ code: 'CHANGES_IN_PROGRESS' })
    expect(await activeAskRefusal(db({ data: [] }), [], url, now)).toBeNull()
  })

  it('a missing table is no asks; any other failed read is not', async () => {
    expect((await fixesWithActiveAsk(db({ error: { code: '42P01', message: 'x' } }), ['f1'], now)).size).toBe(0)
    await expect(fixesWithActiveAsk(db({ error: { code: '57014', message: 'timeout' } }), ['f1'], now)).rejects.toThrow('timeout')
    expect(await activeAskRefusal(db({ error: { code: '57014', message: 'timeout' } }), ['f1'], null, now)).toMatchObject({ code: 'CHANGES_UNREADABLE' })
  })
})

describe('a server without the migration', () => {
  it('merges as before, and says which migration to run when someone asks for changes', async () => {
    for (const code of ['42P01', 'PGRST205']) expect(await activeAskRefusal(db({ error: { code, message: 'x' } }), ['f1'], null, now), code).toBeNull()
    expect(ASKS_NOT_SET_UP).toMatch(/migration 20261212200000.*still open/)
  })
})

describe("people's text", () => {
  const sql = readFileSync(new URL('../../supabase/migrations/20261212200000_fix_change_requests.sql', import.meta.url), 'utf8')
  it('only the service role reads it', () => {
    for (const t of ['fix_change_requests', 'fix_change_request_reports']) {
      expect(sql).toContain(`alter table public.${t} enable row level security`)
      expect(sql).toContain(`revoke all on table public.${t} from anon, authenticated;`)
      expect(sql).not.toMatch(new RegExp(`grant [a-z, ]+ on table [a-z_., ]*${t}[a-z_., ]* to (?:anon|authenticated)`))
    }
  })

  it('is in the export, and an ask about several reports says it may mention other people', async () => {
    const link = (body: string | null, report_count: number) => ({ report_id: 'r1', fix_change_requests: { body, report_count, created_at: 'd' } })
    const full = (res: object) => ({ ...(db(res) as object), rpc: async () => ({ data: { reports: [{ id: 'r1' }] }, error: null }) }) as never
    const own = { report_id: 'r1', created_at: 'd', visible_to_reporter: false }
    expect((await exportSubjectData(full({ data: [link('Keep the name field.', 1), link('Keep both.', 2), link(null, 2)] }), 'p1', 'u1')).change_requests).toEqual([
      { ...own, body: 'Keep the name field.', may_mention_other_reporters: false },
      { ...own, body: 'Keep both.', may_mention_other_reporters: true, note: expect.stringContaining('2 reports') },
    ])
    expect((await exportSubjectData(full({ error: { code: '42P01', message: 'x' } }), 'p1', 'u1')).change_requests).toEqual([])
    await expect(exportSubjectData(full({ error: { code: '57014', message: 'timeout' } }), 'p1', 'u1')).rejects.toThrow('timeout')
  })

  it('is deleted after the same 400 days as fix events, and not on a legal hold', () => {
    const src = readFileSync(new URL('../../supabase/functions/retention-sweep/index.ts', import.meta.url), 'utf8')
    const hold = src.indexOf('if (p?.legal_hold) continue', src.indexOf('export async function sweepOperationalLogs'))
    expect(src.indexOf("deleteOlderThan(db, 'fix_change_requests', id, cutoff)")).toBeGreaterThan(hold)
  })
})

describe('wiring', () => {
  const src = (p: string) => readFileSync(new URL(`../../supabase/functions/${p}`, import.meta.url), 'utf8')
  it('auto-decide, a single merge and a train each read it', () => {
    // Conflict agents push to the branch too: neither kind starts beside an ask.
    const conflict = src('merge-queue/worker.ts')
    expect(conflict.indexOf('activeAskRefusal(db, [row.fix_attempt_id], null, now())')).toBeGreaterThan(conflict.indexOf('row.conflict_agents >= MAX_CONFLICT_AGENTS'))
    expect(conflict.indexOf('activeAskRefusal(db, [row.fix_attempt_id], null, now())')).toBeLessThan(conflict.indexOf('await deps.createAgent('))
    expect(src('_shared/work-conflicts.ts')).toContain('asked.has(r.fix_attempt_id)')
    expect(src('merge-queue/auto-decide.ts')).toContain('askActive: asked.has(a.id)')
    const merge = src('_shared/gated-merge.ts')
    expect(merge).toContain('activeAskRefusal(db, [...(input.fixAttemptId ? [input.fixAttemptId] : []), ...gate.attemptIds], `https://github.com/${owner}/${repo}/pull/${input.number}`)')
    expect(merge).toContain('activeAskRefusal(db, [m.fixAttemptId], `https://github.com/')
  })
})
