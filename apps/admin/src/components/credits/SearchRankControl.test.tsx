/**
 * @vitest-environment jsdom
 *
 * Check now for the search ranks: the line says it checks, then that the ranks are in, how many
 * keywords failed, or that no answer came.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))

import { SearchRankControl, type RankKeyword } from './SearchRankControl'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const keyword = (id: string, at: string | null, error: string | null = null): RankKeyword => ({ id, query: `word ${id}`, country: 'us', last_rank: 3, last_top: null, last_checked_at: at, last_error: error })
const OLD = '2026-12-20T00:00:00Z'
const NEW = '2026-12-26T00:00:00Z'

let host: HTMLDivElement
let root: Root
const refresh = vi.fn()
const onChanged = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  refresh.mockReset()
  onChanged.mockReset()
  mocks.apiFetch.mockReset().mockResolvedValue({ ok: true, data: {} })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

const render = (keywords: RankKeyword[]) =>
  act(async () => root.render(createElement(MemoryRouter, null, createElement(SearchRankControl, { projectId: 'p1', name: 'App', keywords, target: null, firecrawlReady: true, onChanged, refresh }))))
const checkNow = () => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Check now')) as HTMLButtonElement
const line = () => host.querySelector('[data-testid="search-rank-run"]')!

describe('Check now', () => {
  it('stays on "checking" until every keyword has a new time, and names the ones that failed', async () => {
    await render([keyword('a', OLD), keyword('b', OLD)])
    await act(async () => checkNow().click())
    expect(line().textContent).toContain('Checking the keywords now.')
    expect(checkNow().disabled).toBe(true)
    await act(async () => void vi.advanceTimersByTime(10_000))
    expect(refresh).toHaveBeenCalled()
    await render([keyword('a', NEW), keyword('b', OLD)])
    expect(line().getAttribute('data-state')).toBe('running')
    await render([keyword('a', NEW), keyword('b', NEW, 'timed out')])
    expect(line().textContent).toContain('1 of 2 keywords could not be checked.')
    expect(checkNow().disabled).toBe(false)
  })

  it('says no new ranks came when none do', async () => {
    await render([keyword('a', OLD)])
    await act(async () => checkNow().click())
    await act(async () => void vi.advanceTimersByTime(5 * 60_000))
    expect(line().textContent).toContain('No new ranks yet.')
    expect(checkNow().disabled).toBe(false)
  })

  it('a refusal says why and follows nothing', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: false, error: { code: 'X', message: 'Out of credits.' } })
    await render([keyword('a', OLD)])
    await act(async () => checkNow().click())
    expect(onChanged).toHaveBeenCalledWith({ ok: false, message: 'Out of credits.' })
    expect(line().getAttribute('data-state')).toBe('idle')
  })
})
