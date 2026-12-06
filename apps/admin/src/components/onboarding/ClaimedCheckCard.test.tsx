/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/onboarding/ClaimedCheckCard.test.tsx
 * PURPOSE: A new account that signed up from a free check opens on its own
 *          site's findings (ADR 0075 §10, A1 = your own app). Precision first:
 *          only failed checks, worst first, at most five, each with a fix
 *          prompt; a clean check never says "secure"; a deleted, running or
 *          unreadable report shows nothing, so onboarding carries on.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/track', () => ({ trackAdHoc: vi.fn() }))

import { trackAdHoc } from '../../lib/track'
import { ClaimedCheckCard } from './ClaimedCheckCard'
import { parseClaimedCheck, suggestedAppName, worstFindings, checkedAddress } from '../../lib/claimedCheck'

const ID = '0b7f4c1e-5d2a-4e8b-9c3f-1a2b3c4d5e6f'

function finding(severity: 'high' | 'medium' | 'low', title: string, extra: Record<string, unknown> = {}) {
  return { rule: title.toLowerCase().replace(/\s+/g, '_'), severity, title, why: `${title} why`, fix: `${title} fix`, ...extra }
}

function report(over: Record<string, unknown> = {}) {
  return {
    id: ID,
    url: 'https://example.com/shop/',
    status: 'done',
    created_at: '2026-12-05T10:00:00Z',
    findings: [
      finding('low', 'Low one'),
      finding('high', 'High one', { prompt: 'Paste this into Lovable' }),
      finding('medium', 'Medium one'),
      finding('low', 'Low two'),
      finding('medium', 'Medium two'),
      finding('low', 'Low three'),
      { severity: 'high', title: 'broken row' },
    ],
    ...over,
  }
}

function respond(status: number, body: unknown): typeof fetch {
  return vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch
}

let root: Root | null = null
let host: HTMLDivElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  vi.mocked(trackAdHoc).mockClear()
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  host.remove()
})

async function render(fetchImpl: typeof fetch) {
  root = createRoot(host)
  await act(async () => {
    root!.render(createElement(ClaimedCheckCard, { checkId: ID, apiBase: 'https://api.test', projectId: 'p1', fetchImpl }))
  })
  await act(async () => {
    await Promise.resolve()
  })
}

describe('ClaimedCheckCard', () => {
  it('shows the failed checks of the person\'s own site, worst first, at most five', async () => {
    const fetchImpl = respond(200, { ok: true, data: report() })
    await render(fetchImpl)

    expect(fetchImpl).toHaveBeenCalledWith(`https://api.test/v1/public/production-check/${ID}`)
    expect(host.querySelector('[data-testid="claimed-check"]')?.textContent).toContain('Your site, checked: example.com/shop')
    const titles = [...host.querySelectorAll('[data-testid="claimed-check-title"]')].map((el) => el.textContent?.trim())
    expect(titles).toEqual(['High one', 'Medium one', 'Medium two', 'Low one', 'Low two'])
    expect(host.textContent).toContain('1 more in the full report')
    expect(host.textContent).toContain('deleted 90 days after the check')
    expect(trackAdHoc).toHaveBeenCalledWith('own_check_viewed', { project_id: 'p1', failed: 6 })
  })

  it('counts A1 only once the app exists, so the view can be tied to it', async () => {
    root = createRoot(host)
    await act(async () => {
      root!.render(createElement(ClaimedCheckCard, { checkId: ID, apiBase: 'https://api.test', fetchImpl: respond(200, { ok: true, data: report() }) }))
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(host.querySelector('[data-testid="claimed-check"]')).not.toBeNull()
    expect(trackAdHoc).not.toHaveBeenCalled()
  })

  it('says what was looked at when nothing failed, and never claims the site is secure', async () => {
    await render(respond(200, { ok: true, data: report({ findings: [] }) }))
    expect(host.querySelector('[data-testid="claimed-check-clean"]')).not.toBeNull()
    expect(host.textContent?.toLowerCase()).not.toMatch(/secure|safe|no issues/)
  })

  it.each([
    ['a deleted report', respond(404, { ok: false })],
    ['a server error', respond(503, { ok: false })],
    ['a running check', respond(200, { ok: true, data: report({ status: 'running' }) })],
    ['a malformed body', respond(200, { ok: true, data: { id: ID } })],
  ])('renders nothing for %s', async (_label, fetchImpl) => {
    await render(fetchImpl)
    expect(host.querySelector('[data-testid="claimed-check"]')).toBeNull()
    expect(trackAdHoc).not.toHaveBeenCalled()
  })
})

describe('claimedCheck helpers', () => {
  it('drops malformed findings from the public body', () => {
    expect(parseClaimedCheck(report())?.findings).toHaveLength(6)
  })

  it('names the app after the path, else the host', () => {
    expect(suggestedAppName('https://kensaur.us/glot-it/')).toBe('glot-it')
    expect(suggestedAppName('https://www.example.com/')).toBe('example.com')
    expect(suggestedAppName('not a url')).toBe('')
    expect(checkedAddress('https://example.com/a/')).toBe('example.com/a')
  })

  it('keeps the worst five', () => {
    const check = parseClaimedCheck(report())!
    expect(worstFindings(check).map((f) => f.severity)).toEqual(['high', 'medium', 'medium', 'low', 'low'])
  })
})
