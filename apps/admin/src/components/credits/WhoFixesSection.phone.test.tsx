/**
 * @vitest-environment jsdom
 *
 * /credits#who-fixes on a phone (W3, 2026-12-05): at 390 px both tables scrolled sideways, so who
 * pays and the next step were off screen. Below `sm` they are stacked rows; each fixer carries its
 * payer on the same item. The real-browser width check is WhoFixesSection.phone.browser.test.tsx.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WhoFixesSection } from './WhoFixesSection'
import type { WhoFixesData } from '../../lib/whoFixes'

/** Two apps and three paying accounts with the long names real ones have. */
const WHO_FIXES_PHONE: WhoFixesData = {
  generatedAt: '2026-12-05T05:00:00Z',
  accounts: [
    { id: 'integrations:p1', kind: 'integrations', label: null, keyHint: null, appName: 'help her take photo', spendDown: false, state: 'refused', checkedAt: '2026-12-05T05:00:00Z', checkedLive: true, until: null },
    { id: 'k-team', kind: 'shared', label: 'kenji.sakuramoto team key (shared)', keyHint: null, appName: null, spendDown: false, state: 'works', checkedAt: '2026-12-05T05:00:00Z', checkedLive: true, until: null },
    { id: 'k-app', kind: 'app', label: 'suzu.haruka key for one app', keyHint: null, appName: 'help her take photo', spendDown: true, state: 'works', checkedAt: '2026-12-05T04:00:00Z', checkedLive: false, until: null },
  ],
  apps: [
    {
      projectId: 'p1', name: 'help her take photo', mode: 'on_request', hasRepo: true, cloudAgent: 'cursor_cloud',
      cursor: [
        { accountId: 'integrations:p1', skip: 'refused', fixes: false },
        { accountId: 'k-app', skip: null, fixes: true },
        { accountId: 'k-team', skip: null, fixes: false },
      ],
      cursorFixer: 'k-app', spendDownBy: null, followups: { on: true, accountId: 'k-team' }, ai: null,
    },
    { projectId: 'p3', name: 'Mushi demo (sample data)', mode: 'on_request', hasRepo: false, cloudAgent: 'cursor_cloud', cursor: [], cursorFixer: null, spendDownBy: null, followups: { on: false, accountId: null }, ai: null },
  ],
}

const NOW = new Date('2026-12-05T05:00:30Z')
let host: HTMLDivElement
let root: Root
const realMatchMedia = window.matchMedia

function phoneQuery(phone: boolean) {
  window.matchMedia = ((q: string) => ({
    matches: phone && /max-width:\s*639/.test(q),
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  })) as unknown as typeof window.matchMedia
}

function render() {
  act(() => root.render(createElement(MemoryRouter, null, createElement(WhoFixesSection, { data: WHO_FIXES_PHONE, lanes: null, now: NOW }))))
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  window.matchMedia = realMatchMedia
})

describe('who fixes your bugs, on a phone', () => {
  it('stacks the accounts and the apps as rows, with no table to scroll sideways', () => {
    phoneQuery(true)
    render()
    expect(host.querySelector('table')).toBeNull()
    expect(host.querySelector('.overflow-x-auto')).toBeNull()
    expect(host.querySelector('[data-testid="who-fixes-accounts"]')!.tagName).toBe('UL')
    expect(host.querySelector('[data-testid="who-fixes-apps"]')!.tagName).toBe('UL')
    const account = host.querySelector('[data-testid="who-fixes-account-k-team"]')!
    expect(account.textContent).toContain('Cursor key, shared')
    expect(account.textContent).toContain('Pays for:')
  })

  it('puts each fixer with its payer, then the review line and the one next step', () => {
    phoneQuery(true)
    render()
    const app = host.querySelector('[data-testid="who-fixes-app-p1"]')!
    const fixers = [...app.querySelectorAll('ol > li')]
    expect(fixers.length).toBeGreaterThan(1)
    for (const f of fixers) expect(f.textContent).toMatch(/Pays: \S/)
    expect(app.textContent).toContain('Answers review findings:')
    expect(app.querySelector('[data-testid="who-fixes-app-p1-action"]')!.textContent).toMatch(/→$/)
    // Without a column header, the state is said in words.
    expect(host.querySelector('[data-testid="who-fixes-app-p3"]')!.textContent).toContain('Cannot be fixed now')
    expect(host.querySelector('[data-testid="who-fixes-app-p3-why"]')).not.toBeNull()
  })

  it('keeps the two tables from sm up', () => {
    phoneQuery(false)
    render()
    expect(host.querySelectorAll('table')).toHaveLength(2)
    expect(host.querySelector('[data-testid="who-fixes-apps"]')!.tagName).toBe('TABLE')
  })
})
