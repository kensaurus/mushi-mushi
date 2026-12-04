/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/CopyViewLinkButton.browser.test.tsx
 * PURPOSE: The copy-link button carries its full name as visible text
 *          ("Copy link to this page" on an unfiltered URL, "Copy link to
 *          this filtered view" on Code size), so it is wider than the old
 *          icon. This proves, in a real browser, that a crowded page header
 *          still fits: the whole button and every neighbouring action stay
 *          inside the header, nothing overlaps, the label is not clipped
 *          and the button's own pixels receive the click.
 *          The Docs page and the filtered Code size page are measured too,
 *          at phone widths and on either side of the desktop breakpoint
 *          (md, 768px), inside the real page column (sidebar open from md).
 *
 * HOW: the real PageHeaderBar (help popover, copy link, three actions) is
 * rendered in jsdom, its markup is loaded into headless Chromium with the
 * admin's own compiled Tailwind CSS (src/index.css through @tailwindcss/vite),
 * and the boxes are measured at each width.
 *
 * Runs only with MUSHI_ADMIN_BROWSER_TESTS=1 (launches Chromium; same gate
 * pattern as packages/ux's *.browser.test.ts), so the default `pnpm test`
 * stays browser-free:
 *   MUSHI_ADMIN_BROWSER_TESTS=1 pnpm --filter @mushi-mushi/admin exec vitest run src/components/CopyViewLinkButton.browser.test.tsx
 * Set MUSHI_ADMIN_BROWSER_CHANNEL=chrome (or msedge) to use an installed
 * browser instead of Playwright's downloaded Chromium.
 */

import { act, createElement, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Browser } from 'playwright'
import { MemoryRouter } from 'react-router-dom'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PageHeaderBar } from './PageHeaderBar'
import { PageHelpProvider } from '../lib/pageHelpContext'
import { PAGE_SHELL_CLASS } from '../lib/pageLayout'

// The real Docs and Code size pages render their headers here. The session,
// the app switcher and the page data sit outside that header: the session is
// still loading, the switcher lives in the shell, and the page data is still
// loading. Those modules also import workspace builds the header does not need.
vi.mock('../lib/auth', () => ({
  useAuth: () => ({ session: null, loading: true }),
}))
vi.mock('./ProjectSwitcher', () => ({
  ProjectSwitcher: () => null,
  useActiveProjectId: () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
}))
vi.mock('../lib/usePageData', () => ({
  usePageData: () => ({
    data: null,
    loading: true,
    error: null,
    errorCode: null,
    errorMessage: null,
    requestId: null,
    errorEndpoint: null,
    isValidating: false,
    lastFetchedAt: null,
    reload: () => {},
  }),
}))

const enabled = process.env.MUSHI_ADMIN_BROWSER_TESTS === '1'

// The phone widths the header comments name (390px), the smallest common
// phone (320px), the `sm` breakpoint where the actions move onto the title
// row, and a tablet width.
const WIDTHS = [320, 360, 390, 640, 768, 1024]

// Phone widths the header comments name, and the desktop chrome breakpoint
// (md / 48rem). 767 is the last phone width. 768 is where the sidebar opens
// and the page column narrows. 800 is just past that edge.
const REAL_HEADER_WIDTHS = [320, 390, 767, 768, 800]

/** A real project id, so Code size renders the header it shows for an app. */
const CODE_SIZE_PROJECT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const CODE_SIZE_PATH = `/health?view=code&project=${CODE_SIZE_PROJECT}`

interface Box {
  name: string
  left: number
  right: number
  top: number
  bottom: number
}

interface Measured {
  header: Box
  headerOverflowX: number
  copy: Box
  copyText: string
  copyLabel: Box
  copyClipped: boolean
  copyHitsSelf: boolean
  actions: Box[]
}

function renderHeaderMarkup(): string {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  })) as unknown as typeof window.matchMedia
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const action = (label: string) =>
    createElement(
      'button',
      {
        key: label,
        type: 'button',
        className:
          'inline-flex h-7 items-center rounded-md border border-edge-subtle px-2 text-xs whitespace-nowrap',
      },
      label,
    )
  act(() => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/reports'] },
        createElement(
          PageHeaderBar,
          {
            title: 'Bugs',
            projectScope: 'A fairly long app name',
            helpTitle: 'About bugs',
            helpWhatIsIt: 'Every bug your end-users flagged.',
          },
          action('Updated 2 min ago'),
          action('Filters'),
          action('New report'),
        ),
      ),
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

const overlaps = (a: Box, b: Box) =>
  a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5

interface ControlBox extends Box {
  text: string
  labelVisible: boolean
  clipped: boolean
  hitsSelf: boolean
}

