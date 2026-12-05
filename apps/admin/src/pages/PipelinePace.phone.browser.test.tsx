/**
 * @vitest-environment jsdom
 *
 * Fix progress's Pace row on a phone (2026-12-05): live at 390 px, "Fixes started, 24 h 26 (23 by
 * your worker, 3 by cloud agents)" was one unbreakable figure, so the page scrolled 22 px sideways.
 * The label and its number stay together; the note wraps.
 *
 * HOW: PaceRow is rendered in jsdom, then the markup is loaded into headless Chromium with the
 * admin's own compiled Tailwind CSS (src/index.css through @tailwindcss/vite) and measured, as in
 * FixesTable.phone.browser.test.tsx.
 *
 * Runs only with MUSHI_ADMIN_BROWSER_TESTS=1 (it launches Chromium), so `pnpm test` stays
 * browser-free:
 *   MUSHI_ADMIN_BROWSER_TESTS=1 pnpm --filter @mushi-mushi/admin exec vitest run src/pages/PipelinePace.phone.browser.test.tsx
 */

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Browser } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { PaceRow } from './PipelinePage'

const enabled = process.env.MUSHI_ADMIN_BROWSER_TESTS === '1'

/** The smallest common phone, the phone the console is checked at, and the last width below `sm`. */
const WIDTHS = [320, 390, 639]
/** Page side padding at phone widths (Layout's px-3). */
const PAD = 12

function renderMarkup(): string {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(
      createElement(PaceRow, {
        pace: {
          merged7: 54,
          rate: 'about 8 a day',
          waiting: 120,
          clears: '2 weeks',
          started24h: 26,
          startedBy: '23 by your worker, 3 by cloud agents',
          quietApps: ['the-wanting-mind', 'yen-yen', 'hhtp', 'lets-talk'],
        },
      }),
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
    root: resolve(__dirname, '../..'),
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

describe.skipIf(!enabled)('Fix progress pace row on a phone (real browser)', () => {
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

  it.each(WIDTHS)('at %i px nothing in the row reaches past the page column, and a label keeps its number', async (width) => {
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
        // "Fixes started, 24 h" and "26" sit on one line.
        const started = main.querySelector<HTMLElement>('[data-testid="pipeline-pace-started"] .whitespace-nowrap')
        const lines = started ? new Set([...started.querySelectorAll('span')].map((s) => Math.round(s.getBoundingClientRect().top))).size : 0
        return { outside, pageScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth, lines }
      })
      expect(m.outside).toEqual([])
      expect(m.pageScroll).toBe(0)
      expect(m.lines).toBe(1)
    } finally {
      await page.close()
    }
  })
})
