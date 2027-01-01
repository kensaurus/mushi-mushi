/**
 * FILE: apps/admin/src/lib/homeFirst.test.ts
 * PURPOSE: The first task on Home is one task, wherever it is said (ADR 0167): the sentence on the ground, button and
 *          the id the list leaves out all come from here.
 */

import { describe, expect, it } from 'vitest'
import { checksFirst, homeLead, homeTasks, type HomeTasks } from './homeFirst'
import type { FixFirstItem, NeedsYouItem } from './projectHome'
import { securityNeeds, type SecurityLineData } from './securityLine'

const need = (id: string, over: Partial<NeedsYouItem> = {}): NeedsYouItem => ({ id, impact: 50, text: `Do ${id}`, action: { label: `Open ${id}`, to: `/${id}` }, ...over })
const cause = (key: string, fix: FixFirstItem['fix']): FixFirstItem => ({ id: key, key, part: 'p', severity: 'warn', title: `Cause ${key}`, detail: 'It stops fixes', affects: 2, fix })
const oneClick = { kind: 'one_click', label: 'Turn it on', to: '/health' } as unknown as FixFirstItem['fix']
const guided = { kind: 'guided', label: 'How', to: '/docs', steps: ['a'] } as unknown as FixFirstItem['fix']
const tasks = (t: Partial<HomeTasks>): HomeTasks => ({ gates: [], causes: [], items: [], ...t })
const homeFirst = (t: HomeTasks) => homeTasks(t)[0] ?? null
const lead = (t: Partial<HomeTasks>) => homeLead(tasks(t), 'p1', () => 'Ends soon.')

describe('the first task on Home', () => {
  it('is a gate, then a one-click cause, then the most costly row', () => {
    const all = { gates: [need('g')], causes: [cause('c', oneClick)], items: [need('n')] }
    expect(homeFirst(tasks(all))?.id).toBe('g')
    expect(homeFirst(tasks({ ...all, gates: [] }))?.id).toBe('c')
    expect(homeFirst(tasks({ causes: [cause('c', guided)], items: [need('n')] }))?.id).toBe('n')
    expect(homeFirst(tasks({}))).toBeNull()
  })

  // ADR 0176: All apps said "Start with yen-yen: 2 code checks failing" and Home put them last.
  it('failing code checks come before all of it, and the whole order is one list', () => {
    const everything = { gates: [need('gate_other_apps'), need('g')], causes: [cause('how', guided), cause('c', oneClick)], items: [need('n'), need('ci_red')] }
    expect(homeTasks(tasks(everything)).map((t) => t.id)).toEqual(['ci_red', 'g', 'c', 'n', 'how', 'gate_other_apps'])
    expect([{ id: 'broken' }, { id: 'ci' }, { id: 'bugs' }].sort(checksFirst).map((r) => r.id)).toEqual(['ci', 'broken', 'bugs'])
  })

  it('puts what waits in another app after everything this app needs', () => {
    const elsewhere = [need('gate_connections'), need('gate_other_apps')]
    expect(homeFirst(tasks({ gates: elsewhere, items: [need('n')] }))?.id).toBe('n')
    expect(homeFirst(tasks({ gates: [...elsewhere, need('g')], items: [need('n')] }))?.id).toBe('g')
    expect(homeFirst(tasks({ gates: elsewhere }))?.id).toBe('gate_connections')
  })

  it('says the task, its facts, how many wait below, and carries its button to the same app', () => {
    expect(lead({ gates: [need('g', { detail: '4 not read' })], items: [need('a'), need('b')] })).toEqual({
      id: 'g',
      lead: { headline: 'Do g.', facts: '4 not read. 2 other things wait below.', action: { label: 'Open g', to: '/g', projectId: 'p1' } },
    })
    expect(lead({ items: [need('a')] })!.lead.facts).toBeUndefined()
    expect(lead({ items: [need('a', { count: 3, unit: 'fixes' })] })!.lead.facts).toBe('3 fixes.')
    expect(lead({ causes: [cause('c', oneClick)] })!.lead).toMatchObject({ headline: 'Cause c.', facts: 'It stops fixes. 2 fixes wait for this.', action: { label: 'Turn it on', to: '/health' } })
  })

  it('counts only what the list shows: five rows at most', () => {
    expect(lead({ items: Array.from({ length: 9 }, (_, i) => need(`n${i}`)) })!.lead.facts).toBe('4 other things wait below.')
  })

  it('leaves a task that comes with steps to the list, and an outside link opens no app', () => {
    expect(lead({ items: [need('a', { steps: ['Wait'] })] })).toBeNull()
    expect(lead({ items: [need('a', { action: { label: 'Open', to: 'https://example.test/1', external: true } })] })!.lead.action).toEqual({ label: 'Open', to: 'https://example.test/1', external: true })
  })

  it('says a security row as one sentence with its number', () => {
    const line = { open: 2, reproduced: 0, verified: 2, suspected: 0, notRated: 0, held: 0, beingFixed: 0, fixWaiting: 0, waitingForRelease: 0, notStarted: 2, notStartedHigh: 2 } satisfies SecurityLineData
    expect(lead({ gates: securityNeeds(line, 'p1') })!.lead).toMatchObject({ headline: 'Start with the 2 high-severity security problems nobody has started.' })
    expect(lead({ gates: securityNeeds({ ...line, notStarted: 1, notStartedHigh: 1 }, 'p1') })!.lead.headline).toBe('Start with the high-severity security problem nobody has started.')
    // Severities mixed: he says how many of the first kind, never that they are all.
    expect(lead({ gates: securityNeeds({ ...line, open: 3, notStarted: 3, notStartedCritical: 1 }, 'p1') })!.lead).toMatchObject({ headline: 'Start with the critical security problem nobody has started.', facts: '1 other thing waits below.' })
  })
})
