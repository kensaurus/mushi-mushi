/**
 * @vitest-environment jsdom
 *
 * How much of a phone's glass works each shared control (owner's phone review, 2026-12-24): 44 × 44 px,
 * the size of a thumb, without a bigger look (styles/base-and-density.css `.tap`). A box says nothing
 * about that: a strip that cuts off, or a neighbour on top, takes taps away. So this asks the browser
 * what a finger would hit, pixel by pixel out from each control's centre.
 *
 * HOW: rendered in jsdom, then loaded into headless Chromium as a phone (touch, 390 px) with the admin's
 * own compiled Tailwind CSS, as in SegmentedControl.phone.browser.test.tsx. Runs only with
 * MUSHI_ADMIN_BROWSER_TESTS=1 (it launches Chromium):
 *   MUSHI_ADMIN_BROWSER_TESTS=1 pnpm --filter @mushi-mushi/admin exec vitest run src/components/ui/tap.phone.browser.test.tsx
 */

import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import type { Browser } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { MoreActionsMenu } from '../signal/MoreActionsMenu'
import { TabbedSubNav } from '../TabbedSubNav'
import { CopyButton, InfoHint } from './fields'
import { Btn, FilterSelect, Input, SegmentedControl, SelectField, Toggle } from './forms'
import { HelpNote } from './HelpNote'
import { HelpPopover } from './help-popover'
import { FilterChip } from './misc'

const enabled = process.env.MUSHI_ADMIN_BROWSER_TESTS === '1'
const none = () => {}
const VIEWS = [{ id: 'one', label: 'First' }, { id: 'two', label: 'Second' }] as const

/** Every shared control, each on its own with room around it. */
const CONTROLS: Record<string, ReactNode> = {
  'segmented control': <SegmentedControl value="one" options={VIEWS} onChange={none} ariaLabel="View" />,
  'small segmented control': <SegmentedControl value="one" options={VIEWS} onChange={none} ariaLabel="View" size="sm" />,
  'page tabs': <SegmentedControl value="one" options={VIEWS} onChange={none} ariaLabel="Section" appearance="tabs" />,
  'page tabs that are links': <TabbedSubNav ariaLabel="Sections" tabs={[{ to: '/one', label: 'First' }, { to: '/two', label: 'Second' }]} />,
  'more actions': <MoreActionsMenu label="Row" testId="more" actions={[{ key: 'remove', label: 'Remove', onSelect: none }]} />,
  '(i) beside a number': <InfoHint content="Counted from the reports of this week." />,
  '(i) beside a line': <HelpNote lead="Send one report first.">Then come back here.</HelpNote>,
  '(i) with its words': <HelpNote>Counted from the reports.</HelpNote>,
  help: <HelpPopover label="Help" title="About this page">Words</HelpPopover>,
  'copy button': <CopyButton value="abc" />,
  'small button': <Btn size="sm" variant="ghost">Go</Btn>,
  button: <Btn variant="primary">Go</Btn>,
  switch: <Toggle ariaLabel="On" checked onChange={none} />,
  field: <Input label="Name" />,
  choice: <SelectField label="Role"><option>Owner</option></SelectField>,
  'filter choice': <FilterSelect label="Status" options={['open', 'closed']} />,
}

function render(node: ReactNode): string {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => root.render(<MemoryRouter initialEntries={['/one']}>{node}</MemoryRouter>))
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

/** Runs in the page: how far a tap may land from the middle of each control and still work it. */
function reach() {
  return [...document.querySelectorAll<HTMLElement>('main :is(a[href], button, summary, input, select)')].map((el) => {
    el.scrollIntoView({ block: 'center', behavior: 'instant' })
    const box = el.getBoundingClientRect()
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    const mine = (px: number, py: number) => {
      const hit = document.elementFromPoint(px, py)
      return hit !== null && (hit === el || el.contains(hit))
    }
    const run = (dx: number, dy: number) => {
      let n = 0
      while (n < 60 && mine(x + dx * (n + 1), y + dy * (n + 1))) n++
      return n
    }
    const here = mine(x, y) ? 1 : 0
    return {
      control: el.closest('[data-case]')?.getAttribute('data-case') ?? '',
      name: (el.getAttribute('aria-label') ?? el.textContent ?? '').trim(),
      width: here && run(-1, 0) + run(1, 0) + 1,
      height: here && run(0, -1) + run(0, 1) + 1,
    }
  })
}

describe.skipIf(!enabled)('what a thumb can hit on a phone (real browser)', () => {
  let browser: Browser
  let css = ''

  beforeAll(async () => {
    css = await compileAdminCss()
    const { chromium } = await import('playwright')
    const channel = process.env.MUSHI_ADMIN_BROWSER_CHANNEL
    browser = await chromium.launch(channel ? { channel } : {})
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
  })

  async function measure(body: string, styles = css) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    try {
      await page.setContent(
        `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles}</style></head>` +
          `<body style="margin:0"><main style="padding:0 40px">${body}</main></body></html>`,
      )
      return await page.evaluate(reach)
    } finally {
      await page.close()
    }
  }

  const spaced = () => Object.entries(CONTROLS).map(([name, node]) => `<div data-case="${name}" style="padding:40px 0">${render(node)}</div>`).join('')
  const short = (all: Awaited<ReturnType<typeof measure>>) => all.filter((c) => c.width < 44 || c.height < 44)

  it('every shared control takes a tap 44 px wide and tall', async () => {
    const all = await measure(spaced())
    expect([...new Set(all.map((c) => c.control))].sort()).toEqual(Object.keys(CONTROLS).sort())
    expect(short(all)).toEqual([])
  })

  it('the measurement sees a control that lost its tap area', async () => {
    const all = await measure(spaced(), `${css}\nmain *::after { content: none !important; }`)
    expect(new Set(short(all).map((c) => c.control))).toEqual(new Set(Object.keys(CONTROLS).filter((name) => !['field', 'choice', 'filter choice'].includes(name))))
  })

  it('chips stand 6 px apart and wrap: each still has 44 px of its own', async () => {
    const chips = ['Open', 'Being fixed', 'Closed', 'Critical', 'High', 'Medium', 'Low'].map((label) => <FilterChip key={label} label={label} active={false} onClick={none} />)
    // Room above, as in the cases before: at the top of the page the screen's edge takes 2 px of the first row.
    const all = await measure(`<div data-case="chips" style="padding:40px 0">${render(<div className="flex flex-wrap gap-1.5">{chips}</div>)}</div>`)
    expect(all).toHaveLength(7)
    expect(all.filter((c) => c.height < 44)).toEqual([])
  })
})
