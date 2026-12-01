import { describe, expect, it } from 'vitest'
import { bugQuestions, fixFirstGroups, fixFirstOrder, machineFindingLabel, peopleHit } from './fixFirst'

// Live walk 2026-12-01 (W5): code-audit findings read "High · 4 people" and topped "Fix first".
describe('machine findings in Fix first', () => {
  const base = { status: 'classified', created_at: '2026-10-20T00:00:00Z' }
  const audit = { ...base, id: 'audit', severity: 'critical', unique_users: 4, source: 'widget', environment: { platform: 'audit' } }
  const check = { ...base, id: 'check', severity: 'high', dedup_count: 3, source: 'site_watch' }
  const guess = { ...base, id: 'guess', severity: 'high', unique_users: 2, source: 'sentry', lane: 'signal' }
  const person = { ...base, id: 'person', severity: 'low', unique_users: 1, source: 'widget' }
  const sentry = { ...base, id: 'sentry', severity: 'medium', unique_users: 9, source: 'sentry' }

  it('a check, an audit finding or a guess reached nobody', () => {
    expect(peopleHit(audit)).toBe(0)
    expect(peopleHit(check)).toBe(0)
    expect(peopleHit(guess)).toBe(0)
    expect(peopleHit(person)).toBe(1)
    expect(peopleHit(sentry)).toBe(9)
  })

  it('bugs people ran into come first, however severe the machine findings are', () => {
    expect(fixFirstOrder([audit, check, guess, person, sentry], 10).map((r) => r.id)).toEqual(['sentry', 'person', 'audit', 'check', 'guess'])
  })

  it('says "Found by a check" instead of a head count', () => {
    expect(machineFindingLabel(audit)).toBe('Found by a check')
    expect(machineFindingLabel({ source: 'cloudwatch' })).toBe('Found by an alarm')
    expect(machineFindingLabel(person)).toBeNull()
  })
})

const r = (id: string, severity: string | null, users = 1, created_at = '2026-10-20T00:00:00Z', status = 'classified') => ({
  id,
  severity,
  unique_users: users,
  created_at,
  status,
})

describe('fixFirstOrder', () => {
  it('puts the worst severity first, then the bug that reached more people', () => {
    const order = fixFirstOrder([r('low-many', 'low', 40), r('high-one', 'high', 1), r('critical', 'critical', 1), r('high-ten', 'high', 10)])
    expect(order.map((x) => x.id)).toEqual(['critical', 'high-ten', 'high-one', 'low-many'])
  })

  // Fresh-eyes sweep 2026-11-18: Mediums that reached 12 and 9 people sat above two Criticals.
  it('never puts a medium above a critical, however many people it reached', () => {
    const order = fixFirstOrder([r('med-12', 'medium', 12), r('med-9', 'medium', 9), r('crit-1', 'critical', 1), r('crit-1b', 'critical', 1, '2026-10-01T00:00:00Z')])
    expect(order.map((x) => x.id)).toEqual(['crit-1', 'crit-1b', 'med-12', 'med-9'])
  })

  it('shows one row per duplicate group, the best of it', () => {
    const g = (id: string, users: number) => ({ ...r(id, 'high', users), report_group_id: 'grp-timeout' })
    const order = fixFirstOrder([g('dup-1', 5), g('dup-2', 5), g('dup-3', 2), r('other', 'medium', 1)])
    expect(order.map((x) => x.id)).toEqual(['dup-1', 'other'])
  })

  it('leaves out reports whose fix is already on the way', () => {
    expect(fixFirstOrder([r('a', 'critical', 5, undefined, 'fixing'), r('b', 'low')]).map((x) => x.id)).toEqual(['b'])
  })

  it('breaks a tie with the newest report, and caps the list', () => {
    const order = fixFirstOrder(
      [r('old', 'medium', 1, '2026-10-01T00:00:00Z'), r('new', 'medium', 1, '2026-10-25T00:00:00Z'), ...Array.from({ length: 8 }, (_, i) => r(`x${i}`, 'low'))],
      3,
    )
    expect(order.map((x) => x.id)).toEqual(['new', 'old', 'x0'])
  })

  it('counts at least one person, and duplicates when users are unknown', () => {
    expect(peopleHit({})).toBe(1)
    expect(peopleHit({ dedup_count: 4 })).toBe(4)
  })
})

describe('fixFirstGroups', () => {
  // Fresh-eyes sweep 2026-11-18: one "next 16.4.2" hole from three apps was three identical rows.
  it('makes one row per title, counting the apps it is in', () => {
    const hole = (id: string, project_id: string, sev: string) => ({ ...r(id, sev), project_id, title: 'Known security hole in next 16.4.2: upgrade to 16.4.5' })
    const groups = fixFirstGroups([hole('a', 'glot', 'medium'), hole('b', 'mushi', 'high'), hole('c', 'yen', 'high'), { ...r('d', 'low'), project_id: 'glot', title: 'Footer link' }])
    expect(groups.map((g) => [g.lead.id, g.members.length, g.apps])).toEqual([
      ['b', 3, 3],
      ['d', 1, 1],
    ])
  })
})

describe('bugQuestions', () => {
  it('asks about the top open bugs by title, worst first', () => {
    const qs = bugQuestions([
      { ...r('a', 'low'), title: 'Footer link is grey' },
      { ...r('b', 'critical'), title: 'Checkout total shows NaN' },
      { ...r('c', 'high'), title: null, summary: 'Lesson rail crashes' },
    ])
    expect(qs).toEqual([
      'Where in the code does "Checkout total shows NaN" come from?',
      'Where in the code does "Lesson rail crashes" come from?',
      'Where in the code does "Footer link is grey" come from?',
    ])
  })

  // Three reports with one title made three identical chips and a React duplicate-key error on Code map (2026-10-28).
  it('asks about a shared title once and fills up with the next bug', () => {
    const qs = bugQuestions([
      { ...r('a', 'high'), title: 'DbError: canceling statement' },
      { ...r('b', 'high'), title: 'DbError: canceling statement' },
      { ...r('c', 'high'), title: 'DbError: canceling statement' },
      { ...r('d', 'low'), title: 'Footer link is grey' },
    ])
    expect(qs).toEqual([
      'Where in the code does "DbError: canceling statement" come from?',
      'Where in the code does "Footer link is grey" come from?',
    ])
  })
})

// Re-check 2026-12-01 night (R2): Fix first #5 was BL-116, a backlog item, shown as "1 person".
describe('a backlog item in Fix first', () => {
  const bl = { id: 'bl', status: 'classified', severity: 'medium', created_at: '2026-10-20T00:00:00Z', unique_users: 1, source: 'widget', environment: { platform: 'repo' } }
  it('reached nobody, says where it came from, and ranks after bugs people ran into', () => {
    expect(peopleHit(bl)).toBe(0)
    expect(machineFindingLabel(bl)).toBe('From the backlog')
    const person = { id: 'p', status: 'classified', severity: 'low', created_at: '2026-10-01T00:00:00Z', source: 'widget', environment: { platform: 'web' } }
    expect(fixFirstOrder([bl, person]).map((r) => r.id)).toEqual(['p', 'bl'])
  })
})
