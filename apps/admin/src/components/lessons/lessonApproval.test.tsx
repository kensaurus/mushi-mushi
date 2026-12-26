/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/lessons/lessonApproval.test.tsx
 * PURPOSE: ADR 0089 §11 in the console. A lesson no owner or admin has
 *          approved says so on its row, offers Approve, and the Lessons
 *          banner and quick tab lead to it. Approved and retired rows don't.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LessonRuleRows, lessonWaitsForApproval } from './LessonRuleRows'
import { EMPTY_LESSONS_STATS, type LessonsStats } from './LessonsStatsTypes'
import { resolveLessonsLandingTab } from '../../lib/lessonsView'
import { LessonApproveBar } from './LessonApproveBar'
import { approveManyResultLines } from './lessonApproveMany'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const row = (over: Record<string, unknown> = {}) => ({
  id: 'l1',
  rule_text: 'Check the session before reading the cart.',
  anti_pattern: null,
  severity: 'warn' as const,
  frequency: 3,
  last_reinforced_at: new Date().toISOString(),
  retired_at: null as string | null,
  approved_at: null as string | null,
  ...over,
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function render(rows: ReturnType<typeof row>[], onApprove = vi.fn(), canApprove = true) {
  act(() =>
    root.render(
      createElement(MemoryRouter, null,
        createElement(LessonRuleRows, { rows, retiring: null, canEdit: true, onRetire: vi.fn(), onOpen: vi.fn(), approving: null, onApprove, canApprove }),
      ),
    ),
  )
  return onApprove
}

describe('a lesson waiting for approval', () => {
  it('waits when active and not approved; approved or retired rows do not', () => {
    expect(lessonWaitsForApproval(row())).toBe(true)
    expect(lessonWaitsForApproval(row({ approved_at: '2026-12-02T00:00:00Z' }))).toBe(false)
    expect(lessonWaitsForApproval(row({ retired_at: '2026-12-02T00:00:00Z' }))).toBe(false)
  })

  it('says agents do not see it yet and approves from the row', () => {
    const onApprove = render([row()])
    expect(host.querySelector('[data-testid="lesson-waiting"]')?.textContent).toBe("Waiting for approval. Agents don't see it yet.")
    const approve = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Approve')!
    act(() => approve.click())
    expect(onApprove).toHaveBeenCalledTimes(1)
  })

  it('an approved lesson shows no approval prompt', () => {
    render([row({ approved_at: '2026-12-02T00:00:00Z' })])
    expect(host.querySelector('[data-testid="lesson-waiting"]')).toBeNull()
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Approve')).toBe(false)
  })

  it('a member reads that it waits, with nothing to press', () => {
    render([row()], vi.fn(), false)
    expect(host.querySelector('[data-testid="lesson-waiting"]')).not.toBeNull()
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Approve')).toBe(false)
  })

  it('a member reads who approves', () => {
    render([row()], vi.fn(), false)
    expect(host.querySelector('[data-testid="lesson-waiting"]')?.textContent).toBe("Waiting for an owner or admin to approve. Agents don't see it yet.")
  })

  it('one waiting lesson has no bar for many: its row has its own buttons', () => {
    act(() => root.render(createElement(LessonApproveBar, { waitingIds: ['a'], selected: new Set<string>(), onSelectAll: vi.fn(), busy: false, onApprove: vi.fn(), onReject: vi.fn(), result: null })))
    expect(host.querySelector('[data-testid="lessons-approve-bar"]')).toBeNull()
  })

  it('a visit opens the lessons tab when lessons wait', () => {
    const stats: LessonsStats = { ...EMPTY_LESSONS_STATS, hasAnyProject: true, waitingApproval: 2, topPriority: 'lessons_waiting' }
    expect(resolveLessonsLandingTab(stats)).toBe('lessons')
  })

  // The page's question is which mistake keeps coming back; the rules lead only when one wants an answer.
  it('with nothing waiting it opens the patterns, and the rules when there is no pattern', () => {
    const calm: LessonsStats = { ...EMPTY_LESSONS_STATS, hasAnyProject: true, activeLessons: 4, topPriority: 'healthy' }
    expect(resolveLessonsLandingTab({ ...calm, candidateClusters: 3 })).toBe('clusters')
    expect(resolveLessonsLandingTab(calm)).toBe('lessons')
  })
})

describe('approving many lessons at once (2026-12-04: 58 waited, one button each)', () => {
  const click = (el: Element | undefined | null) => act(() => (el as HTMLElement).click())
  const buttons = () => [...document.body.querySelectorAll('button')]

  it('waiting rows get a checkbox when selection is on; approved rows do not', () => {
    const onToggle = vi.fn()
    act(() =>
      root.render(
        createElement(MemoryRouter, null,
          createElement(LessonRuleRows, {
            rows: [row({ id: 'w1' }), row({ id: 'ok1', approved_at: '2026-12-02T00:00:00Z' })],
            retiring: null, canEdit: true, onRetire: vi.fn(), onOpen: vi.fn(), approving: null, onApprove: vi.fn(), canApprove: true,
            selected: new Set<string>(), onToggleSelect: onToggle,
          }),
        ),
      ),
    )
    const boxes = host.querySelectorAll('[data-testid="lesson-select"]')
    expect(boxes).toHaveLength(1)
    click(boxes[0])
    expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({ id: 'w1' }))
  })

  it('a member gets no checkboxes', () => {
    act(() =>
      root.render(
        createElement(MemoryRouter, null,
          createElement(LessonRuleRows, {
            rows: [row({ id: 'w1' })], retiring: null, canEdit: true, onRetire: vi.fn(), onOpen: vi.fn(), onApprove: vi.fn(), canApprove: false,
            selected: new Set<string>(), onToggleSelect: vi.fn(),
          }),
        ),
      ),
    )
    expect(host.querySelectorAll('[data-testid="lesson-select"]')).toHaveLength(0)
  })

  function bar(selected: Set<string>, onApprove = vi.fn()) {
    act(() =>
      root.render(createElement(LessonApproveBar, { waitingIds: ['a', 'b', 'c'], selected, onSelectAll: vi.fn(), busy: false, onApprove, result: null })),
    )
    return onApprove
  }

  it('with nothing ticked, the one action approves all shown in one call, after a confirm', () => {
    const onApprove = bar(new Set())
    const main = host.querySelector('[data-testid="lessons-approve-many"]')!
    expect(main.textContent).toBe('Approve all 3 shown')
    click(main)
    click(buttons().find((b) => b.textContent === 'Approve 3'))
    expect(onApprove).toHaveBeenCalledTimes(1)
    expect(onApprove).toHaveBeenCalledWith(['a', 'b', 'c'])
  })

  it('with rows ticked, it approves only those', () => {
    const onApprove = bar(new Set(['b', 'c']))
    const main = host.querySelector('[data-testid="lessons-approve-many"]')!
    expect(main.textContent).toBe('Approve 2 selected')
    click(main)
    click(buttons().find((b) => b.textContent === 'Approve 2'))
    expect(onApprove).toHaveBeenCalledWith(['b', 'c'])
  })

  it('the result says how many were approved, already approved, and each reason one was not', () => {
    expect(approveManyResultLines({ approved: ['a', 'b'], alreadyApproved: ['c'], failed: [] })).toEqual({
      tone: 'ok',
      headline: 'Approved 2 lessons. Agents can read them now. 1 lesson was already approved.',
      failures: [],
    })
    const mixed = approveManyResultLines({
      approved: ['a'],
      alreadyApproved: [],
      failed: [
        { id: 'r1', reason: 'This lesson is retired. Restore it first, then approve it.' },
        { id: 'r2', reason: 'This lesson is retired. Restore it first, then approve it.' },
        { id: 'm1', reason: 'Only project owners and admins can approve lessons.' },
      ],
    })
    expect(mixed.tone).toBe('warn')
    expect(mixed.headline).toBe('Approved 1 lesson. Agents can read it now.')
    expect(mixed.failures).toEqual([
      '2 not approved: This lesson is retired. Restore it first, then approve it.',
      '1 not approved: Only project owners and admins can approve lessons.',
    ])
    expect(approveManyResultLines({ approved: [], alreadyApproved: [], failed: [{ id: 'x', reason: 'Lesson not found.' }] })).toMatchObject({ tone: 'danger', headline: 'No lesson was approved.' })
  })

  it('shows the last result in place', () => {
    act(() =>
      root.render(
        createElement(LessonApproveBar, {
          waitingIds: [], selected: new Set<string>(), onSelectAll: vi.fn(), busy: false, onApprove: vi.fn(),
          result: { approved: ['a'], alreadyApproved: [], failed: [{ id: 'x', reason: 'Lesson not found.' }] },
        }),
      ),
    )
    const out = host.querySelector('[data-testid="lessons-approve-result"]')!
    expect(out.textContent).toContain('Approved 1 lesson.')
    expect(out.textContent).toContain('1 not approved: Lesson not found.')
    expect(host.querySelector('[data-testid="lessons-approve-bar"]')).toBeNull()
  })
})
