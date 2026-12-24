/**
 * FILE: packages/server/src/__tests__/revert-prs.test.ts
 * PURPOSE: Revert PRs follow GitHub (_shared/revert-prs.ts). 152 rows (42
 *          revert PRs) read 'pr_opened' forever (live data, 2026-12-01): the
 *          ci-sync phase reads each revert PR once (rows share one PR), at
 *          most `limit` per tick, records merged and closed ones, and stamps
 *          an unreadable one so it moves to the back. "Close them" closes on
 *          GitHub first and records only what GitHub did; Undo reopens.
 *          No branch is ever deleted: only the PR state is changed.
 */

import { describe, expect, it, vi } from 'vitest'
import { groupByRevertPr, revertStateFromPull, setRevertPrs, syncRevertPrs, type RevertGithub, type RevertRow } from '../../supabase/functions/_shared/revert-prs.ts'
import { createFakeDb, eqValue, findQueries } from './__stubs__/fake-query-recorder.ts'

const NOW = new Date('2026-12-01T12:00:00Z')
const URL_A = 'https://github.com/acme/app/pull/910'
const URL_B = 'https://github.com/acme/app/pull/918'
const URL_C = 'https://github.com/acme/app/pull/919'

const row = (id: string, url: string, created = '2026-11-08T00:00:00Z', state = 'pr_opened'): RevertRow => ({ id, project_id: 'p1', fix_attempt_id: `f-${id}`, revert_pr_url: url, revert_state: state, created_at: created })

function gh(pulls: Record<string, { state: string; merged: boolean } | null>, setOk = true) {
  const calls = { pull: [] as string[], set: [] as Array<[string, string]>, token: 0 }
  const api: RevertGithub = {
    token: async () => {
      calls.token++
      return 'tok'
    },
    pull: async (_t, url) => {
      calls.pull.push(url)
      return pulls[url] ?? null
    },
    setState: async (_t, url, state) => {
      calls.set.push([url, state])
      return setOk
    },
  }
  return { api, calls }
}

describe('revertStateFromPull and groupByRevertPr', () => {
  it('maps GitHub to a state and reads each PR once, oldest first', () => {
    expect(revertStateFromPull({ state: 'closed', merged: true })).toBe('pr_merged')
    expect(revertStateFromPull({ state: 'closed', merged: false })).toBe('pr_closed')
    expect(revertStateFromPull({ state: 'open', merged: false })).toBe('pr_opened')
    const g = groupByRevertPr([row('a2', URL_A, '2026-11-09T00:00:00Z'), row('b', URL_B, '2026-11-08T00:00:00Z'), row('a1', URL_A, '2026-11-07T00:00:00Z')])
    expect(g.map((x) => [x.url, x.rows.map((r) => r.id)])).toEqual([
      [URL_A, ['a1', 'a2']],
      [URL_B, ['b']],
    ])
  })
})

