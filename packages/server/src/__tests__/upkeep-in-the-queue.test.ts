/**
 * FILE: packages/server/src/__tests__/upkeep-in-the-queue.test.ts
 * PURPOSE: What a pull request of an upkeep run (ADR 0161) changes in the merge queue and the release trains,
 *          and that without one nothing changes: `trains-without-upkeep.json` was written by the code from before.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const warned = vi.hoisted(() => vi.fn())
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: warned, error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})

import { play, red, WITHOUT_UPKEEP, type Scenario } from './__fixtures__/train-scenarios.ts'

const BEFORE = resolve(__dirname, '__fixtures__/trains-without-upkeep.json')
/** Clock times of the run itself are not part of the answer. */
const steady = (v: unknown) => JSON.stringify(v, null, 1).replace(/"20\d\d-\d\d-\d\dT[\d:.]+Z"/g, (t) => (t.startsWith('"2026-10-2') ? t : '"now"'))

describe('trains and the queue without upkeep', () => {
  it.each([
    ['an app that never ran upkeep', {}],
    ['upkeep that is not in the queue', { upkeep: [77] }],
    ['a database from before upkeep', { broken: { skill_runs: { code: '42703', message: 'column skill_runs.kind does not exist' } } }],
  ])('write, call and answer exactly what they did before: %s', async (_what, more: Partial<Scenario>) => {
    const now: Record<string, unknown> = {}
    for (const [name, s] of Object.entries(WITHOUT_UPKEEP)) {
      const { answer, log } = await play({ ...s, ...more })
      now[name] = { answer, log }
    }
    if (process.env.WRITE_TRAINS_BEFORE) writeFileSync(BEFORE, `${steady(now)}\n`)
    expect(`${steady(now)}\n`).toBe(readFileSync(BEFORE, 'utf8').replace(/\r\n/g, '\n'))
  })
})

const DIRTY = { mergeable: false, mergeableState: 'dirty' }
const calls = (log: unknown[], name: string) => (log as unknown[][]).filter((l) => l[0] === name)
const rowOf = (tables: Record<string, Array<Record<string, unknown>>>, n: number) => tables.fix_merge_queue!.find((r) => r.id === `q${n}`)!
/** What the route writes when a person sends upkeep on with the commit the page showed. */
const pressed = (row: Record<string, unknown>) => ({ ...row, state: 'queued', detail: null, queued_by: 'u1' })
const members = (t: Record<string, unknown> | undefined) => (t?.members as Array<{ prNumber: number }>).map((m) => m.prNumber)

