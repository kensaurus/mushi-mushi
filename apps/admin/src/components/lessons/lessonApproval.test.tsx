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
import { lessonsWaitingTitle } from './LessonsStatusBanner'
import { EMPTY_LESSONS_STATS, type LessonsStats } from './LessonsStatsTypes'
import { resolveQuickLessonsTab } from '../../lib/lessonsModeUx'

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

  it('a member sees the label but cannot approve', () => {
    const onApprove = render([row()], vi.fn(), false)
    const approve = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Approve')!
    expect(approve.disabled).toBe(true)
    expect(approve.title).toBe('Only project owners and admins can approve lessons.')
    expect(onApprove).not.toHaveBeenCalled()
  })

  it('the banner asks owners and admins in the same words as Home, and tells members who approves', () => {
    expect(lessonsWaitingTitle(2, true)).toBe('2 lessons are waiting for your approval before agents can use them.')
    expect(lessonsWaitingTitle(1, true)).toBe('1 lesson is waiting for your approval before agents can use it.')
    expect(lessonsWaitingTitle(3, false)).toBe('3 lessons are waiting for an owner or admin to approve them before agents can use them.')
  })

  it('quick mode opens the lessons tab when lessons wait', () => {
    const stats: LessonsStats = { ...EMPTY_LESSONS_STATS, hasAnyProject: true, waitingApproval: 2, topPriority: 'lessons_waiting' }
    expect(resolveQuickLessonsTab(stats)).toBe('lessons')
  })
})