interface RealMeasured {
  pageOverflowX: number
  headerOverflowX: number
  viewportWidth: number
  header: Box
  title: string
  titleBox: Box
  help: ControlBox | null
  copy: ControlBox | null
  actions: ControlBox[]
  sections: Box | null
}

/**
 * The header element the Docs page and the filtered Code size page actually
 * render. Code size is the Health hub's code view: its section bar is claimed
 * into the header, and `?view=code` makes the copy control say "filtered view".
 */
async function renderRealHeaders(): Promise<{ docs: string; codeSize: string }> {
  const previousFetch = globalThis.fetch
  const startUrl = window.location.href
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch
  try {
    const [{ DocsBridgePage }, { CodeHealthPage }, { HealthSectionsBar }, { PageHeaderTabsProvider }] = await Promise.all([
      import('../pages/DocsBridgePage'),
      import('../pages/CodeHealthPage'),
      import('./health/HealthSectionsBar'),
      import('./PageHeaderTabs'),
    ])
    const docs = mountHeader('/docs-bridge', createElement(DocsBridgePage))
    window.history.replaceState(null, '', CODE_SIZE_PATH)
    const codeSize = mountHeader(
      CODE_SIZE_PATH,
      createElement(
        'div',
        { className: 'flex w-full min-w-0 flex-col gap-3' },
        createElement(PageHeaderTabsProvider, {
          tabs: createElement(HealthSectionsBar, {
            tabLabels: { overview: 'Overview', llm: 'AI calls', cron: 'Scheduled jobs', activity: 'Recent traces' },
          }),
          children: createElement(CodeHealthPage),
        }),
      ),
    )
    return { docs, codeSize }
  } finally {
    globalThis.fetch = previousFetch
    window.history.replaceState(null, '', startUrl)
  }
}

function mountHeader(path: string, page: ReactElement): string {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(
      createElement(PageHelpProvider, null, createElement(MemoryRouter, { initialEntries: [path] }, page)),
    )
  })
  const header = container.querySelector('[data-page-header]')
  const text = header?.textContent ?? container.textContent ?? ''
  if (!header) throw new Error(`no page header for ${path}: ${text.slice(0, 240)}`)
  if (path.startsWith('/docs-bridge')) {
    if (header.querySelector('button[aria-label^="Copy link"]')) throw new Error('docs header rendered a copy control')
    if (!text.includes('Docs bridge') || !text.includes('How this page works')) {
      throw new Error(`docs header is missing its title or help label: ${text.slice(0, 240)}`)
    }
  }
  if (path.startsWith('/health')) {
    if (!header.querySelector('[data-testid="health-sections"]')) throw new Error('code size header did not claim its section bar')
    if (!text.includes('Code size') || !text.includes('Copy link to this filtered view') || !text.includes('How this page works')) {
      throw new Error(`code size header is missing a label: ${text.slice(0, 240)}`)
    }
  }
  const html = header.outerHTML
  act(() => root.unmount())
  container.remove()
  return html
}

/** Docs and Code size sit in Layout's column: no sidebar below md, a 240px rail from md, standard page padding. */
function shellDocument(css: string, markup: string): string {
  return (
    `<!doctype html><html lang="en" data-theme="dark"><head><meta charset="utf-8"><style>${css}</style></head>` +
    `<body style="margin:0"><div class="flex w-full min-w-0">` +
    `<aside class="hidden md:flex w-60 shrink-0"></aside>` +
    `<div class="min-w-0 flex-1"><div class="${PAGE_SHELL_CLASS.standard}">${markup}</div></div>` +
    `</div></body></html>`
  )
}

