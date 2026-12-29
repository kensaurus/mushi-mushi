/**
 * FILE: apps/admin/src/lib/stuckCauses.test.ts
 * PURPOSE: "What's stuck" (live walk 2026-12-01): each stuck group is one cause
 *          in plain words with ONE action that clears it; the action runs only
 *          what the server offers that group, says how many of the count it
 *          covers, and falls back when you have no worker for the app; every
 *          Stuck N links to it; the pace never counts reports Mushi gave up on.
 */

import { describe, expect, it } from 'vitest'
import { pipelinePaceFigures, type PipelineGroup, type PipelineItem, type PipelineStage } from './pipeline'
import { doneVerb, panelButtonGroupIds, startGroup, stuckCauses } from './stuckCauses'
import { stuckViewHref } from './stuckView'

const item = (id: string, over: Partial<PipelineItem> = {}): PipelineItem => ({
  id,
  projectId: 'p1',
  reportId: id,
  title: id,
  repo: null,
  prNumber: null,
  prUrl: null,
  queueId: null,
  since: '2026-10-20T00:00:00Z',
  lastError: null,
  lastEventAt: null,
  lastEventLabel: null,
  failingChecks: [],
  review: null,
  queueDetail: null,
  blocked: {},
  ...over,
})

const group = (over: Partial<PipelineGroup>): PipelineGroup => ({
  id: 'g',
  stage: 'triaged',
  tone: 'stuck',
  label: 'g',
  count: 1,
  oldestAt: '2026-10-20T00:00:00Z',
  actions: [],
  settings: null,
  items: [],
  ...over,
})

const stage = (id: PipelineStage['id'], groups: PipelineGroup[]): PipelineStage => ({ id, label: id, count: groups.reduce((n, g) => n + g.count, 0), stuck: groups.filter((g) => g.tone === 'stuck').reduce((n, g) => n + g.count, 0), oldestAt: null, groups })

const names = new Map([
  ['p1', 'glot.it'],
  ['p2', 'yen-yen'],
])