describe('a release train with upkeep', () => {
  it('takes it in last, and leaves it behind first', async () => {
    const all = await play({ prs: [1, 2, 3], upkeep: [1] })
    expect(members(all.tables.release_trains![0])).toEqual([2, 3, 1])
    const full = await play({ prs: [1, 2, 3], upkeep: [1], max: 2 })
    expect(members(full.tables.release_trains![0])).toEqual([2, 3])
    expect(rowOf(full.tables, 1)).toMatchObject({ state: 'queued', train_id: null })
  })
  it('goes without it when it conflicts with a fix', async () => {
    const { answer, tables } = await play({ prs: [1, 2], upkeep: [2], conflicts: ['h2'] })
    expect(answer).toBe('started')
    expect(members(tables.release_trains![0])).toEqual([1])
    expect(rowOf(tables, 2)).toMatchObject({ state: 'queued', train_id: null })
  })
  it('that is red goes again without it before any fix is suspected', async () => {
    const { answer, tables, log } = await play({ prs: [1, 2, 3, 4, 5], active: [1, 2, 3, 4, 5], upkeep: [5], checks: red })
    expect(answer).toBe('started')
    expect(tables.release_trains!.map((t) => [t.state, t.attempt])).toEqual([['failed', 1], ['testing', 2]])
    expect(members(tables.release_trains![1])).toEqual([1, 2, 3, 4])
    expect(rowOf(tables, 5)).toMatchObject({ state: 'blocked', train_id: null, head_sha: 'h5', queued_by: null, detail: expect.stringMatching(/^CI failed in a release train with this upkeep in it: "unit"\. The fixes go on without it\./) })
    // It does not count as a red train of the fixes in it.
    expect(String(tables.release_trains![0]!.detail)).toBe('CI failed with upkeep in it: "unit".')
    expect(calls(log, 'createAgent')).toEqual([])
  })
  it('runs its checks a second time first, and blames nobody when main is red', async () => {
    const again = await play({ prs: [1, 2], active: [1, 2], upkeep: [2], reruns: 0, checks: red })
    expect(again.answer).toBe('rerun')
    expect(rowOf(again.tables, 2).state).toBe('waiting')
    const main = await play({ prs: [1, 2], active: [1, 2], upkeep: [2], checks: () => ({ pending: 0, failed: ['unit'], ran: ['unit'] }) })
    expect(main.answer).toBe('base_red')
    expect(rowOf(main.tables, 2).state).toBe('queued')
  })
  it('that held only upkeep and is red starts nothing', async () => {
    const { answer, tables, log } = await play({ prs: [1], active: [1], upkeep: [1], checks: red })
    expect(answer).toBe('held')
    expect(calls(log, 'openPr')).toEqual([])
    expect(rowOf(tables, 1).detail).toBe('CI failed in a release train with this upkeep in it: "unit". Please send it on again when that is solved.')
  })
  it('leaves it out until a person sends it on again, also with a new commit', async () => {
    const waits = { state: 'blocked', head_sha: 'h2', queued_by: null, detail: 'CI failed in a release train with this upkeep in it: "unit". Please send it on again when that is solved.' }
    const same = await play({ prs: [1, 2], upkeep: [2], rows: { 2: waits } })
    expect(members(same.tables.release_trains![0])).toEqual([1])
    expect(rowOf(same.tables, 2)).toMatchObject(waits)
    const moved = await play({ prs: [1, 2], upkeep: [2], rows: { 2: { ...waits, head_sha: 'older' } } })
    expect(members(moved.tables.release_trains![0])).toEqual([1])
    expect(rowOf(moved.tables, 2)).toMatchObject({ state: 'blocked', head_sha: 'h2', detail: expect.stringContaining('a new commit') })
    const again = await play({ prs: [1, 2], upkeep: [2], rows: { 2: pressed(waits) } })
    expect(members(again.tables.release_trains![0])).toEqual([1, 2])
  })
  it('asks before it is put together whether upkeep takes out assertions, and only for upkeep', async () => {
    const free = await play({ prs: [1, 2], upkeep: [2] })
    expect(calls(free.log, 'upkeepHeld')).toEqual([['upkeepHeld', 't']])
    expect(members(free.tables.release_trains![0])).toEqual([1, 2])
    const held = await play({ prs: [1, 2], upkeep: [2], held: { wait: false, detail: 'It stays out.' } })
    expect(members(held.tables.release_trains![0])).toEqual([1])
    expect(rowOf(held.tables, 2)).toMatchObject({ state: 'blocked', detail: 'It stays out.' })
    const unknown = await play({ prs: [2], upkeep: [2], held: { wait: true, detail: 'It tries again.' } })
    expect(unknown.tables.release_trains).toEqual([])
    expect(rowOf(unknown.tables, 2)).toMatchObject({ state: 'queued', detail: 'It tries again.' })
  })
})

