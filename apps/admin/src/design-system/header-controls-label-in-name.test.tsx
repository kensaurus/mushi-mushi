/**
 * @vitest-environment jsdom
 *
 * Label in Name (WCAG 2.5.3) on the controls in the chrome of every page. The signed-in Screens
 * check of 0.1.834 (run 20261211-035623-zz9a) still found axe `label-content-name-mismatch` on 64
 * of 65 pages after r8's Search fix. Four global controls showed words their name did not start
 * with:
 *   1. the logo link showed "mushimushi", named "Mushi Mushi home" (Layout.sidebarTree and
 *      TesterLayout.brand tests check it in the rendered layouts);
 *   2. the AI key chip showed "Your own AI key", named "AI runs on your own key — click for details";
 *   3. the plan badge showed "Studio · no charge", named "Admin account with Studio entitlements…";
 *   4. the app switcher showed its favicon's alt "mushi-mushi icon" before the app name.
 * Every control here must be named starting with the words it shows; a new mismatch fails.
 */
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as UseActivePlanModule from '../lib/useActivePlan'

const state = vi.hoisted(() => ({
  privacy: null as null | { data: unknown; error: string | null },
  plan: null as unknown,
}))

vi.mock('../lib/usePageData', () => ({
  usePageData: () => ({
    data: state.privacy?.data ?? null,
    loading: false,
    error: state.privacy?.error ?? null,
    errorMessage: null,
    isValidating: false,
    reload: () => {},
  }),
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../lib/useActivePlan', async (importOriginal) => ({
  ...(await importOriginal<typeof UseActivePlanModule>()),
  useActivePlan: () => ({ plan: state.plan, loading: false, error: null, reload: () => {} }),
}))

import { comparedName, labelInNameProblems, readableText } from '../lib/labelInName'
import { PrivacyPostureBadge } from '../components/PrivacyPostureBadge'
import { PlanBadge } from '../components/PlanBadge'
import { ProjectFavicon } from '../components/ProjectFavicon'
import { HeaderContextChip, headerChipName } from '../components/ui/chrome'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let container: HTMLDivElement
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root?.unmount())
  container.remove()
  root = null
  state.privacy = null
  state.plan = null
})

function render(node: ReactNode) {
  act(() => root!.render(createElement(MemoryRouter, null, node)))
}

const html = (s: string) => {
  const el = document.createElement('div')
  el.innerHTML = s
  return el
}

const plan = (over: Record<string, unknown> = {}) => ({
  planId: 'pro',
  displayName: 'Studio',
  monthlyPriceUsd: 79,
  includedReportsPerMonth: null,
  diagnosesLimit: 3000,
  diagnosesUsagePct: 4,
  usagePct: 4,
  cancelAtPeriodEnd: false,
  isPaid: true,
  overQuota: false,
  isComplimentary: false,
  ...over,
})

describe('the checker reads what axe reads', () => {
  it('two inline spans with no space between are one word: the old logo fails', () => {
    const logo = html('<a href="/" aria-label="Mushi Mushi home"><span><span>mushi</span><span>mushi</span></span></a>')
    expect(labelInNameProblems(logo)).toEqual(['a shows "mushimushi" but is named "Mushi Mushi home"'])
  })

  it("an image's alt is shown text: the old app switcher fails", () => {
    const chip = html('<button class="inline-flex" aria-label="mushi-mushi — switch app"><img alt="mushi-mushi icon" src="x.png"><span>mushi-mushi</span></button>')
    expect(labelInNameProblems(chip)).toEqual(['button shows "mushi-mushi iconmushi-mushi" but is named "mushi-mushi — switch app"'])
  })

  // Live check of 0.1.835 (axe-core 4.12 in the page): five header controls still failed, because the
  // old checker counted a flex item, or a span with a `block` class, as its own word. axe goes by
  // the tag alone, so CSS never adds a space; only a space in the markup does.
  it('flex items and block spans still run together; a space in the markup separates them', () => {
    const search = html('<button class="inline-flex" aria-label="Search (Ctrl K)"><span>Search</span><span class="flex"><kbd>Ctrl</kbd><kbd>K</kbd></span></button>')
    expect(labelInNameProblems(search)).toEqual(['button shows "SearchCtrlK" but is named "Search (Ctrl K)"'])
    const account = html('<button aria-label="ann@example.com, email — account"><span class="block">ann@example.com</span><span class="block">email</span></button>')
    expect(labelInNameProblems(account)).toEqual(['button shows "ann@example.comemail" but is named "ann@example.com, email — account"'])
    const spaced = html('<button class="inline-flex" aria-label="Search Ctrl K"><span>Search</span> <span class="flex"><kbd>Ctrl</kbd> <kbd>K</kbd></span></button>')
    expect(readableText(spaced.firstElementChild!)).toBe('Search Ctrl K')
    expect(labelInNameProblems(spaced)).toEqual([])
  })

  // Screens run 20261212-061113-ffvp (axe-core 4.14.1 on the worker): the spaced button above, named
  // "Search (Ctrl K)", failed on every page. 4.14 drops text in parentheses from the name before
  // comparing, so the name read as "Search"; 4.12 had passed it.
  it('words in parentheses in the name do not count', () => {
    const parens = html('<button aria-label="Search (Ctrl K)"><span>Search</span> <kbd>Ctrl</kbd> <kbd>K</kbd></button>')
    expect(labelInNameProblems(parens)).toEqual(['button shows "Search Ctrl K" but is named "Search (Ctrl K)"'])
    expect(comparedName('Exit focus mode (Esc (or Cmd .))')).toBe('exit focus mode')
    const hint = html('<button aria-label="Search (Ctrl K)"><span>Search</span></button>')
    expect(labelInNameProblems(hint)).toEqual([])
  })

  it('sr-only text is not on screen, so it is not shown text', () => {
    const rail = html('<a href="/settings" aria-label="AI key: Your own AI key"><span class="size-2"></span><span class="sr-only">The AI runs on a key saved for the app.</span></a>')
    expect(readableText(rail.firstElementChild!)).toBe('')
    expect(labelInNameProblems(rail)).toEqual([])
  })
})

