/**
 * @vitest-environment jsdom
 */

/**
 * Home asks for the tiles' numbers beside its own read (2026-12-17): mounted only once Home had
 * answered, the tiles stayed grey for both waits in a row, 5.0 s on a cold start.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'

const asked: Array<string | null> = []
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    asked.push(path)
    return { data: null, error: null, loading: path != null }
  },
}))

import { usePromiseTileReads } from './PromiseTiles'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function Probe({ id }: { id: string | null }) {
  usePromiseTileReads(id)
  return null
}

describe('Home\'s promise reads', () => {
  it('asks for both reads as soon as an app is known, and for nothing without one', () => {
    const root = createRoot(document.createElement('div'))
    act(() => root.render(createElement(Probe, { id: null })))
    expect(asked).toEqual([null, null])
    asked.length = 0
    act(() => root.render(createElement(Probe, { id: 'p1' })))
    expect(asked).toEqual(['/v1/admin/projects/p1/promise-health', '/v1/admin/projects/p1/promise-owner'])
    act(() => root.unmount())
  })

  it('is called by the page itself, before any wait for Home\'s own answer', () => {
    const page = readFileSync(join(__dirname, '../../pages/DashboardPage.tsx'), 'utf8')
    const call = page.indexOf('usePromiseTileReads(activeProjectId)')
    expect(call).toBeGreaterThan(page.indexOf('function HomeToday()'))
    expect(call).toBeLessThan(page.indexOf('<HomeSkeleton />'))
  })
})