describe('a press is for the commit the person saw', () => {
  const PUSHED = 'This upkeep has a new commit (h1) that nobody has sent on. Please look at it, then send it on again.'
  const MERGED_IN = 'The base branch was merged in, so this upkeep has a new commit. Please send it on again.'
  const alone = { prs: [1], upkeep: [1], whole: true, mode: 'each' as const }
  const oneByOne = (over: Partial<Scenario>) => play({ ...alone, ...over })
  it('any other commit waits for a new press, with trains', async () => {
    const pushed = await play({ prs: [1, 2], upkeep: [1], tables: { skill_runs: [{ id: 'fa1', kind: 'upkeep', head_sha: 'proven' }] } })
    expect(members(pushed.tables.release_trains![0])).toEqual([2])
    expect(rowOf(pushed.tables, 1)).toMatchObject({ state: 'blocked', head_sha: 'h1', queued_by: null, detail: PUSHED })
    // The next look says and does nothing more, and the press lets it go.
    const row = rowOf(pushed.tables, 1)
    const next = await play({ prs: [1, 2], upkeep: [1], rows: { 1: row } })
    expect(members(next.tables.release_trains![0])).toEqual([2])
    expect(rowOf(next.tables, 1)).toMatchObject({ state: 'blocked', detail: PUSHED })
    const again = await play({ prs: [1, 2], upkeep: [1], rows: { 1: pressed(row) } })
    expect(members(again.tables.release_trains![0])).toEqual([2, 1])
  })
  it('and one by one, also when the queue itself merged the base branch in', async () => {
    const behind = await oneByOne({ pulls: { 1: { mergeableState: 'behind' } } })
    expect(calls(behind.log, 'updateBranch')).toHaveLength(1)
    const updated = await oneByOne({ rows: { 1: rowOf(behind.tables, 1) }, pulls: { 1: { headSha: 'h1b' } } })
    expect(calls(updated.log, 'merge')).toEqual([])
    expect(rowOf(updated.tables, 1)).toMatchObject({ state: 'blocked', head_sha: 'h1b', detail: MERGED_IN })
    const still = await oneByOne({ rows: { 1: rowOf(updated.tables, 1) }, pulls: { 1: { headSha: 'h1b' } } })
    expect(calls(still.log, 'merge')).toEqual([])
    expect(rowOf(still.tables, 1)).toMatchObject({ state: 'blocked', detail: MERGED_IN })
    const again = await oneByOne({ rows: { 1: pressed(rowOf(updated.tables, 1)) }, pulls: { 1: { headSha: 'h1b' } } })
    expect(calls(again.log, 'merge')).toHaveLength(1)
  })
  it('one that comes in between the last look and the merge call is not merged, and waits', async () => {
    // GitHub merges only the commit it is given; for another one the merge says that the head moved.
    let live = 'h1'
    const asked: unknown[] = []
    const merge = async (_db: unknown, input: { expectedHeadSha: string }) => {
      asked.push(input.expectedHeadSha)
      return input.expectedHeadSha === live ? { ok: true, result: { merged: true } } : { ok: false, code: 'HEAD_MOVED', message: 'A new commit arrived.', review: null }
    }
    const first = await oneByOne({ deps: { merge: (d: unknown, i: { expectedHeadSha: string }) => ((live = 'h1b'), merge(d, i)) } })
    expect(rowOf(first.tables, 1)).toMatchObject({ state: 'waiting', head_sha: 'h1' })
    const next = await oneByOne({ deps: { merge }, rows: { 1: rowOf(first.tables, 1) }, pulls: { 1: { headSha: 'h1b' } } })
    expect(rowOf(next.tables, 1)).toMatchObject({ state: 'blocked', head_sha: 'h1b', queued_by: null, detail: expect.stringContaining('a new commit (h1b)') })
    expect(asked).toEqual(['h1'])
    const again = await oneByOne({ deps: { merge }, rows: { 1: pressed(rowOf(next.tables, 1)) }, pulls: { 1: { headSha: 'h1b' } } })
    expect(rowOf(again.tables, 1).state).toBe('merged')
    expect(asked).toEqual(['h1', 'h1b'])
  })
  it('a fix of a bug goes on by itself after a new commit, as before', async () => {
    const { log } = await play({ prs: [1], whole: true, mode: 'each', rows: { 1: { head_sha: 'older' } } })
    expect(calls(log, 'merge')).toHaveLength(1)
  })
  it.each<[string, Partial<Scenario>]>([['with trains', { mode: 'train' }], ['one by one', {}]])('waits while the proven commit cannot be read: %s', async (_what, over) => {
    const { log, tables } = await oneByOne({ ...over, tables: { skill_runs: [{ id: 'fa1', kind: 'upkeep' }] } })
    expect([calls(log, 'merge'), tables.release_trains]).toEqual([[], []])
    expect(rowOf(tables, 1).detail).toBe('Mushi Mushi could not check this upkeep pull request just now. It looks again on its next run.')
  })
})

