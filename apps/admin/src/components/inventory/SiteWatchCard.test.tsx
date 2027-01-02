/**
 * @vitest-environment jsdom
 *
 * "Watch your live site" (ADR 0024): turn on with the suggested URL, show
 * the watch and the pages broken right now, run a check, turn off.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  reload: vi.fn(),
  data: null as unknown,
  loading: false,
  error: null as string | null,
  toast: { success: vi.fn(), error: vi.fn() },
}))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))
vi.mock('../../lib/toast', () => ({ useToast: () => mocks.toast }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: () => ({ data: mocks.data, loading: mocks.loading, error: mocks.error, reload: mocks.reload }),
}))

import { SiteWatchCard, siteWatchBlockedLine } from './SiteWatchCard'
import { CI_READ_TIMEOUT_MS } from '../../lib/ciReadTimeout'

const WATCH = {
  id: 'w1',
  base_url: 'https://kensaur.us/yen-yen',
  page_limit: 25,
  status: 'active',
  last_checked_at: new Date(Date.now() - 2 * 3_600_000).toISOString(),
  last_summary: { totalPages: 24, broken: 1 },
  last_error: null,
  estimated_credits_per_month: 900,
}

describe('siteWatchBlockedLine', () => {
  // Report 7ad68429, r8 walk (b): blocked pages were dropped, so the card read "Nothing broken".
  it('names pages the bot protection stopped as not checked; nothing when none', () => {
    expect(siteWatchBlockedLine(2)).toBe("2 pages were not checked: the site's bot protection stopped the check.")
    expect(siteWatchBlockedLine(1)).toBe("1 page was not checked: the site's bot protection stopped the check.")
    expect(siteWatchBlockedLine(0)).toBe('')
    expect(siteWatchBlockedLine(undefined)).toBe('')
  })
})

describe('SiteWatchCard', () => {
  let container: HTMLDivElement
  let root: Root
  const buttons = () => Array.from(container.querySelectorAll('button'))
  const button = (text: string) => buttons().find((b) => b.textContent?.trim() === text)

  async function render() {
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(SiteWatchCard, { projectId: 'p1' }))))
  }

  beforeEach(() => {
    mocks.apiFetch.mockReset().mockResolvedValue({ ok: true, data: {} })
    mocks.reload.mockReset()
    mocks.loading = false
    mocks.error = null
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  // Round 3 (2026-11-19): "loading" never resolved on Discovery. A read that never answers, or
  // fails, says "not checked" with one Retry.
  it('turns a read that never answers into "not checked" with Retry', async () => {
    vi.useFakeTimers()
    try {
      mocks.data = null
      mocks.loading = true
      await render()
      expect(container.textContent).toContain('Loading')
      await act(async () => {
        vi.advanceTimersByTime(CI_READ_TIMEOUT_MS)
      })
      expect(container.textContent).not.toContain('Loading')
      const row = container.querySelector('[data-testid="site-watch-not-checked"]')!
      expect(row.textContent).toContain('Site watch: not checked')
      await act(async () => row.querySelector('button')!.click())
      expect(mocks.reload).toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('says "not checked", not "loading", when the read failed', async () => {
    mocks.data = null
    mocks.error = 'HTTP 500'
    await render()
    expect(container.querySelector('[data-testid="site-watch-not-checked"]')).not.toBeNull()
    expect(container.textContent).not.toContain('Loading')
  })

  it('asks for a Firecrawl key when the app has none', async () => {
    mocks.data = { watch: null, openPages: [], suggestedUrl: null, firecrawlReady: false }
    await render()
    expect(container.textContent).toContain('Needs a Firecrawl key')
    expect(button('Turn on')).toBeUndefined()
  })

  it('turns on with the suggested URL', async () => {
    mocks.data = { watch: null, openPages: [], suggestedUrl: 'https://kensaur.us/yen-yen', firecrawlReady: true }
    await render()
    await act(async () => button('Turn on')!.click())
    const input = document.querySelector('input[type=url]') as HTMLInputElement
    expect(input.value).toBe('https://kensaur.us/yen-yen')
    await act(async () => (document.querySelector('form') as HTMLFormElement).requestSubmit())
    const [path, init] = mocks.apiFetch.mock.calls[0]!
    expect(path).toBe('/v1/admin/projects/p1/site-watch')
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ baseUrl: 'https://kensaur.us/yen-yen', pageLimit: 25 })
    expect(mocks.reload).toHaveBeenCalled()
  })

  it('shows the watch, its cost and the pages broken right now', async () => {
    mocks.data = {
      watch: WATCH,
      openPages: [
        { id: 'pg1', url: 'https://kensaur.us/yen-yen/pricing', problem: 'http_error', status_code: 500, detail: 'The page returned HTTP 500 (server error).', last_seen_at: WATCH.last_checked_at, report_id: 'r9' },
      ],
      suggestedUrl: null,
      firecrawlReady: true,
    }
    await render()
    expect(container.querySelector('[data-testid="mushi-site-watch-card"]')).toBeTruthy()
    expect(container.textContent).toContain('Watching https://kensaur.us/yen-yen')
    expect(container.textContent).toContain('up to 900 Firecrawl credits a month')
    // The count comes from the open list, not the last check's summary.
    expect(container.textContent).toContain('Last check 2 hours ago: 24 pages, 1 broken right now.')
    expect(container.textContent).toContain('/yen-yen/pricing')
    expect(container.querySelector('a[href="/reports/r9"]')).toBeTruthy()
  })

  // Review 2026-12-14 M3 (T4): out of credits is "did not run", never "failed", and never amber.
  it('says a check that did not run did not run, with its reason, apart from one that failed', async () => {
    mocks.data = {
      watch: { ...WATCH, last_error: 'The last check was skipped: the Firecrawl account is out of credits.', last_run: { state: 'did_not_run', reason: 'The Firecrawl account is out of credits.', ranAt: WATCH.last_checked_at } },
      openPages: [],
      suggestedUrl: null,
      firecrawlReady: true,
    }
    await render()
    const line = container.querySelector('[data-testid="site-watch-last-run"]')
    expect(line?.getAttribute('data-state')).toBe('did_not_run')
    expect(line?.textContent).toBe('Last check did not run: The Firecrawl account is out of credits. Open AI keys')
    expect(line?.querySelector('a')?.getAttribute('href')).toBe('/settings?tab=byok')
    // What an old check found is not about now.
    expect(container.textContent).toContain('Last good check 2 hours ago: 24 pages, nothing broken then.')
    expect(container.textContent).not.toContain('right now')
    expect(line?.className).not.toContain('warn')
    expect(container.textContent).not.toMatch(/failed/i)
    // The head said a green "On, checks once a day" over it (2027-01-02).
    expect(container.textContent).toContain('On, but the last check did not run')
    expect(container.textContent).not.toContain('checks once a day')

    mocks.data = { ...(mocks.data as object), watch: { ...WATCH, last_error: 'The last check failed: crawl timed out', last_run: { state: 'failed', reason: 'crawl timed out', ranAt: null } } }
    await render()
    expect(container.querySelector('[data-testid="site-watch-last-run"]')?.textContent).toBe('Last check failed: crawl timed out')
    expect(container.textContent).toContain('On, but the last check failed')
  })

  it('shows a watch whose monitor is gone as needing attention, with the reason', async () => {
    mocks.data = {
      watch: { ...WATCH, status: 'error', last_error: 'The Firecrawl monitor no longer exists. Turn the watch off and on again.' },
      openPages: [],
      suggestedUrl: null,
      firecrawlReady: true,
    }
    await render()
    expect(container.textContent).toContain('Needs attention')
    expect(container.textContent).toContain('The Firecrawl monitor no longer exists')
    expect(container.textContent).toContain('nothing broken then.')
  })

  it('runs a check now and turns off', async () => {
    mocks.data = { watch: WATCH, openPages: [], suggestedUrl: null, firecrawlReady: true }
    await render()
    await act(async () => button('Check now')!.click())
    expect(mocks.apiFetch).toHaveBeenCalledWith('/v1/admin/projects/p1/site-watch/run', { method: 'POST' })
    await act(async () => button('Turn off')!.click())
    // Asks first.
    expect(mocks.apiFetch).not.toHaveBeenCalledWith('/v1/admin/projects/p1/site-watch', { method: 'DELETE' })
    expect(document.body.textContent).toContain('Turn off the live-site watch?')
    const confirm = Array.from(document.body.querySelectorAll('button')).filter((b) => b.textContent?.trim() === 'Turn off').pop()!
    await act(async () => confirm.click())
    expect(mocks.apiFetch).toHaveBeenCalledWith('/v1/admin/projects/p1/site-watch', { method: 'DELETE' })
  })

  it('says the check runs until its result is there, and says when none came', async () => {
    vi.useFakeTimers()
    try {
      const line = () => container.querySelector('[data-testid="site-watch-run"]')!.textContent
      mocks.data = { watch: WATCH, openPages: [], suggestedUrl: null, firecrawlReady: true }
      await render()
      await act(async () => button('Check now')!.click())
      expect(line()).toContain('Checking your live pages now.')
      expect(button('Check now')!.disabled).toBe(true)
      await act(async () => void vi.advanceTimersByTime(10_000))
      expect(mocks.reload).toHaveBeenCalled()
      await act(async () => void vi.advanceTimersByTime(10 * 60_000))
      expect(line()).toContain('No result from this check yet.')
      expect(button('Check now')!.disabled).toBe(false)
      mocks.data = { ...(mocks.data as object), watch: { ...WATCH, last_checked_at: new Date().toISOString() } }
      await render()
      expect(line()).toContain('This check has ended.')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps Turn off reachable without a Firecrawl key, so the monitor can still be stopped', async () => {
    mocks.data = { watch: WATCH, openPages: [], suggestedUrl: null, firecrawlReady: false }
    await render()
    expect(button('Turn off')).toBeTruthy()
    expect(button('Check now')).toBeUndefined()
  })

  it('the pages field accepts what is typed and refuses an out-of-range value', async () => {
    mocks.data = { watch: null, openPages: [], suggestedUrl: 'https://kensaur.us/yen-yen', firecrawlReady: true }
    await render()
    await act(async () => button('Turn on')!.click())
    const field = document.querySelector('input[type=number]') as HTMLInputElement
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setValue.call(field, '150')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(document.body.textContent).toContain('Between 1 and 100.')
    const submit = Array.from(document.querySelectorAll('form button')).find((b) => b.textContent?.trim() === 'Turn on') as HTMLButtonElement
    expect(submit.disabled).toBe(true)
  })
})