describe('stuckCauses', () => {
  it('says each cause in plain words, biggest first, with one action and its exact count', () => {
    const parked = group({ id: 'parked_after_tries', count: 180, actions: ['expire', 'dismiss'], items: Array.from({ length: 100 }, (_, i) => item(`r${i}`)) })
    const fixed = group({ id: 'agent_said_fixed', stage: 'pr', count: 31, actions: ['mark_fixed', 'dismiss'], items: Array.from({ length: 31 }, (_, i) => item(`f${i}`)) })
    const causes = stuckCauses([stage('triaged', [parked]), stage('pr', [fixed])], names, new Set())
    expect(causes.map((c) => c.groupId)).toEqual(['parked_after_tries', 'agent_said_fixed'])
    const [p, f] = causes
    expect(p!.title).toBe('Mushi Mushi tried 3 fixes on each, closed them and stopped')
    expect(p!.label).toBe('Set them aside (100 of 180, oldest first)')
    expect(p!.confirm).toContain('Set 100 reports aside as stale')
    expect(p!.confirm).toContain('Undo puts them back')
    expect(p!.confirm).toContain('The other 80 stay listed')
    expect(p!.undoable).toBe(true)
    expect(f!.label).toBe('It is fixed: close (31)')
    expect(f!.confirm).toContain('tell each reporter')
    expect(f!.undoable).toBe(false)
    expect(doneVerb(p!.action)).toBe('set aside')
  })

  // 2026-12-30: one press had set people's reports aside with our own checks' findings.
  it("sets aside only what no person wrote, and says how many people's reports stay", () => {
    const blocked = { expire: 'A person wrote this: answer it, or close it with a reason.' }
    const cause = (mine: number, people: number, count = mine + people) =>
      stuckCauses([stage('triaged', [group({ id: 'parked_after_tries', count, actions: ['expire', 'dismiss'], items: [...Array.from({ length: people }, (_, i) => item(`p${i}`, { blocked })), ...Array.from({ length: mine }, (_, i) => item(`r${i}`))] })])], names, new Set())[0]!
    const c = cause(12, 3)
    expect(c.label).toBe('Set them aside (12)')
    expect(c.action).toMatchObject({ kind: 'pipeline', action: 'expire', ids: Array.from({ length: 12 }, (_, i) => `r${i}`) })
    expect(c.confirm).toContain('Set 12 reports aside')
    expect(c.confirm).toContain('3 reports were written by people and stay: answer them, or close each with a reason.')
    expect(c.confirm).not.toContain('run it again')
    expect(cause(99, 1, 180).confirm).toMatch(/1 report was written by a person and stays: answer it, or close it with a reason\. The other 80 stay listed/)
    // Only people's reports: no button that sets aside, each one is decided.
    expect(cause(0, 3)).toMatchObject({ action: { kind: 'open' }, label: 'Decide each one' })
  })

  it('a run stopped for a reason outside the code is sent to your worker, per app, and names the failed check', () => {
    const hook = group({
      id: 'stopped_repo_check',
      count: 3,
      actions: ['expire', 'dismiss'],
      items: [
        item('a', { failingChecks: ['readme-counts'] }),
        item('b', { failingChecks: ['readme-counts', 'lint'] }),
        item('c', { projectId: 'p2', failingChecks: ['readme-counts'] }),
      ],
    })
    const [c] = stuckCauses([stage('triaged', [hook])], names, new Set(['p1']))
    expect(c!.title).toBe("A check in your repo stopped the fix's commit")
    expect(c!.hint).toBe('The check that failed: readme-counts, lint. Once that check passes on your main branch, send them again.')
    expect(c!.action).toEqual({ kind: 'worker', items: [{ reportId: 'a', projectId: 'p1' }, { reportId: 'b', projectId: 'p1' }], noWorkerApps: ['yen-yen'] })
    expect(c!.label).toBe('Send to my worker (2 of 3, oldest first)')
    expect(c!.confirm).toContain('yen-yen has no worker')
    expect(c!.apps.map((a) => [a.name, a.count])).toEqual([
      ['glot.it', 2],
      ['yen-yen', 1],
    ])
  })

  it('with no worker for the app it offers Expire, and a decision per item opens the list', () => {
    const usage = group({ id: 'stopped_agent_usage', count: 1, actions: ['expire', 'dismiss'], items: [item('u')] })
    const person = group({ id: 'agent_failed_person', stage: 'pr', count: 2, actions: ['dismiss'], items: [item('x'), item('y')] })
    const causes = stuckCauses([stage('triaged', [usage]), stage('pr', [person])], names, new Set())
    // Biggest first: the decision group (2) leads.
    expect(causes.map((c) => c.groupId)).toEqual(['agent_failed_person', 'stopped_agent_usage'])
    const [p, u] = causes
    expect(u!.action).toMatchObject({ kind: 'pipeline', action: 'expire', ids: ['u'] })
    expect(p!.action).toEqual({ kind: 'open' })
    expect(p!.label).toBe('Decide each one')
  })

  it('never offers an action the server does not offer the group', () => {
    // An agent error with no worker: the group offers only "Not a code bug", which closes reports; it stays a decision.
    const failed = group({ id: 'agent_failed', stage: 'pr', count: 1, actions: ['dismiss'], items: [item('z')] })
    const [c] = stuckCauses([stage('pr', [failed])], names, new Set())
    expect(c!.action).toEqual({ kind: 'open' })
  })

  it('a PR group with no words of its own keeps its label and points to its button below (one button, one count)', () => {
    const red = group({ id: 'ci_red', stage: 'ci', label: '4 PRs: their own tests fail', count: 4, actions: ['ci_repair', 'rerun_ci', 'close'], items: [item('p', { prUrl: 'https://github.com/o/r/pull/1' })] })
    const causes = stuckCauses([stage('ci', [red])], names, new Set())
    expect(causes[0]!.title).toBe('Their own tests fail')
    expect(causes[0]!.action).toEqual({ kind: 'below' })
    expect(causes[0]!.label).toBe('Send to CI repair: see below')
    // The list keeps that button; it drops only the buttons the panel shows itself.
    expect([...panelButtonGroupIds(causes, new Set())]).toEqual([])
  })

  it('the panel owns its button unless Start here already runs that group', () => {
    const fixed = group({ id: 'agent_said_fixed', stage: 'pr', count: 1, actions: ['mark_fixed', 'dismiss'], items: [item('f')] })
    const causes = stuckCauses([stage('pr', [fixed])], names, new Set())
    expect([...panelButtonGroupIds(causes, new Set())]).toEqual(['agent_said_fixed'])
    expect([...panelButtonGroupIds(causes, new Set(['agent_said_fixed']))]).toEqual([])
  })

  it('moving groups are not stuck; what an expiry set aside is listed last, apart, with "Put them back"', () => {
    const expired = group({ id: 'expired', tone: 'done', count: 2, actions: ['unexpire'], items: [item('x1'), item('x2')] })
    const moving = group({ id: 'no_fix', tone: 'moving', count: 2 })
    const causes = stuckCauses([stage('triaged', [expired, moving])], names, new Set())
    expect(causes.map((c) => [c.groupId, c.setAside])).toEqual([['expired', true]])
    expect(causes[0]!.action).toMatchObject({ kind: 'pipeline', action: 'unexpire', ids: ['x1', 'x2'] })
    expect(causes[0]!.label).toBe('Put them back (2)')
    expect(stuckCauses([stage('triaged', [moving])], names, new Set())).toEqual([])
  })
})