describe.skipIf(!enabled)('copy-link button in a crowded header (real browser)', () => {
  let browser: Browser
  let html = ''
  let docsHtml = ''
  let codeSizeHtml = ''
  let css = ''

  beforeAll(async () => {
    html = renderHeaderMarkup()
    const real = await renderRealHeaders()
    docsHtml = real.docs
    codeSizeHtml = real.codeSize
    css = await compileAdminCss()
    const { chromium } = await import('playwright')
    const channel = process.env.MUSHI_ADMIN_BROWSER_CHANNEL
    browser = await chromium.launch(channel ? { channel } : {})
  }, 180_000)

  afterAll(async () => {
    await browser?.close()
  })

  async function measure(width: number): Promise<Measured> {
    const page = await browser.newPage({ viewport: { width, height: 800 } })
    try {
      await page.setContent(
        `<!doctype html><html lang="en" data-theme="dark"><head><meta charset="utf-8"><style>${css}</style></head>` +
          `<body style="margin:0"><main style="padding:0 12px">${html}</main></body></html>`,
      )
      return await page.evaluate(() => {
        const box = (el: Element, name: string) => {
          const r = el.getBoundingClientRect()
          return { name, left: r.left, right: r.right, top: r.top, bottom: r.bottom }
        }
        const header = document.querySelector('[data-page-header]')!
        const copy = document.querySelector('button[aria-label^="Copy link to this"]') as HTMLElement
        const label = copy.querySelector('span')!
        const r = copy.getBoundingClientRect()
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        const actions = [...header.querySelectorAll('button, a')]
          .filter((el) => el !== copy)
          .map((el) => box(el, el.getAttribute('aria-label') || el.textContent?.trim() || el.tagName))
        return {
          header: box(header, 'header'),
          headerOverflowX: header.scrollWidth - header.clientWidth,
          copy: box(copy, 'copy link'),
          copyText: copy.innerText.trim(),
          copyLabel: box(label, 'label'),
          copyClipped: copy.scrollWidth > copy.clientWidth || copy.scrollHeight > copy.clientHeight,
          copyHitsSelf: hit !== null && copy.contains(hit),
          actions,
        }
      })
    } finally {
      await page.close()
    }
  }

  it.each(WIDTHS)('at %ipx the whole header fits and every action stays usable', async (width) => {
    const m = await measure(width)

    expect(m.headerOverflowX, 'header scrolls sideways').toBeLessThanOrEqual(0)

    // The labelled button: visible, whole, one line, a full 28px target.
    expect(m.copyText).toBe('Copy link to this page')
    expect(m.copyClipped, 'label clipped inside the button').toBe(false)
    expect(m.copy.bottom - m.copy.top).toBeGreaterThanOrEqual(28)
    expect(m.copy.right - m.copy.left).toBeGreaterThanOrEqual(m.copyLabel.right - m.copyLabel.left + 16)
    expect(m.copy.left).toBeGreaterThanOrEqual(m.header.left - 0.5)
    expect(m.copy.right).toBeLessThanOrEqual(m.header.right + 0.5)
    expect(m.copyHitsSelf, 'something covers the copy-link button').toBe(true)

    // Every neighbouring action (help, the three page actions) stays inside
    // the header and none of them overlaps another or the copy-link button.
    expect(m.actions.length).toBeGreaterThanOrEqual(4)
    const all = [m.copy, ...m.actions]
    for (const a of m.actions) {
      expect(a.left, `${a.name} left`).toBeGreaterThanOrEqual(m.header.left - 0.5)
      expect(a.right, `${a.name} right`).toBeLessThanOrEqual(m.header.right + 0.5)
    }
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        expect(overlaps(all[i], all[j]), `${all[i].name} overlaps ${all[j].name}`).toBe(false)
      }
    }
  })

  async function measureReal(markup: string, width: number): Promise<RealMeasured> {
    const page = await browser.newPage({ viewport: { width, height: 800 } })
    try {
      await page.setContent(shellDocument(css, markup))
      await page.evaluate(async () => {
        if (document.fonts?.ready) await document.fonts.ready
      })
      return await page.evaluate(() => {
        const box = (el: Element, name: string) => {
          const r = el.getBoundingClientRect()
          return { name, left: r.left, right: r.right, top: r.top, bottom: r.bottom }
        }
        const read = (el: HTMLElement) => {
          const label = [...el.querySelectorAll('span')].find(
            (s) => s.getAttribute('aria-hidden') !== 'true' && (s.textContent || '').trim(),
          ) as HTMLElement | undefined
          const er = el.getBoundingClientRect()
          const lr = label ? label.getBoundingClientRect() : er
          const style = getComputedStyle(label ?? el)
          const hit = document.elementFromPoint(er.left + er.width / 2, er.top + er.height / 2)
          const shown =
            style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            Number(style.opacity) > 0 &&
            lr.width > 1 &&
            lr.height > 1
          const labelInside =
            !label ||
            (lr.left >= er.left - 0.5 && lr.right <= er.right + 0.5 && lr.top >= er.top - 0.5 && lr.bottom <= er.bottom + 0.5)
          // The unread dot is position:absolute and sticks out of the button.
          // It is not the label. Clip is the words overflowing their own box.
          const clipTarget = label ?? el
          return {
            name: el.getAttribute('aria-label') || (el.innerText || '').replace(/\s+/g, ' ').trim(),
            text: (label ? label.textContent : el.innerText || '').replace(/\s+/g, ' ').trim(),
            left: er.left,
            right: er.right,
            top: er.top,
            bottom: er.bottom,
            labelVisible: shown && labelInside,
            clipped: clipTarget.scrollWidth > clipTarget.clientWidth + 1 || clipTarget.scrollHeight > clipTarget.clientHeight + 1,
            hitsSelf: hit !== null && el.contains(hit),
          }
        }
        const header = document.querySelector('[data-page-header]') as HTMLElement
        const help = header.querySelector('[data-testid="help-popover-trigger"]') as HTMLElement | null
        const copy = header.querySelector('button[aria-label^="Copy link"]') as HTMLElement | null
        const actions = [...header.querySelectorAll('button')].filter(
          (el) => el !== help && el !== copy && !el.closest('[data-testid="health-sections"]'),
        ) as HTMLElement[]
        const sections = header.querySelector('[data-testid="health-sections"]')
        const titleEl = header.querySelector('h2') as HTMLElement
        return {
          pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          headerOverflowX: header.scrollWidth - header.clientWidth,
          viewportWidth: window.innerWidth,
          header: box(header, 'header'),
          title: (titleEl.textContent || '').replace(/\s+/g, ' ').trim(),
          titleBox: box(titleEl, 'title'),
          help: help ? read(help) : null,
          copy: copy ? read(copy) : null,
          actions: actions.map(read),
          sections: sections ? box(sections, 'sections') : null,
        }
      })
    } finally {
      await page.close()
    }
  }

  function expectReal(m: RealMeasured, width: number, spec: { title: string; copy: string | null; sections: boolean }) {
    expect(m.pageOverflowX, 'page scrolls sideways').toBeLessThanOrEqual(1)
    expect(m.headerOverflowX, 'header scrolls sideways').toBeLessThanOrEqual(1)
    expect(m.header.left).toBeGreaterThanOrEqual(-0.5)
    expect(m.header.right, 'header past the viewport').toBeLessThanOrEqual(m.viewportWidth + 0.5)
    expect(m.title).toBe(spec.title)

    const minH = width < 640 ? 40 : 28
    expect(m.help, 'help control').not.toBeNull()
    const help = m.help!
    expect(help.text).toBe('How this page works')
    expect(help.name).toContain('How this page works')
    expect(help.labelVisible, 'help label hidden').toBe(true)
    expect(help.clipped, 'help label clipped').toBe(false)
    expect(help.hitsSelf, 'help control covered').toBe(true)
    expect(help.bottom - help.top).toBeGreaterThanOrEqual(minH)

    const controls: Box[] = [m.titleBox, help]
    if (spec.copy) {
      expect(m.copy, 'copy control').not.toBeNull()
      const copy = m.copy!
      expect(copy.text).toBe(spec.copy)
      expect(copy.name).toContain(spec.copy)
      expect(copy.labelVisible, 'copy label hidden').toBe(true)
      expect(copy.clipped, 'copy label clipped').toBe(false)
      expect(copy.hitsSelf, 'copy control covered').toBe(true)
      expect(copy.bottom - copy.top).toBeGreaterThanOrEqual(minH)
      controls.push(copy)
      expect(m.actions.some((a) => a.text === 'Refresh'), 'Refresh').toBe(true)
    } else {
      expect(m.copy).toBeNull()
    }
    for (const action of m.actions) {
      expect(action.labelVisible, `${action.name} hidden`).toBe(true)
      expect(action.clipped, `${action.name} clipped`).toBe(false)
      expect(action.hitsSelf, `${action.name} covered`).toBe(true)
      expect(action.bottom - action.top, action.name).toBeGreaterThanOrEqual(minH)
      controls.push(action)
    }
    if (spec.sections) {
      expect(m.sections, 'section bar').not.toBeNull()
      controls.push(m.sections!)
    } else {
      expect(m.sections).toBeNull()
    }
    for (const control of controls) {
      expect(control.left, `${control.name} left`).toBeGreaterThanOrEqual(m.header.left - 0.5)
      expect(control.right, `${control.name} right`).toBeLessThanOrEqual(m.header.right + 0.5)
    }
    for (let i = 0; i < controls.length; i++) {
      for (let j = i + 1; j < controls.length; j++) {
        expect(overlaps(controls[i], controls[j]), `${controls[i].name} overlaps ${controls[j].name}`).toBe(false)
      }
    }
  }

  it.each(REAL_HEADER_WIDTHS)('Docs header at %ipx keeps its label visible inside the column', async (width) => {
    const m = await measureReal(docsHtml, width)
    expectReal(m, width, { title: 'Docs bridge', copy: null, sections: false })
  })

  it.each(REAL_HEADER_WIDTHS)('filtered Code size header at %ipx keeps its labels visible inside the column', async (width) => {
    const m = await measureReal(codeSizeHtml, width)
    expectReal(m, width, { title: 'Code size', copy: 'Copy link to this filtered view', sections: true })
  })
})
