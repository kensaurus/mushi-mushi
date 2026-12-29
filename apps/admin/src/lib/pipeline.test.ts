/**
 * lib/pipeline.ts: the one-line result of a bulk action, the age label, the
 * queue-merge mapping of skipped fixes, and chunked pipeline actions.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ posts: [] as Array<{ path: string; body: unknown }>, respond: (_p: string): unknown => ({ ok: true }) }))
vi.mock('./supabase', () => ({
  apiFetch: async (path: string, opts: { body?: string } = {}) => {
    state.posts.push({ path, body: opts.body ? JSON.parse(opts.body) : null })
    return state.respond(path)
  },
}))

import { ACTION_META, ageLabel, openerSplit, openerSummary, openerSummaryLine, outcomeSummary, paceRate, pipelinePace, runPipelineAction, type DispatcherStatus, type PipelineStage } from './pipeline'

beforeEach(() => {
  state.posts = []
})

describe('pipeline helpers', () => {
  it('"Mark ready" promises CI only for a repo that skips it on drafts (BL-408)', () => {
    expect(ACTION_META.mark_ready.confirm).toBe('Takes each draft out of draft on GitHub. A repo that skips CI on drafts may run it then.')
  })

  it('outcomeSummary: one message, all done, or the first refusal', () => {
    expect(outcomeSummary([{ id: 'a', ok: true, message: 'Closed.' }])).toBe('Closed.')
    expect(outcomeSummary([{ id: 'a', ok: true, message: 'x' }, { id: 'b', ok: true, message: 'x' }])).toBe('2 done.')
    expect(outcomeSummary([{ id: 'a', ok: true, message: 'x' }, { id: 'b', ok: false, message: 'Not in the merge queue.' }])).toBe('1 done · 1 not: Not in the merge queue.')
    expect(outcomeSummary([{ id: 'b', ok: false, message: 'GitHub refused.' }])).toBe('GitHub refused.')
  })

  it('ageLabel: minutes, hours, then days', () => {
    const now = Date.parse('2026-10-26T12:00:00Z')
    expect(ageLabel('2026-10-26T11:45:00Z', now)).toBe('15 min')
    expect(ageLabel('2026-10-26T02:00:00Z', now)).toBe('10 hours')
    expect(ageLabel('2026-10-23T12:00:00Z', now)).toBe('3 days')
    expect(ageLabel(null, now)).toBe('')
  })

  it('queue_merge maps skipped fixes to their reasons', async () => {
    state.respond = () => ({ ok: true, data: { queued: 1, skipped: [{ fixId: 'b', reason: 'Already merged.' }] } })
    const out = await runPipelineAction('queue_merge', ['a', 'b'])
    expect(state.posts).toEqual([{ path: '/v1/admin/merge-queue', body: { fixIds: ['a', 'b'] } }])
    expect(out).toEqual([
      { id: 'a', ok: true, message: 'Queued to merge.' },
      { id: 'b', ok: false, message: 'Already merged.' },
    ])
  })

  // ADR 0104: What's stuck's "It is fixed: close" keeps how it was fixed with each close.
  it('mark_fixed sends "How was it fixed?" as fixed_how with each close', async () => {
    state.respond = () => ({ ok: true, data: {} })
    await runPipelineAction('mark_fixed', ['f1', 'f2'], 'fixed in #1479', ['r1', 'r2'])
    expect(state.posts).toEqual([
      { path: '/v1/admin/reports/r1', body: { status: 'fixed', fixed_how: 'fixed in #1479' } },
      { path: '/v1/admin/reports/r2', body: { status: 'fixed', fixed_how: 'fixed in #1479' } },
    ])
    state.posts = []
    await runPipelineAction('mark_fixed', ['f1'], undefined, ['r1'])
    expect(state.posts).toEqual([{ path: '/v1/admin/reports/r1', body: { status: 'fixed' } }])
  })

  it('Close PR sends commentOnPr only when it was ticked, and only for Close', async () => {
    state.respond = () => ({ ok: true, data: { results: [] } })
    await runPipelineAction('close', ['f1'], 'Folded into #1392')
    await runPipelineAction('close', ['f1'], 'Folded into #1392', [], undefined, { commentOnPr: true })
    await runPipelineAction('remove', ['f1'], 'Not needed', [], undefined, { commentOnPr: true })
    const bodies = state.posts.map((p) => p.body as Record<string, unknown>)
    expect(bodies[0]).not.toHaveProperty('commentOnPr')
    expect(bodies[1]).toMatchObject({ action: 'close', commentOnPr: true })
    expect(bodies[2]).not.toHaveProperty('commentOnPr')
    state.respond = () => ({ ok: true })
  })

  // R4-2: closing records who decided; "Verify it's you" runs once per request of 10, right before it.
  it('Close PR asks for a check per request, sends the proof when verified, and says when a close did not count', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => `f${i}`)
    let n = 0
    state.respond = () => {
      n++
      const chunk = n === 1 ? ids.slice(0, 10) : ids.slice(10)
      return { ok: true, data: { results: chunk.map((id) => ({ id, ok: true, message: 'Closed.' })), decidedBy: n === 1 ? 'person_verified' : 'console_unverified' } }
    }
    const asked: string[][] = []
    const prove = vi.fn(async (chunk: string[]) => {
      asked.push(chunk)
      return asked.length === 1 ? ('verified' as const) : ('unverified' as const)
    })
    const out = await runPipelineAction('close', ids, 'Superseded', [], undefined, { prove })
    expect(asked).toEqual([ids.slice(0, 10), ids.slice(10)])
    const bodies = state.posts.map((p) => p.body as Record<string, unknown>)
    expect(bodies[0]).toMatchObject({ action: 'close', personProof: true })
    expect(bodies[1]).not.toHaveProperty('personProof')
    expect(out[0]!.message).toBe('Closed.')
    expect(out[11]!.message).toBe('Closed. Not counted as yours: you did not verify.')
    state.respond = () => ({ ok: true })
  })

  it('Close PR sends nothing more once the person cancels the check, and other actions never ask', async () => {
    state.respond = () => ({ ok: true, data: { results: [] } })
    const out = await runPipelineAction('close', ['f1', 'f2'], 'Superseded', [], undefined, { prove: async () => 'cancelled' })
    expect(state.posts).toEqual([])
    expect(out).toEqual([
      { id: 'f1', ok: false, message: 'Not done: you cancelled.' },
      { id: 'f2', ok: false, message: 'Not done: you cancelled.' },
    ])
    const prove = vi.fn(async () => 'verified' as const)
    await runPipelineAction('remove', ['f1'], 'Not needed', [], undefined, { prove })
    expect(prove).not.toHaveBeenCalled()
    expect(state.posts[0]!.body).not.toHaveProperty('personProof')
    state.respond = () => ({ ok: true })
  })

  it('Close PR sends "Folded into" when it was given, and only for Close', async () => {
    state.respond = () => ({ ok: true, data: { results: [] } })
    await runPipelineAction('close', ['f1'], 'Folded into the batch', [], undefined, { foldedInto: ' #1392 ' })
    await runPipelineAction('close', ['f1'], 'Superseded', [], undefined, { foldedInto: '  ' })
    await runPipelineAction('remove', ['f1'], 'Not needed', [], undefined, { foldedInto: '#1392' })
    const bodies = state.posts.map((p) => p.body as Record<string, unknown>)
    expect(bodies[0]).toMatchObject({ action: 'close', foldedInto: '#1392' })
    expect(bodies[1]).not.toHaveProperty('foldedInto')
    expect(bodies[2]).not.toHaveProperty('foldedInto')
    state.respond = () => ({ ok: true })
  })

  // Live walk 2026-12-05: the close picker had no place to say why; a second team note did.
  it('dismiss sends "Anything to add?" as closed_note with each close', async () => {
    state.respond = () => ({ ok: true, data: {} })
    await runPipelineAction('dismiss', ['f1', 'f2'], 'wont_fix', ['r1', 'r2'], '  out of scope this year ')
    expect(state.posts).toEqual([
      { path: '/v1/admin/reports/r1', body: { status: 'dismissed', via: 'bulk', closed_reason: 'wont_fix', closed_note: 'out of scope this year' } },
      { path: '/v1/admin/reports/r2', body: { status: 'dismissed', via: 'bulk', closed_reason: 'wont_fix', closed_note: 'out of scope this year' } },
    ])
    state.posts = []
    await runPipelineAction('dismiss', ['f1'], undefined, ['r1'], '   ')
    expect(state.posts).toEqual([{ path: '/v1/admin/reports/r1', body: { status: 'dismissed', via: 'person' } }])
  })

  it('pipeline actions go in chunks of 10 and a failed request marks each PR', async () => {
    state.respond = () => ({ ok: false, error: { code: 'X', message: 'Server down.' } })
    const ids = Array.from({ length: 30 }, (_, i) => `f${i}`)
    const out = await runPipelineAction('update_branch', ids)
    expect(state.posts.map((p) => (p.body as { fixIds: string[] }).fixIds.length)).toEqual([10, 10, 10])
    expect(out).toHaveLength(30)
    expect(out.every((r) => !r.ok && r.message === 'Server down.')).toBe(true)
  })

  // Console walk r8 (2026-12-11, #5): "Who opens fixes: server 0 · local 0" beside "Merged, 7 d 19".
  it('openerSummaryLine names its unit (apps) and window (24 h)', () => {
    expect(openerSummaryLine({ server: 0, local: 0, nobody: 1, total: 1 }, false)).toBe('Apps that opened a fix, last 24 hours: server 0 apps · your computer 0 apps (of 1)')
    expect(openerSummaryLine({ server: 1, local: 2, nobody: 1, total: 4 }, true)).toBe('Apps that opened a fix, last 24 hours: server 1 app · your computer 2 apps · none 1 app (of 4)')
  })

  it('openerSummary counts apps by who opened a fix in 24 h', () => {
    const d = (server: number, local: number) =>
      ({ server: { dispatches24h: server }, local: { runs24h: local } }) as unknown as DispatcherStatus
    expect(openerSummary([d(0, 3), d(2, 0), d(0, 0), d(1, 1)])).toEqual({ server: 2, local: 2, nobody: 1, total: 4 })
    // The stacked bar's parts add up to the apps (owner's walkthrough, 2026-11-17).
    expect(openerSplit([d(0, 3), d(2, 0), d(0, 0), d(1, 1)])).toEqual({ serverOnly: 1, localOnly: 1, both: 1, nobody: 1 })
  })
})

describe('pipelinePace (2026-11-16: "what I can estimate")', () => {
  const stage = (id: string, count: number) => ({ id, label: id, count, stuck: 0, oldestAt: null, groups: [] }) as unknown as PipelineStage
  const disp = (name: string, local: number, server: number, autofixOn = true) =>
    ({ name, autofixOn, local: { runs24h: local }, server: { dispatches24h: server } }) as unknown as DispatcherStatus
  it('turns the merge rate into how long the waiting bugs take, and says who started fixes', () => {
    const line = pipelinePace([stage('triaged', 834), stage('merged', 13), stage('deployed', 2)], [disp('glot.it', 6, 0), disp('tsumagoi', 0, 0), disp('yen-yen', 0, 0)])
    expect(line).toBe(
      'Pace: 15 fixes merged in the last 7 days (about 2 a day). 834 bugs wait for a fix, about 13 months of work at this pace. Fixes started in the last 24 hours: 6, all by your own worker. None for tsumagoi and yen-yen.',
    )
  })
  it('says plainly when nothing merges or nothing waits', () => {
    expect(pipelinePace([stage('triaged', 3)], [])).toBe('Pace: no fix merged in the last 7 days, while 3 bugs wait for a fix.')
    expect(pipelinePace([stage('merged', 1)], null)).toBe('Pace: 1 fix merged in the last 7 days (about one every 7 days). No bug is waiting for a fix.')
    expect(pipelinePace([], null)).toBeNull()
  })
  it('never says "one every 1 days" or "1 days" (live walk 2026-12-01, N9)', () => {
    expect(paceRate(5 / 7)).toBe('about one a day')
    expect(paceRate(1 / 7)).toBe('about one every 7 days')
    expect(paceRate(2)).toBe('about 2 a day')
    expect(pipelinePace([stage('triaged', 1), stage('merged', 5)], null)).toBe(
      'Pace: 5 fixes merged in the last 7 days (about one a day). 1 bug waits for a fix, about 1 day of work at this pace.',
    )
  })
})