describe('header controls on every page', () => {
  it('the AI key chip, in each of its states, and its rail form', () => {
    const cases: Array<{ data: unknown; error: string | null; shown: string }> = [
      { data: { byok_configured: true, llm_provider: 'byok' }, error: null, shown: 'Your own AI key' },
      { data: { byok_configured: false, llm_provider: 'platform' }, error: null, shown: "Mushi Mushi's AI key" },
      { data: { byok_configured: null, llm_provider: 'unknown' }, error: null, shown: 'AI key unknown' },
      { data: null, error: 'Network error', shown: 'AI key not checked' },
    ]
    for (const c of cases) {
      state.privacy = { data: c.data, error: c.error }
      render(createElement(PrivacyPostureBadge))
      const chip = container.querySelector('button')!
      expect(chip.textContent).toBe(c.shown)
      expect(chip.getAttribute('aria-label')!.startsWith(c.shown)).toBe(true)
      expect(labelInNameProblems(container)).toEqual([])
      render(createElement(PrivacyPostureBadge, { compact: true }))
      expect(labelInNameProblems(container)).toEqual([])
    }
  })

  it('the plan badge: a complimentary team, in the sidebar and the header', () => {
    state.plan = plan({ isComplimentary: true, isPaid: false, monthlyPriceUsd: 0 })
    for (const density of ['sidebar', 'header'] as const) {
      render(createElement(PlanBadge, { density }))
      const link = container.querySelector('a')!
      expect(link.getAttribute('aria-label')).toMatch(/^Studio · no charge\. Admin account with Studio entitlements\. 4% of 3,000 diagnoses used\. Open billing\.$/)
      expect(labelInNameProblems(container)).toEqual([])
    }
  })

  it('the plan badge: a paid plan, with the warning it shows read first', () => {
    for (const over of [{}, { usagePct: 85, diagnosesUsagePct: 85 }, { overQuota: true }]) {
      state.plan = plan(over)
      render(createElement(PlanBadge, { density: 'header' }))
      expect(labelInNameProblems(container)).toEqual([])
    }
    state.plan = plan({ usagePct: 85, diagnosesUsagePct: 85 })
    render(createElement(PlanBadge, { density: 'header' }))
    expect(container.querySelector('a')!.getAttribute('aria-label')).toMatch(/^Studio, 85% used\. Current plan\. /)
  })

  it('the app switcher: its favicon is decorative, so the chip shows only the app name', () => {
    const name = 'mushi-mushi'
    render(
      createElement(HeaderContextChip, {
        'aria-label': headerChipName([name], 'switch app'),
        label: createElement(
          'span',
          { className: 'inline-flex items-center gap-1.5 min-w-0' },
          createElement(ProjectFavicon, { project_id: 'p1', project_name: name, project_slug: name, icon_url: '/icon.png', size: 14 }),
          createElement('span', { className: 'truncate' }, name),
        ),
      }),
    )
    const img = container.querySelector('img')
    expect(img).not.toBeNull()
    expect(img!.getAttribute('alt')).toBe('')
    expect(container.textContent).not.toContain('icon')
    expect(labelInNameProblems(container)).toEqual([])
  })
})
