/**
 * @vitest-environment jsdom
 *
 * Ask Mushi follows the app and the overlay rules (owner 2026-12-06): no terminal theme or mono,
 * the header says "Ask Mushi", the empty state is one line and three questions as text buttons,
 * commands (the page's own actions first) are found by typing "/", and the AI disclaimer is one
 * muted line under the composer. The old drawer was a Monokai terminal with chips for commands,
 * page actions and recent threads.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const reload = vi.hoisted(() => vi.fn())

vi.mock('streamdown', () => ({ Streamdown: ({ children }: { children: unknown }) => children }))
vi.mock('../lib/supabase', () => ({ apiFetch: async () => ({ ok: true, data: { threads: [] } }) }))
vi.mock('../lib/useTheme', () => ({ useTheme: () => ({ theme: 'light', resolved: 'light' }) }))
vi.mock('../lib/askMushiStream', () => ({ isAskMushiStreamingEnabled: () => false, openAskMushiStream: vi.fn() }))
vi.mock('../lib/pageContext', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  usePageContext: () => ({
    route: '/reports',
    title: 'Reports',
    summary: '12 open reports',
    questions: ['What is new today?', 'Which reports are stuck?', 'What should I fix first?', 'A fourth question'],
    actions: [{ id: 'reload', label: 'Reload reports', run: reload }],
  }),
}))

import { AskMushiSidebar } from './AskMushiSidebar'
import { overlayProblems } from '../lib/overlayRules'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  // cmdk measures its list.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  Element.prototype.scrollIntoView ??= () => {}
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function openDrawer() {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(AskMushiSidebar, { open: true, onClose: () => {}, route: '/reports' })))
  })
  await act(async () => {})
  return document.querySelector('[data-surface="ask-mushi"]') as HTMLElement
}

describe('Ask Mushi drawer', () => {
  it('says "Ask Mushi" in the header, with no prompt glyph, route or mono', async () => {
    const drawer = await openDrawer()
    expect(drawer.querySelector('.ask-mushi-header-title')?.textContent).toBe('Ask Mushi')
    const mono = [...drawer.querySelectorAll('.font-mono')].filter((el) => !['CODE', 'KBD', 'PRE', 'SAMP'].includes(el.tagName))
    expect(mono.map((el) => el.textContent)).toEqual([])
  })

  it('opens on one line and three questions, with no chips for commands, actions or threads', async () => {
    const drawer = await openDrawer()
    const empty = drawer.querySelector('[data-testid="ask-mushi-empty"]') as HTMLElement
    expect(empty.querySelector('p')?.textContent).toBe('Ask about Reports.')
    const suggestions = [...empty.querySelectorAll<HTMLButtonElement>('[data-testid="ask-mushi-suggestion"]')]
    expect(suggestions.map((b) => b.textContent)).toEqual(['→What is new today?', '→Which reports are stuck?', '→What should I fix first?'])
    // Clickable at rest: a pointer and a hover fill, not plain text (lead 2026-12-06).
    for (const b of suggestions) expect(b.className).toMatch(/cursor-pointer.*hover:bg-surface-overlay/)
    expect(drawer.textContent).not.toMatch(/Try a command|Page actions|Resume recent|Page context/)
    const scroller = drawer.querySelector('.ask-mushi-scroll') as HTMLElement
    expect(overlayProblems(scroller, { maxWidthPx: null })).toEqual([])
  })

  it('puts the AI disclaimer under the composer, as one muted line', async () => {
    const drawer = await openDrawer()
    const textarea = drawer.querySelector('textarea')!
    const notice = drawer.querySelector('[data-ai-interaction-notice]')!
    expect(textarea.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(notice.className).toContain('text-fg-muted')
    expect(notice.textContent).toBe("AI-generated: answers from Mushi Mushi's AI, not a person.")
    // The disclosure is never cut off (v5 shot 2026-12-06: "not a …").
    expect(notice.className).not.toMatch(/\btruncate\b|line-clamp/)
    // One hairline above the composer: the drawer footer's, not a second one on the composer.
    expect(textarea.closest('.relative')!.className).not.toMatch(/border-t/)
  })

  it('offers the page actions first in the "/" menu, and runs one without sending', async () => {
    const drawer = await openDrawer()
    const textarea = drawer.querySelector('textarea')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(textarea, '/')
      textarea.setSelectionRange(1, 1)
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
      textarea.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }))
    })
    const items = [...drawer.querySelectorAll('[data-testid="ask-mushi-popover"] [cmdk-item]')]
    expect(items[0]?.textContent).toContain('/reload-reports')
    await act(async () => (items[0] as HTMLElement).click())
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('follows the app theme: no hard-coded terminal palette, monospace or inverted scheme', () => {
    const css = readFileSync(join(__dirname, '../styles/ask-mushi.css'), 'utf8')
    expect(css).not.toMatch(/#[0-9a-f]{6}\b/i)
    expect(css).not.toMatch(/ui-monospace/)
    expect(css).not.toMatch(/html\[data-theme='(light|dark)'\] \[data-surface='ask-mushi'\]\.ask-mushi-terminal/)
    expect(css).not.toMatch(/--am-scanline|repeating-linear-gradient/)
    // Shots 2026-12-06: a glow behind the empty state and tinted suggestion buttons were left.
    expect(css).not.toMatch(/radial-gradient/)
    expect(css).not.toMatch(/\.ask-mushi-scroll button\s*\{/)
    // MB-015: it forced every form control in the console dark; the theme sets color-scheme on <html>.
    expect(css).not.toMatch(/color-scheme/)
    const base = readFileSync(join(__dirname, '../styles/base-and-density.css'), 'utf8')
    expect(base).toMatch(/html\s*\{\s*color-scheme:\s*dark;\s*\}/)
    expect(base).toMatch(/html\[data-theme="light"\]\s*\{\s*color-scheme:\s*light;\s*\}/)
    expect(base).not.toMatch(/\]\s*(select|input|textarea)[^{]*\{\s*color-scheme/)
  })
})
