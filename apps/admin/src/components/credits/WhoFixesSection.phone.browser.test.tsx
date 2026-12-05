/**
 * @vitest-environment jsdom
 *
 * /credits#who-fixes on a phone (W3, 2026-12-05), measured in a real browser: at 390 px the apps
 * table was 800 px wide (min-w-200) and the accounts table 640 px (min-w-160), so who pays and the
 * next step sat off screen. Now nothing on the section scrolls sideways, and every payer line and
 * next-step link is inside the screen.
 *
 * HOW: as FixesTable.phone.browser.test.tsx: render in jsdom with the phone query matching, then
 * load the markup into headless Chromium with the admin's own compiled Tailwind CSS and measure.
 * Runs only with MUSHI_ADMIN_BROWSER_TESTS=1 (it launches Chromium):
 *   MUSHI_ADMIN_BROWSER_TESTS=1 pnpm --filter @mushi-mushi/admin exec vitest run src/components/credits/WhoFixesSection.phone.browser.test.tsx
 */

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Browser } from 'playwright'
import { MemoryRouter } from 'react-router-dom'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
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

const enabled = process.env.MUSHI_ADMIN_BROWSER_TESTS === '1'
const WIDTHS = [320, 390, 639]
/** Page side padding at phone widths (Layout's px-3). */
const PAD = 12

function renderMarkup(): string {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = ((q: string) => ({
    matches: /max-width:\s*639/.test(q),
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  })) as unknown as typeof window.matchMedia
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(
      createElement(MemoryRouter, null, createElement(WhoFixesSection, { data: WHO_FIXES_PHONE, lanes: null, now: new Date('2026-12-05T05:00:30Z') })),
    )
  })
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

interface Measured {
  overflow: { px: number; what: string }
  mainRight: number
  /** Payer lines and next-step links whose right edge is past the screen, or that are not there. */
  outside: string[]
  payers: number
  actions: number
}

describe.skipIf(!enabled)('who fixes your bugs on a phone (real browser)', () => {
  let browser: Browser
  let html = ''
  let css = ''

  beforeAll(async () => {
    html = renderMarkup()
    css = await compileAdminCss()
    const { chromium } = await import('playwright')
    const channel = process.env.MUSHI_ADMIN_BROWSER_CHANNEL
    browser = await chromium.launch(channel ? { channel } : {})
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
  })

  async function measure(width: number): Promise<Measured> {
    const page = await browser.newPage({ viewport: { width, height: 1200 } })
    try {
      await page.setContent(
        `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><style>${css}</style></head>` +
          `<body style="margin:0"><main style="padding:0 ${PAD}px">${html}</main></body></html>`,
      )
      return await page.evaluate(() => {
        const main = document.querySelector('main')!
        let worst = { px: 0, what: '' }
        for (const el of main.querySelectorAll<HTMLElement>('*')) {
          const over = el.scrollWidth - el.clientWidth
          const ox = getComputedStyle(el).overflowX
          if (over > 1 && (ox === 'auto' || ox === 'scroll') && over > worst.px) {
            worst = { px: over, what: `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)}` }
          }
        }
        const mainBox = main.getBoundingClientRect()
        const mainRight = mainBox.right - parseFloat(getComputedStyle(main).paddingRight)
        // Who pays: the phone rows' "Pays:" lines, or the table's payer column cells.
        const payerEls = [
          ...[...main.querySelectorAll<HTMLElement>('[data-testid^="who-fixes-app-"] li span')].filter((s) => /^Pays: /.test(s.textContent ?? '')),
          ...[...main.querySelectorAll<HTMLElement>('table[data-testid="who-fixes-apps"] tbody tr > td:nth-child(4) li')],
        ]
        const actionEls = [...main.querySelectorAll<HTMLElement>('[data-testid$="-action"]')]
        const outside = [...payerEls, ...actionEls]
          .filter((el) => {
            const r = el.getBoundingClientRect()
            return r.width === 0 || r.right > mainRight + 0.5 || r.left < mainBox.left - 0.5
          })
          .map((el) => (el.textContent ?? '').trim().slice(0, 40))
        return { overflow: worst, mainRight, outside, payers: payerEls.length, actions: actionEls.length }
      })
    } finally {
      await page.close()
    }
  }

  it.each(WIDTHS)('at %ipx nothing scrolls sideways, and who pays and the next step are on screen', async (width) => {
    const m = await measure(width)
    expect(m.overflow.px, `sideways scroll in ${m.overflow.what}`).toBeLessThanOrEqual(1)
    expect(m.payers, 'payer lines rendered').toBeGreaterThan(0)
    expect(m.actions, 'one next step per app').toBe(2)
    expect(m.outside, 'payer lines or next steps past the screen').toEqual([])
  })
})
