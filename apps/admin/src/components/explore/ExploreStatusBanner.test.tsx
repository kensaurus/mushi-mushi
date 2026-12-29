/**
 * FILE: apps/admin/src/components/explore/ExploreStatusBanner.test.tsx
 * PURPOSE: The server's index note ("214 files still to be indexed…") stands under the banner's line, and
 *          a banner with a note never reads as finished, also on a phone's map view where the note is left out.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EMPTY_EXPLORE_STATS, type ExploreStats, type ExploreTopPriority } from './ExploreStatsTypes'
import { ExploreStatusBanner } from './ExploreStatusBanner'

const NOTE = '214 files still to be indexed. Until then, answers can miss their latest changes.'

let root: Root
let box: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(() => {
  act(() => root.unmount())
  box.remove()
})

function draw(topPriority: ExploreTopPriority, extra: Partial<ExploreStats> = {}, compact = false, hideCounts = false) {
  const stats: ExploreStats = {
    ...EMPTY_EXPLORE_STATS, hasAnyProject: true, projectName: 'acme-shop', indexedFiles: 40, topPriority,
    topPriorityLabel: 'The line for this state.', ...extra,
  }
  act(() => root.render(<MemoryRouter><ExploreStatusBanner stats={stats} plainBanner compact={compact} hideCounts={hideCounts} /></MemoryRouter>))
  return { text: box.textContent ?? '', tone: box.querySelector('[data-tone]')?.getAttribute('data-tone') }
}

describe('ExploreStatusBanner, index note', () => {
  it.each(['ready', 'partial', 'stale'] as const)('%s: the note stands under the line', (state) => {
    const { text, tone } = draw(state, { indexNote: NOTE })
    expect(text).toContain('The line for this state.')
    expect(text).toContain(NOTE)
    expect(tone).toBe('warn')
  })

  it('ready with a note does not say ready', () => {
    const { text } = draw('ready', { indexNote: NOTE })
    expect(text).toContain('Code map is not fully up to date')
    expect(text).not.toContain('Code map is ready')
  })

  it('on a phone map view the note goes and the title stays honest', () => {
    const { text, tone } = draw('ready', { indexNote: NOTE }, true)
    expect(text).not.toContain(NOTE)
    expect(text).toContain('Code map is not fully up to date')
    expect(tone).toBe('warn')
  })

  // 2026-12-30: 5,000 of 5,021 files was amber, and nobody could do anything about it.
  it('full at the plan limit with few files left out is calm, and still says what it leaves out', () => {
    const label = '5,000 of 5,021 code files, the most your plan keeps. Answers do not see the other 21.'
    const { text, tone } = draw('ready', { topPriorityLabel: label, indexCoverage: { state: 'capped' } }, false, true)
    expect(tone).toBe('ok')
    expect(text).toContain(label)
    expect(draw('partial', { indexCoverage: { state: 'capped' } }).tone).toBe('warn')
  })

  it.each([null, undefined])('no note (%s): as before', (indexNote) => {
    const { text, tone } = draw('ready', { indexNote })
    expect(text).toContain('Code map is ready')
    expect(tone).toBe('ok')
  })
})