describe('revert PRs', () => {
  it('"Close them" says the fix stays on main, the branches are kept, and Undo reopens', () => {
    const rv = group({ id: 'revert_open', stage: 'merged', count: 7, actions: ['close_revert'], items: Array.from({ length: 7 }, (_, i) => item(`v${i}`, { prUrl: `https://github.com/o/r/pull/${900 + i}` })) })
    const [c] = stuckCauses([stage('merged', [rv])], names, new Set())
    expect(c!.title).toBe('Mushi Mushi opened a revert and nobody acted')
    expect(c!.label).toBe('Close them (7)')
    expect(c!.confirm).toBe('Close 7 revert pull requests on GitHub without merging. The fixes they would undo stay on your main branch. The revert branches are kept. Undo reopens them.')
    expect(c!.undoable).toBe(true)
    expect(doneVerb(c!.action)).toBe('closed')
  })

  it('a revert Mushi held for a person is its own cause: Keep the fix, also for a fix with no PR, with Undo', () => {
    const held = group({ id: 'revert_held', stage: 'merged', count: 2, actions: ['keep_fix'], items: [item('h1', { lastError: 'CI failed (deps-alerts). Not reverted: Deps-alerts was already failing before the merge (abc1234).' }), item('h2', { prUrl: null })] })
    const [c] = stuckCauses([stage('merged', [held])], names, new Set())
    expect(c!.title).toBe('Mushi Mushi held a revert: a person decides')
    expect(c!.action).toMatchObject({ kind: 'pipeline', action: 'keep_fix', ids: ['h1', 'h2'] })
    expect(c!.label).toBe('Keep the fix (2)')
    expect(c!.confirm).toMatch(/^Keep 2 fixes: Mushi Mushi does not revert them\. Read each reason first/)
    expect(c!.undoable).toBe(true)
    expect(doneVerb(c!.action)).toBe('kept')
    expect(c!.hint).toMatch(/security fix\. Revert by hand only if the fix caused it\./)
    expect(c!.hint).toMatch(/it shipped inside a batch with other changes/)
  })
})

