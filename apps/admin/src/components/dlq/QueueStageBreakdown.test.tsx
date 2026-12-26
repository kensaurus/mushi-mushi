/**
 * @vitest-environment jsdom
 */

/**
 * 2026-11-18: "Backlog by stage · Fast filter" drew a full-width grey track for a
 * backlog of 0, which read as a full bar. A stage with no backlog has no bar.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { QueueStageBreakdown, stageBacklog } from './QueueStageBreakdown'
import type { QueueSummary } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const picked: string[] = []
const show = (over: Partial<QueueSummary>, lane: 'dead_letter' | 'pending' = 'dead_letter') =>
  act(async () => {
    picked.length = 0
    const summary = { byStatus: {}, byStage: {}, stages: [], ...over } as QueueSummary
    root.render(createElement(MemoryRouter, null, createElement(QueueStageBreakdown, { summary, lane, selectedStage: '', onPick: (l, s) => void picked.push(`${l}/${s}`) })))
  })

describe('QueueStageBreakdown', () => {
  it('draws every step on one scale, and no bar for a step where nothing waits', async () => {
    await show({ stages: ['stage1', 'stage2', 'judge'], byStage: { stage1: { completed: 9 }, stage2: { pending: 2, failed: 6 }, judge: { dead_letter: 4 } } })
    expect(container.querySelectorAll('[data-testid="stage-bar-empty"]')).toHaveLength(1)
    // The step with 4 is half as long as the one with 8: each filled its own row before.
    expect([...container.querySelectorAll<HTMLElement>('[data-testid="stage-bar"] > span')].map((b) => b.style.width)).toEqual(['100%', '50%'])
  })

  it('names each state with its number, and a state or a step opens exactly its jobs', async () => {
    await show({ byStatus: { pending: 1, dead_letter: 3, completed: 40 }, stages: ['stage1', 'stage2'], byStage: { stage1: { completed: 40, pending: 1 }, stage2: { dead_letter: 3 } } })
    const key = [...container.querySelectorAll<HTMLButtonElement>('[data-testid="stage-bar-key"] button')]
    expect(key.map((b) => b.textContent)).toEqual(['Gave up3', 'Failed0', 'Pending1', 'Running0', 'Completed40'])
    expect(key.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent)).toEqual(['Gave up3'])
    await act(async () => key[2]!.click())
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Classify: 3 gave up"]')!.click())
    expect(picked).toEqual(['pending/', 'dead_letter/stage2'])
  })

  it('draws no rows of 0 when nothing waits anywhere', async () => {
    const byStage = { stage1: { completed: 4 } }
    expect(stageBacklog({ stages: ['stage1'], byStage }, 'stage1')).toBe(0)
    await show({ stages: ['stage1'], byStage, byStatus: { completed: 4 } })
    expect(container.querySelector('[data-testid^="stage-bar"]:not([data-testid="stage-bar-key"])')).toBeNull()
    expect(container.textContent).toContain('Completed4')
  })
})
