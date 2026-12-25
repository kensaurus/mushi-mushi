import { describe, expect, it } from 'vitest'
import { groupName, groupPlaces, groupSeverity, groupsHeadline, groupStates, mainOpenReport, readGroups, whyTogether, type BugGroup, type GroupReport } from './bugGroups'

let n = 0
const report = (over: Partial<GroupReport> = {}): GroupReport => ({
  id: `r${(n += 1)}`, title: null, summary: 'The save button does nothing', severity: 'medium', status: 'fixed', created_at: '2026-12-02T00:00:00Z',
  closed_reason: null, state: 'fixed', came_back: false, part: null, page: null, ...over,
})
const group = (reports: GroupReport[], over: Partial<BugGroup> = {}): BugGroup =>
  readGroups({ groups: [{ id: 'g', project_id: 'app', canonical_report_id: null, can_merge: true, reports, ...over }] })[0]!

describe('readGroups', () => {
  it('counts for itself when the server is one release behind', () => {
    const [g] = readGroups({ groups: [{ id: 'g', project_id: 'app', reports: [{ id: 'a', status: 'fixed' }, { id: 'b', status: 'classified' }, { id: 'c', status: 'in_progress' }] }] })
    expect(g).toMatchObject({ members: 3, open: 1, fixing: 1, fixed: 1, came_back: 0, can_merge: false })
  })

  it('leaves out a group of one, and puts what is open first', () => {
    const answer = {
      groups: [
        { id: 'one', project_id: 'app', reports: [{ id: 'a', status: 'classified' }] },
        { id: 'closed', project_id: 'app', reports: ['b', 'c', 'd'].map((id) => ({ id, status: 'fixed' })) },
        { id: 'open', project_id: 'app', reports: [{ id: 'e', status: 'fixed' }, { id: 'f', status: 'classified' }] },
      ],
    }
    expect(readGroups(answer).map((g) => g.id)).toEqual(['open', 'closed'])
    expect(readGroups(null)).toEqual([])
  })

  it('counts what came back from the reports when the server sends no number', () => {
    expect(group([report({ came_back: true }), report()]).came_back).toBe(1)
  })
})

describe('what a group is called', () => {
  it('its main report leads', () => {
    const main = report({ summary: 'Saving loses the draft' })
    expect(groupName(group([report(), main], { canonical_report_id: main.id })).name).toBe('Saving loses the draft')
  })

  it("an error's own text gives way to the plain half beside it", () => {
    const g = group([report({ summary: "TypeError: Cannot read properties of undefined (reading 'id') — The profile page opens empty" }), report()])
    expect(groupName(g)).toEqual({ name: 'The profile page opens empty', raw: expect.stringContaining('TypeError') })
  })

  it('without any text it still has a name', () => {
    const none = [report({ summary: null }), report({ summary: null })]
    expect(groupName(group(none, { title: 'Group: Checkout' })).name).toBe('Checkout')
    expect(groupName(group(none)).name).toBe('Reports without a name')
  })
})

describe('where a group stands', () => {
  it('says "live" until every fix is confirmed (ADR 0139)', () => {
    expect(groupStates(group([report(), report({ status: 'verified' })])).map((s) => s.words)).toEqual(['2 live'])
    expect(groupStates(group([report({ status: 'verified' }), report({ status: 'verified' })])).map((s) => s.words)).toEqual(['2 confirmed'])
  })

  it('names the worst severity of what is open, not of what is closed', () => {
    const g = group([report({ severity: 'critical' }), report({ severity: 'low', status: 'classified', state: 'open' })])
    expect(groupSeverity(g)).toBe('low')
  })

  it('offers the main report while it is open, else the newest open one', () => {
    const old = report({ status: 'classified', state: 'open', created_at: '2026-12-01T00:00:00Z' })
    const recent = report({ status: 'classified', state: 'open', created_at: '2026-12-09T00:00:00Z' })
    expect(mainOpenReport(group([old, recent], { canonical_report_id: old.id }))?.id).toBe(old.id)
    expect(mainOpenReport(group([old, recent]))?.id).toBe(recent.id)
    expect(mainOpenReport(group([report(), report()]))).toBeNull()
  })

  it('sums it up in one line', () => {
    const open = group([report({ status: 'classified', state: 'open' }), report()])
    const closed = group([report(), report()])
    expect(groupsHeadline([open, closed])).toBe('1 of 2 groups has something open.')
    expect(groupsHeadline([closed, closed])).toBe('Nothing open. All 2 groups are closed.')
    expect(groupsHeadline([closed])).toBe('Nothing open. The one group is closed.')
  })
})

describe('why the reports are together', () => {
  it('never claims one cause that nothing checked', () => {
    expect(whyTogether(group([report(), report()]))).toBe('These 2 reports read alike. Nothing has checked that they have one cause.')
  })

  it('says when some were closed as the same bug', () => {
    expect(whyTogether(group([report({ closed_reason: 'duplicate' }), report()]))).toBe('These 2 reports read alike. 1 was closed as the same bug.')
  })

  it('warns when they name many places', () => {
    const g = group(['/a', '/b', '/c'].map((page) => report({ page })))
    expect(whyTogether(g)).toContain('They name 3 different places, so they may be separate bugs.')
  })
})

it('lists each place once, the most named first', () => {
  const places = groupPlaces([report({ part: 'Editor', page: '/a' }), report({ page: '/a' }), report({ page: '/b' })])
  expect(places).toEqual([{ kind: 'page', name: '/a', reports: 2 }, { kind: 'page', name: '/b', reports: 1 }, { kind: 'part', name: 'Editor', reports: 1 }])
})