describe('it waits for the press also when something else wrote on its row in between', () => {
  const SAYS = (sha: string) => `Nobody has sent this upkeep on with its commit ${sha}. Please look at it, then send it on again.`
  const newCommit = async () => rowOf((await play({ prs: [1], upkeep: [1], whole: true, mode: 'each', rows: { 1: { head_sha: 'older' } } })).tables, 1)
  const redTrain = async () => rowOf((await play({ prs: [1], active: [1], upkeep: [1], checks: red })).tables, 1)
  const owner = { project_settings: [{ project_id: 'p1', release_mode: 'each', owner_merges_only: true }] }
  it.each<[string, () => Promise<Record<string, unknown>>, Partial<Scenario> | null, Record<string, unknown>]>([
    ['GitHub did not answer once', newCommit, { deps: { pull: () => Promise.reject(new Error('fetch failed')) } }, { detail: 'Will retry: fetch failed' }],
    ['there was no token once', newCommit, { deps: { token: () => Promise.resolve(null) } }, { detail: 'Mushi Mushi has no GitHub access to this repository.' }],
    ['only the owner merged for a while, after a new commit', newCommit, { tables: owner }, { detail: expect.stringContaining('Only the owner merges') }],
    ['only the owner merged for a while, after a red train', redTrain, { tables: owner }, { detail: expect.stringContaining('Only the owner merges') }],
    // What Remove and Undo leave on the row (their routes: owner-merges-only.test.ts).
    ['it was taken out and put back', newCommit, null, { state: 'queued', detail: 'Put back in the queue.' }],
  ])('%s', async (_what, blocked, between, leaves) => {
    const row = await blocked()
    expect(row).toMatchObject({ state: 'blocked', queued_by: null, head_sha: 'h1' })
    const alone = (rows: Record<string, unknown>, over: Partial<Scenario> = {}) => play({ prs: [1], upkeep: [1], whole: true, mode: 'each', rows: { 1: rows }, ...over })
    const after = between ? rowOf((await alone(row, between)).tables, 1) : { ...row, ...leaves }
    expect(after).toMatchObject({ queued_by: null, ...leaves })
    for (const mode of ['each', 'train'] as const) {
      const next = await alone(after, { mode })
      expect([calls(next.log, 'merge'), next.tables.release_trains]).toEqual([[], []])
      expect(rowOf(next.tables, 1)).toMatchObject({ state: 'blocked', queued_by: null, detail: SAYS('h1') })
      const sent = await alone(pressed(rowOf(next.tables, 1)), { mode })
      expect(calls(sent.log, mode === 'each' ? 'merge' : 'openPr')).toHaveLength(1)
    }
  })
})

describe('an upkeep pull request that conflicts', () => {
  it.each<[string, Scenario]>([
    ['with trains', { prs: [1], pulls: { 1: DIRTY } }],
    ['with trains, sent to an agent before', { prs: [1], pulls: { 1: DIRTY }, rows: { 1: { state: 'resolving' } }, whole: true }],
    ['one by one', { prs: [1], pulls: { 1: DIRTY }, whole: true, mode: 'each' }],
  ])('waits for a person, and no agent starts: %s', async (_what, s) => {
    const { tables, log } = await play({ ...s, upkeep: [1] })
    expect(calls(log, 'createAgent')).toEqual([])
    expect(rowOf(tables, 1)).toMatchObject({ state: 'blocked', detail: 'Merge conflict: no agent works on an upkeep pull request by itself. Resolve it on GitHub, or close it.' })
  })
})

describe('an upkeep pull request that is not good yet', () => {
  const own = (sha: string) => ({ pending: 0, failed: sha === 'h1' ? ['unit'] : [], ran: ['unit'] })
  const RED = 'CI fails on its own commit ("unit"). No agent works on an upkeep pull request by itself. Fix it on GitHub, or close it.'
  it.each<[string, Scenario, string]>([
    ['its own checks are red', { prs: [1, 2], checks: own }, RED],
    ['its own checks are red, one by one', { prs: [1], checks: own, whole: true, mode: 'each' }, RED],
    ['the review found something', { prs: [1, 2], tables: { fix_reviews: [{ fix_attempt_id: 'fa1', verdict: 'fix_first', head_sha: 'h1', status: 'completed', created_at: '2026-10-23T00:00:00Z' }] } }, 'The AI review asked for changes. No agent works on an upkeep pull request by itself. Fix it on GitHub, or close it.'],
  ])('promises no agent: %s', async (_what, s, detail) => {
    const { tables } = await play({ ...s, upkeep: [1] })
    expect(rowOf(tables, 1).detail).toBe(detail)
    const fix = await play(s)
    expect(rowOf(fix.tables, 1).detail).toMatch(/agent/)
    expect(rowOf(fix.tables, 1).detail).not.toMatch(/upkeep/)
  })
})