describe('syncRevertPrs (ci-sync tick)', () => {
  it('records merged and closed reverts on every row that shares the PR, stamps open and unreadable ones', async () => {
    const { db, queries } = createFakeDb((q) => (q.table === 'fix_regressions' && q.op === 'select' ? { data: [row('a1', URL_A), row('a2', URL_A), row('b', URL_B), row('c', URL_C)] } : { data: [{ id: 'x' }] }))
    const { api, calls } = gh({ [URL_A]: { state: 'closed', merged: true }, [URL_B]: { state: 'closed', merged: false }, [URL_C]: null })
    const out = await syncRevertPrs(db, api, { now: NOW })
    expect(out).toEqual({ read: 2, merged: 1, closed: 1, open: 0, unread: 1 })
    expect(calls.pull).toEqual([URL_A, URL_B, URL_C])
    // One token read per app, not per PR.
    expect(calls.token).toBe(1)
    const ups = findQueries(queries, 'fix_regressions', 'update')
    expect(ups.map((u) => [eqValue(u, 'revert_pr_url'), (u.payload as { revert_state?: string }).revert_state ?? 'stamp'])).toEqual([
      [URL_A, 'pr_merged'],
      [URL_B, 'pr_closed'],
      [URL_C, 'stamp'],
    ])
    // Compare-and-set: only rows still read as opened move.
    expect(ups.every((u) => eqValue(u, 'revert_state') === 'pr_opened')).toBe(true)
    expect(calls.set).toEqual([])
  })

  it('reads at most `limit` PRs a tick, and an open one is only stamped', async () => {
    const many = Array.from({ length: 30 }, (_, i) => row(`r${i}`, `https://github.com/acme/app/pull/${1000 + i}`, `2026-11-${String(1 + (i % 28)).padStart(2, '0')}T00:00:00Z`))
    const { db, queries } = createFakeDb((q) => (q.op === 'select' ? { data: many } : { data: [] }))
    const open: Record<string, { state: string; merged: boolean }> = Object.fromEntries(many.map((r) => [r.revert_pr_url!, { state: 'open', merged: false }]))
    const { api, calls } = gh(open)
    const out = await syncRevertPrs(db, api, { now: NOW, limit: 5 })
    expect(calls.pull).toHaveLength(5)
    expect(out).toMatchObject({ read: 5, open: 5 })
    expect(findQueries(queries, 'fix_regressions', 'update').every((u) => (u.payload as { revert_state?: string }).revert_state === 'pr_opened')).toBe(true)
  })
})

describe('setRevertPrs (Close them, and Undo)', () => {
  it('closes on GitHub first and records only what GitHub did; never a branch', async () => {
    const { db, queries } = createFakeDb(() => ({ data: [{ id: 'x' }] }))
    const ok = gh({})
    const out = await setRevertPrs(db, ok.api, [row('a1', URL_A), row('b', URL_B, undefined, 'pr_merged')], 'closed', NOW)
    expect(out.map((r) => r.ok)).toEqual([true, false])
    expect(out[0]!.message).toBe('Revert closed; the fix stays on your main branch. The revert branch is kept.')
    expect(out[1]!.message).toBe('This revert PR is not open any more.')
    expect(ok.calls.set).toEqual([[URL_A, 'closed']])
    const [up] = findQueries(queries, 'fix_regressions', 'update')
    expect(up!.payload).toMatchObject({ revert_state: 'pr_closed', revert_closed_at: NOW.toISOString() })
    expect(findQueries(queries, 'fix_regressions', 'delete')).toEqual([])

    const refused = createFakeDb(() => ({ data: [] }))
    const no = gh({}, false)
    const [r] = await setRevertPrs(refused.db, no.api, [row('a1', URL_A)], 'closed', NOW)
    expect(r).toMatchObject({ ok: false, message: 'GitHub did not close the pull request.' })
    expect(findQueries(refused.queries, 'fix_regressions', 'update')).toEqual([])
  })

  it('Undo reopens a revert closed from here', async () => {
    const { db, queries } = createFakeDb(() => ({ data: [{ id: 'x' }] }))
    const { api, calls } = gh({})
    const [r] = await setRevertPrs(db, api, [row('a1', URL_A, undefined, 'pr_closed')], 'open', NOW)
    expect(r).toMatchObject({ ok: true, message: 'Revert PR reopened.' })
    expect(calls.set).toEqual([[URL_A, 'open']])
    expect(findQueries(queries, 'fix_regressions', 'update')[0]!.payload).toMatchObject({ revert_state: 'pr_opened', revert_closed_at: null })
  })

  it('no token: says where to fix it, changes nothing', async () => {
    const { db, queries } = createFakeDb(() => ({ data: [] }))
    const api: RevertGithub = { token: async () => null, pull: vi.fn(), setState: vi.fn() }
    const [r] = await setRevertPrs(db, api, [row('a1', URL_A)], 'closed', NOW)
    expect(r!.message).toContain('GitHub connection')
    expect(api.setState).not.toHaveBeenCalled()
    expect(queries.filter((q) => q.op !== 'select')).toEqual([])
  })
})
