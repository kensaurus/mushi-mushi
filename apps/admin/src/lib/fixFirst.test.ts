import { describe, expect, it } from 'vitest'
import { bugQuestions, compareFixFirst, fixFirstGroups, fixFirstOrder, fixGate, fixGateReason, machineFindingLabel, peopleHit } from './fixFirst'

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
  // ADR 0139 §5 (owner review 2026-12-09, P1-6) replaced "worst severity first" (fresh-eyes sweep
  // 2026-11-18): within a gate, people reached lead; severity is shown beside the row and breaks ties.
  it('within one gate, the bug that reached more people first; severity only breaks a tie', () => {
    const order = fixFirstOrder([r('low-many', 'low', 40), r('high-one', 'high', 1), r('critical', 'critical', 1), r('high-ten', 'high', 10)])
    expect(order.map((x) => x.id)).toEqual(['low-many', 'high-ten', 'critical', 'high-one'])
  })

  it('a tie on people goes to the worse severity, then the newest', () => {
    const order = fixFirstOrder([r('med', 'medium', 1), r('crit-old', 'critical', 1, '2026-10-01T00:00:00Z'), r('crit', 'critical', 1)])
    expect(order.map((x) => x.id)).toEqual(['crit', 'crit-old', 'med'])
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

// ADR 0139 §5: the action gate comes before people and severity.
describe('the action gate in Fix first', () => {
  const at = '2026-10-20T00:00:00Z'
  const bug = (id: string, eb: string | null, extra: Record<string, unknown> = {}) => ({
    id, status: 'classified', severity: 'low', unique_users: 1, created_at: at, source: 'widget', eb_primary: eb, ...extra,
  })
  const money = { experience: { harmed: ['money'] } }
  const data = { experience: { harmed: ['data', 'time'] } }

  it('mis is fix now; reg or dup touching money or data is fix next; none is last; the rest and the undiagnosed sit between', () => {
    expect(fixGate({ eb_primary: 'mis' })).toBe('now')
    expect(fixGate({ eb_primary: 'dup', ...money })).toBe('next')
    expect(fixGate({ eb_primary: 'reg', ...data })).toBe('next')
    expect(fixGate({ eb_primary: 'reg', experience: { harmed: ['time'] } })).toBe('default')
    expect(fixGate({ eb_primary: 'dup' })).toBe('default')
    expect(fixGate({ eb_primary: 'lang' })).toBe('default')
    expect(fixGate({ eb_primary: null })).toBe('default')
    expect(fixGate({ eb_primary: 'none' })).toBe('no_impact')
  })

  it('a low mis that reached one person goes above a critical crash that reached twenty', () => {
    const order = fixFirstOrder([bug('crash', 'dead', { severity: 'critical', unique_users: 20 }), bug('mis', 'mis')], 10)
    expect(order.map((x) => x.id)).toEqual(['mis', 'crash'])
  })

  it('a double charge is at least fix next, above a wider undiagnosed bug, below a mis', () => {
    const order = fixFirstOrder([
      bug('undiagnosed', null, { severity: 'high', unique_users: 30 }),
      bug('charge', 'dup', { ...money }),
      bug('mis', 'mis'),
      bug('cleanup', 'none', { unique_users: 99 }),
    ], 10)
    expect(order.map((x) => x.id)).toEqual(['mis', 'charge', 'undiagnosed', 'cleanup'])
  })

  it('confusion (lang, void, exp) is not pushed down: it ranks with every other breakdown by people', () => {
    const order = fixFirstOrder([bug('crash', 'dead', { severity: 'critical', unique_users: 2 }), bug('words', 'lang', { unique_users: 5 })], 10)
    expect(order.map((x) => x.id)).toEqual(['words', 'crash'])
  })

  it('a machine finding stays below every bug a person ran into, whatever its breakdown', () => {
    const check = { ...bug('check-mis', 'mis'), source: 'site_watch' }
    expect(compareFixFirst(bug('person', 'lang'), check)).toBeLessThan(0)
  })

  it('says why a row sits above the rest', () => {
    expect(fixGateReason({ eb_primary: 'mis' })).toBe("Numbers don't agree")
    expect(fixGateReason({ eb_primary: 'dup', ...money })).toBe('Money or data, twice')
    expect(fixGateReason({ eb_primary: 'reg', ...data })).toBe('Money or data went back')
    expect(fixGateReason({ eb_primary: 'lang' })).toBeNull()
    expect(fixGateReason({ eb_primary: null })).toBeNull()
  })
})

// P1-B.1 (owner review 2026-12-09): first reads agreed with the consensus at kappa 0.52 (< 0.6),
// so a first read ranks as not diagnosed yet; it is still shown, marked as a first read.
describe('a first read does not rank a bug in Fix first', () => {
  const at = '2026-10-20T00:00:00Z'
  const firstRead = (extra: Record<string, unknown> = {}) => ({ experience: { source: 'stage1', ...extra } })
  const bug = (id: string, eb: string | null, extra: Record<string, unknown> = {}) => ({
    id, status: 'classified', severity: 'low', unique_users: 1, created_at: at, source: 'widget', eb_primary: eb, ...extra,
  })

  it('a first read of mis, or of reg or dup touching money or data, sits with the undiagnosed', () => {
    expect(fixGate({ eb_primary: 'mis', ...firstRead() })).toBe('default')
    expect(fixGate({ eb_primary: 'dup', ...firstRead({ harmed: ['money'] }) })).toBe('default')
    expect(fixGate({ eb_primary: 'reg', ...firstRead({ harmed: ['data'] }) })).toBe('default')
    expect(fixGateReason({ eb_primary: 'mis', ...firstRead() })).toBeNull()
  })

  it('a first read of none is not buried at the bottom either', () => {
    expect(fixGate({ eb_primary: 'none', ...firstRead() })).toBe('default')
  })

  it('the diagnosis, a person, the reporter and the rules keep their gate', () => {
    for (const source of ['stage2', 'person', 'reporter', 'signal_rule', 'check_rule']) {
      expect(fixGate({ eb_primary: 'mis', experience: { source } })).toBe('now')
      expect(fixGate({ eb_primary: 'dup', experience: { source, harmed: ['money'] } })).toBe('next')
      expect(fixGate({ eb_primary: 'none', experience: { source } })).toBe('no_impact')
    }
  })

  it('a wider undiagnosed bug goes above a first-read mis; a checked mis still goes first', () => {
    const order = fixFirstOrder([
      bug('first-read-mis', 'mis', firstRead()),
      bug('wider', null, { unique_users: 4 }),
      bug('checked-mis', 'mis', { experience: { source: 'stage2' } }),
    ], 10)
    expect(order.map((x) => x.id)).toEqual(['checked-mis', 'wider', 'first-read-mis'])
  })
})