describe('when the link to the upkeep run cannot be read', () => {
  const error = { code: '57014', message: 'canceling statement due to statement timeout' }
  const UNREAD = 'Mushi Mushi could not check this upkeep pull request just now. It looks again on its next run.'
  it('nobody asks about it in an app without upkeep in the queue, so nothing there can wait for it', async () => {
    const now: Record<string, unknown> = {}
    for (const [name, s] of Object.entries(WITHOUT_UPKEEP)) {
      const { answer, log, asked } = await play({ ...s, broken: { skill_runs: error } })
      now[name] = { answer, log }
      expect(asked, name).not.toContain('skill_runs')
    }
    expect(`${steady(now)}\n`).toBe(readFileSync(BEFORE, 'utf8').replace(/\r\n/g, '\n'))
  })
  it('is asked for twice, and once is enough', async () => {
    const { tables, asked } = await play({ prs: [1, 2], upkeep: [2], broken: { skill_runs: { ...error, times: 1 } } })
    expect(asked.filter((t) => t === 'skill_runs')).toHaveLength(3) // The third asks for the proven commit.
    expect(members(tables.release_trains![0])).toEqual([1, 2])
  })
  it('the fixes ride without it, and its row says why it waits', async () => {
    warned.mockClear()
    const { answer, tables, asked } = await play({ prs: [1, 2], upkeep: [2], broken: { skill_runs: error } })
    expect(answer).toBe('started')
    expect(asked.filter((t) => t === 'skill_runs')).toHaveLength(2)
    expect(members(tables.release_trains![0])).toEqual([1])
    expect(rowOf(tables, 2)).toMatchObject({ state: 'queued', detail: UNREAD })
    expect(warned).toHaveBeenCalledTimes(1)
  })
  it('its row is written with the other notes, so the lease of the tick stays until then', async () => {
    const { log } = await play({ prs: [1, 2], upkeep: [2], pulls: { 1: { draft: true } }, broken: { skill_runs: error } })
    const steps = (log as unknown[][]).map((l) => (l[0] === 'fix_merge_queue' ? `write ${String(l[2])}` : l[0]))
    expect(steps.filter((s) => s === 'write q2')).toHaveLength(1)
    expect(steps.indexOf('write q2')).toBeGreaterThan(steps.indexOf('ready'))
    // Every write to a row ends its lease.
    expect((log as unknown[][]).find((l) => String(l[2]) === 'q2')![3]).toMatchObject({ detail: UNREAD, claimed_until: null })
  })
  it('a row that waits for a person keeps what it says', async () => {
    const waits = { state: 'blocked', head_sha: 'h2', queued_by: null, detail: 'CI failed in a release train with this upkeep in it: "unit". Please send it on again when that is solved.' }
    const { tables } = await play({ prs: [1, 2], upkeep: [2], rows: { 2: waits }, broken: { skill_runs: error } })
    expect(rowOf(tables, 2)).toMatchObject(waits)
  })
  it('a red train still lets the fixes go on without it', async () => {
    const { answer, tables, asked } = await play({ prs: [1, 2, 3], active: [1, 2, 3], upkeep: [3], checks: red, broken: { skill_runs: error } })
    expect(answer).toBe('started')
    expect(asked.filter((t) => t === 'skill_runs').length).toBeGreaterThanOrEqual(2)
    expect(members(tables.release_trains![1])).toEqual([1, 2])
    expect(rowOf(tables, 3)).toMatchObject({ state: 'blocked', train_id: null })
  })
  it('no agent starts on its conflict', async () => {
    for (const [seen, says] of [[null, { state: 'queued', detail: UNREAD }], ['h1', { state: 'blocked', detail: expect.stringMatching(/^Merge conflict: no agent/) }]] as const) {
      const { tables, log } = await play({ prs: [1], pulls: { 1: DIRTY }, whole: true, mode: 'each', upkeep: [1], rows: { 1: { head_sha: seen } }, broken: { skill_runs: error } })
      expect(calls(log, 'createAgent')).toEqual([])
      expect(rowOf(tables, 1)).toMatchObject(says)
    }
  })
})

describe('when the fixes themselves cannot be read', () => {
  const error = { message: 'fetch failed' }
  it('no train is put together, and the rows say so', async () => {
    const { answer, tables, log } = await play({ prs: [1, 2], broken: { fix_attempts: error } })
    expect(answer).toBe('fixes_unread')
    expect(calls(log, 'openPr')).toEqual([])
    for (const n of [1, 2]) expect(rowOf(tables, n)).toMatchObject({ state: 'queued', detail: 'Mushi Mushi could not read this fix just now. It looks again on its next run.' })
  })
  it('no red train is judged, and the train says so', async () => {
    const { answer, tables, log } = await play({ prs: [1, 2], active: [1, 2], checks: red, broken: { fix_attempts: error } })
    expect(answer).toBe('testing')
    expect(calls(log, 'closePr')).toEqual([])
    expect(tables.release_trains![0]).toMatchObject({ state: 'testing', detail: 'CI failed: "unit". Mushi Mushi could not read the fixes in this train just now. It looks again on its next run.' })
  })
  it('a second try is enough', async () => {
    const { answer } = await play({ prs: [1, 2], broken: { fix_attempts: { ...error, times: 1 } } })
    expect(answer).toBe('started')
  })
})
