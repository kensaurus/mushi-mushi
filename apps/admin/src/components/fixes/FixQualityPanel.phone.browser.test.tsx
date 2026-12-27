/**
 * @vitest-environment jsdom
 *
 * A fix's quality panel on a phone (post-r2 Q3b, lost once in the release 5 merge and restored in
 * 094fadaff): a check whose detail names a long file path must wrap inside the panel, not push the
 * page sideways. The jsdom test in FixQualityPanel.test.tsx can only see a class name; this one
 * measures the real layout.
 *
 * HOW: FixQualityPanel is rendered in jsdom with a mocked API, then the markup is loaded into
 * headless Chromium with the admin's own compiled Tailwind CSS (src/index.css through
 * @tailwindcss/vite) and measured, as in PipelinePace.phone.browser.test.tsx.
 *
 * Runs only with MUSHI_ADMIN_BROWSER_TESTS=1 (it launches Chromium), so `pnpm test` stays
 * browser-free:
 *   MUSHI_ADMIN_BROWSER_TESTS=1 pnpm --filter @mushi-mushi/admin exec vitest run src/components/fixes/FixQualityPanel.phone.browser.test.tsx
 */

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import type { Browser } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))

import { FixQualityPanel } from './FixQualityPanel'

const enabled = process.env.MUSHI_ADMIN_BROWSER_TESTS === '1'

/** The smallest common phone, the phone the console is checked at, and the last width below `sm`. */
const WIDTHS = [320, 390, 639]
/** Page side padding at phone widths (Layout's px-3). */
const PAD = 12
/** One unbroken token, longer than a 320 px column at any font size the panel uses. */
const LONG_PATH = 'packages/server/supabase/functions/_shared/quality-gate-screens-branch-capture-comparison-helpers.ts'

const VIEW = {
  madeBy: { agent: 'cursor', model: 'grok-4.7-xhigh', lane: 'solo-boss' },
  quality: {
    verdict: 'needs_you',
    reasons: [`A banned pattern was added in ${LONG_PATH}.`],
    checks: [
      { id: 'design_rules', status: 'needs_person', label: 'Design rules: 1 broken', detail: `A hex colour was added in ${LONG_PATH}:42.` },
      { id: 'model', status: 'pass', label: 'Model: grok-4.7-xhigh', detail: '' },
    ],
    notChecked: [],
    uiTouched: true,
    model: 'grok-4.7-xhigh',
    agent: 'cursor',
    headSha: 'abcdef1234567',
    approvedAt: null,
    approvedBy: null,
    evaluatedAt: '2026-12-05T01:00:00Z',
  },
  policy: { mode: 'block', uiModels: ['grok-4.7-*'], scoreDrop: 1, requireScreens: false, bannedPatterns: [] },
  installed: true,
  merged: false,
  mergedVia: null,
  revert: null,
  canRevert: false,
}

async function renderMarkup(): Promise<string> {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  mocks.apiFetch.mockResolvedValue({ ok: true, data: VIEW })
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(FixQualityPanel, { fixId: 'f1' })))
  })
  for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve() })
  const html = container.innerHTML
  act(() => root.unmount())
  container.remove()
  return html
}

async function compileAdminCss(): Promise<string> {
  const { createServer } = await import('vite')
  const { default: tailwindcss } = await import('@tailwindcss/vite')
  const { resolve } = await import('node:path')
  const server = await createServer({
    configFile: false,
    root: resolve(__dirname, '../../..'),
    plugins: [tailwindcss()],
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom',
    logLevel: 'error',
  })
  try {
    const mod = (await server.ssrLoadModule('/src/index.css?inline')) as { default: string }
    return mod.default
  } finally {
    await server.close()
  }
}

describe.skipIf(!enabled)('Fix quality panel on a phone (real browser)', () => {
  let browser: Browser
  let html = ''
  let css = ''

  beforeAll(async () => {
    html = await renderMarkup()
    css = await compileAdminCss()
    const { chromium } = await import('playwright')
    const channel = process.env.MUSHI_ADMIN_BROWSER_CHANNEL
    browser = await chromium.launch(channel ? { channel } : {})
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
  })

  it('renders the check that names the long path', () => {
    expect(html).toContain('data-testid="fix-quality-check-design_rules"')
    expect(html).toContain(LONG_PATH)
  })

  it.each(WIDTHS)('at %i px the long path wraps inside the panel and the page does not scroll sideways', async (width) => {
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    try {
      await page.setContent(
        `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><style>${css}</style></head>` +
          `<body style="margin:0"><main style="padding:0 ${PAD}px">${html}</main></body></html>`,
      )
      const m = await page.evaluate(() => {
        const main = document.querySelector('main')!
        const right = main.getBoundingClientRect().right - parseFloat(getComputedStyle(main).paddingRight)
        const outside = [...main.querySelectorAll<HTMLElement>('*')]
          .filter((el) => el.getBoundingClientRect().right > right + 0.5)
          .map((el) => `${el.tagName.toLowerCase()}[${el.getAttribute('data-testid') ?? ''}] "${(el.textContent ?? '').slice(0, 40)}"`)
        const detail = document.querySelector<HTMLElement>('[data-testid="fix-quality-check-design_rules"] p')
        return {
          outside,
          pageScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          detailOverflow: detail ? detail.scrollWidth - detail.clientWidth : -1,
        }
      })
      expect(m.outside).toEqual([])
      expect(m.pageScroll).toBe(0)
      expect(m.detailOverflow).toBe(0)
    } finally {
      await page.close()
    }
  })
})