describe('stuckViewHref', () => {
  it('opens "What\'s stuck" for one app or every app, at its canonical address (r8 #48: the /pipeline redirect dropped the anchor)', () => {
    expect(stuckViewHref('p 1')).toBe('/fixes?view=pipeline&project=p%201#whats-stuck')
    expect(stuckViewHref(null)).toBe('/fixes?view=pipeline#whats-stuck')
  })
})

describe('Start here (lead, on the owner\'s delegation, 2026-12-10)', () => {
  // The fixture's numbers (fixes@pipeline): refused intake 4, failing CI 2, the backlog 23.
  const intake = group({ id: 'intake_rejected', stage: 'reported', label: 'The server refused 4 reports in 7 days', count: 4, oldestAt: null, actions: [], items: [item('intake:p1', { reportId: null })] })
  const red = group({ id: 'ci_red', stage: 'ci', label: '2 PRs: their own tests fail', count: 2, actions: ['ci_repair'], items: [item('c1', { reportId: null, prUrl: 'https://example.test/pr/1' }), item('c2', { reportId: null, prUrl: 'https://example.test/pr/2' })] })
  const backlog = group({ id: 'no_fix_old', stage: 'triaged', count: 23, actions: ['expire'], items: [item('b1')] })
  const stages = [stage('reported', [intake]), stage('ci', [red]), stage('triaged', [backlog])]

  it('a group with no step here links where it is fixed and is not actionable', () => {
    const c = stuckCauses(stages, names, new Set()).find((x) => x.groupId === 'intake_rejected')!
    expect(c.action).toEqual({ kind: 'link', to: '/connect#connect-sdk-health' })
    expect(c.label).toBe('Check SDK health')
    expect(c.actionable).toBe(false)
  })

  it('bugs nobody tried to fix are decided one by one, not all set aside with the first button', () => {
    // Walk of 2026-12-27: with no worker, "Start here" offered to put 23 untouched bugs away.
    const c = stuckCauses([stage('triaged', [backlog])], names, new Set()).find((x) => x.groupId === 'no_fix_old')!
    expect([c.action.kind, c.label]).toEqual(['open', 'Decide each one'])
  })

  it('never lands on a group with no action, even the bigger one; failed work before the backlog', () => {
    const causes = stuckCauses(stages, names, new Set())
    expect(startGroup(stages.flatMap((s) => s.groups), causes, (g) => g.stage === 'triaged')?.id).toBe('ci_red')
  })

  it('then the most items, then the longest wait', () => {
    const older = group({ id: 'ci_red_old', stage: 'ci', count: 2, oldestAt: '2026-09-01T00:00:00Z', actions: ['ci_repair'], items: [item('d1', { reportId: null, prUrl: 'https://example.test/pr/3' })] })
    const all = [stage('reported', [intake]), stage('ci', [red, older])]
    expect(startGroup(all.flatMap((s) => s.groups), stuckCauses(all, names, new Set()), (g) => g.stage === 'triaged')?.id).toBe('ci_red_old')
  })

  it('no stuck group with a step: no Start here', () => {
    const only = [stage('reported', [intake])]
    expect(startGroup(only.flatMap((s) => s.groups), stuckCauses(only, names, new Set()), () => false)).toBeNull()
  })
})

describe('pace', () => {
  it('"Backlog clears in" never counts reports Mushi stopped trying on', () => {
    const merged = group({ id: 'merged', stage: 'merged', tone: 'done', count: 7 })
    const parked = group({ id: 'parked_after_tries', count: 180 })
    const waiting = group({ id: 'no_fix_old', count: 14 })
    const figures = pipelinePaceFigures([stage('triaged', [parked, waiting]), stage('merged', [merged])], null)!
    expect(figures.waiting).toBe(194)
    // 14 fixable at one a day.
    expect(figures.clears).toBe('2 weeks')
  })
})
