/**
 * A report imported from Sentry often carries only the issue link and no
 * event ids or breadcrumbs. The panel used to return nothing for it, hiding
 * the "Open in Sentry" link. It now shows the issue and its resolve state.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SentryContextPanel, sentryContextShows, sentryStillOpen } from './SentryContextPanel'

const html = (props: Parameters<typeof SentryContextPanel>[0]) => renderToStaticMarkup(createElement(SentryContextPanel, props))

describe('SentryContextPanel for an imported Sentry issue', () => {
  it('renders with only the issue link', () => {
    const out = html({ sentryIssueUrl: 'https://acme.sentry.io/issues/4501/' })
    expect(out).toContain('Open in Sentry')
    expect(out).toContain('https://acme.sentry.io/issues/4501/')
  })

  it('says the issue resolves on merge until Sentry accepted the resolve', () => {
    const open = html({ sentryLinks: [{ external_id: '4501', external_url: 'https://acme.sentry.io/issues/4501/', resolved_at: null }] })
    expect(open).toContain('Resolves in Sentry when the fix merges')
    expect(open).toContain('Open in Sentry')

    const done = html({
      sentryLinks: [{ external_id: '4501', external_url: null, resolved_at: new Date(Date.now() - 3_600_000).toISOString() }],
    })
    expect(done).toContain('Resolved in Sentry')
    expect(done).not.toContain('when the fix merges')
  })

  it('a closed report with an open Sentry issue offers to close it here (2026-10-30)', () => {
    const link = { external_id: '4501', external_url: null, resolved_at: null }
    const dismissed = html({ sentryLinks: [link], reportId: 'r1', reportStatus: 'dismissed' })
    expect(dismissed).toContain('Still open in Sentry')
    expect(dismissed).toContain('Archive in Sentry')
    expect(dismissed).not.toContain('when the fix merges')

    expect(html({ sentryLinks: [link], reportId: 'r1', reportStatus: 'fixed' })).toContain('Resolve in Sentry')
    // An open report waits for its fix; no button.
    const open = html({ sentryLinks: [link], reportId: 'r1', reportStatus: 'fixing' })
    expect(open).toContain('Resolves in Sentry when the fix merges')
    expect(open).not.toContain('data-testid="sentry-close"')
    // Archived: said so, and no button again.
    const archived = html({ sentryLinks: [{ ...link, archived_at: new Date(Date.now() - 60_000).toISOString() }], reportId: 'r1', reportStatus: 'dismissed' })
    expect(archived).toContain('Archived in Sentry')
    expect(archived).not.toContain('data-testid="sentry-close"')
  })

  it('follows an address from the report itself only to Sentry', () => {
    const link = (issueUrl: string) => html({ sentryContext: { eventId: 'e1', issueUrl } })
    expect(link('https://acme.sentry.io/issues/1')).toContain('href="https://acme.sentry.io/issues/1"')
    for (const bad of ['https://evil.example/login', 'http://acme.sentry.io/issues/1', 'javascript:alert(1)', 'https://sentry.io.evil.example/', 'https://sentry.io@evil.example/', 'nonsense']) {
      expect(link(bad)).not.toContain('Open in Sentry')
      expect(link(bad)).not.toContain('evil.example')
    }
  })

  it('a link the server made wins over the one in the report', () => {
    const own = { external_id: '4501', external_url: 'https://sentry.acme.test/issues/4501/', resolved_at: null }
    expect(html({ sentryLinks: [own], sentryContext: { issueUrl: 'https://other.sentry.io/issues/9' } })).toContain('https://sentry.acme.test/issues/4501/')
  })

  it('still renders nothing for a report with no Sentry data at all', () => {
    expect(html({})).toBe('')
  })

  // Report 3a5cb64c (2026-11-22): a 4-day-old Sentry error had nothing saying how old it was.
  it('says when Mushi Mushi last received a Sentry event, without claiming it is Sentry\'s last seen', () => {
    const out = html({
      sentryIssueUrl: 'https://acme.sentry.io/issues/4501/',
      lastEventAt: new Date(Date.now() - 4 * 86_400_000).toISOString(),
    })
    expect(out).toContain('data-testid="sentry-last-event"')
    expect(out).toContain('Last Sentry event Mushi Mushi received:')
    expect(out).toContain('4 days ago')
    expect(out).toContain('Sentry may have seen newer events')
    expect(html({ sentryIssueUrl: 'https://acme.sentry.io/issues/4501/' })).not.toContain('sentry-last-event')
  })

  it("says when Sentry last saw the issue once a link carries it, ahead of Mushi Mushi's own time", () => {
    const lastEventAt = new Date(Date.now() - 4 * 86_400_000).toISOString()
    const seen = html({
      sentryLinks: [{ external_id: '4501', external_url: null, resolved_at: null, last_seen_at: new Date(Date.now() - 2 * 3_600_000).toISOString() } as never],
      lastEventAt,
    })
    expect(seen).toContain('Last seen in Sentry:')
    expect(seen).toContain('2 hours ago')
    expect(seen).not.toContain('Mushi Mushi received')
    // Not recorded yet: the old wording, never a guess.
    const fallback = html({ sentryLinks: [{ external_id: '4501', external_url: null, resolved_at: null, last_seen_at: null } as never], lastEventAt })
    expect(fallback).toContain('Last Sentry event Mushi Mushi received:')
    expect(fallback).not.toContain('Last seen in Sentry')
  })
})

describe('breadcrumb data scroll region', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const crumbs = {
    mushiBreadcrumbs: [
      { timestamp: 1_700_000_000_000, category: 'custom', level: 'info', message: 'paid', data: { intentId: 'pi_1' } },
      { timestamp: 1_700_000_001_000, category: 'custom', level: 'info', message: 'refunded', data: { intentId: 'pi_2' } },
    ],
  }

  function render(): void {
    act(() => {
      root.render(createElement(SentryContextPanel, crumbs))
    })
  }

  function mockBox(scroll: number, client: number) {
    const scrollWidth = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(scroll)
    const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(client)
    const scrollHeight = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(scroll)
    const clientHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(client)
    return () => {
      scrollWidth.mockRestore()
      clientWidth.mockRestore()
      scrollHeight.mockRestore()
      clientHeight.mockRestore()
    }
  }

  it('does not tab to breadcrumb data that fits', () => {
    const restore = mockBox(80, 80)
    try {
      render()
      const pres = container.querySelectorAll('pre')
      expect(pres.length).toBe(2)
      for (const pre of pres) {
        expect(pre.hasAttribute('tabindex')).toBe(false)
        expect(pre.hasAttribute('role')).toBe(false)
        expect(pre.hasAttribute('aria-label')).toBe(false)
      }
    } finally {
      restore()
    }
  })

  it('names each overflowing breadcrumb data block on its own', () => {
    const restore = mockBox(480, 80)
    try {
      render()
      const pres = Array.from(container.querySelectorAll('pre'))
      expect(pres.map((pre) => pre.getAttribute('aria-label'))).toEqual([
        'Breadcrumb 1 data: paid',
        'Breadcrumb 2 data: refunded',
      ])
      for (const pre of pres) {
        expect(pre.getAttribute('tabindex')).toBe('0')
        expect(pre.getAttribute('role')).toBe('region')
      }
    } finally {
      restore()
    }
  })
})

describe('SentryContextPanel in the bug page\'s Evidence fold (console review 2026-12-18, P1)', () => {
  it('says whether it has anything to show, by the same rule it renders by', () => {
    for (const props of [{}, { sentryLinks: [] }, { tags: {} }]) {
      expect(sentryContextShows(props)).toBe(false)
      expect(html(props)).toBe('')
    }
    for (const props of [{ sentryIssueUrl: 'https://acme.sentry.io/issues/4501/' }, { sentryEventId: 'e1' }, { tags: { route: '/save' } }, { lastEventAt: '2026-12-10T00:00:00Z' }]) {
      expect(sentryContextShows(props)).toBe(true)
      expect(html(props)).not.toBe('')
    }
  })

  it('draws no heading of its own when bare, and keeps the link to Sentry', () => {
    const out = html({ sentryIssueUrl: 'https://acme.sentry.io/issues/4501/', bare: true })
    expect(out).not.toContain('Sentry context')
    expect(out).toContain('Open in Sentry')
    expect(html({ sentryIssueUrl: 'https://acme.sentry.io/issues/4501/' })).toContain('Sentry context')
  })

  it('needs you when the report is closed and a linked Sentry issue is still open', () => {
    const open = { external_id: '4501', external_url: null, resolved_at: null }
    const resolved = { ...open, resolved_at: '2026-12-10T00:00:00Z' }
    expect(sentryStillOpen('dismissed', [open])).toBe(true)
    expect(sentryStillOpen('fixed', [resolved, open])).toBe(true)
    expect(sentryStillOpen('fixed', [resolved])).toBe(false)
    expect(sentryStillOpen('new', [open])).toBe(false)
    expect(sentryStillOpen('dismissed', null)).toBe(false)
  })
})
