// @vitest-environment jsdom
/**
 * Btn kinds (ADR 0130): a button that does something has a solid cell, one that only opens or
 * closes has none, destructive is dashed, and the accessible name never changes.
 */
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BUTTON_KINDS, installButtonPress, type ButtonKind } from '../../lib/buttonKind'
import { Btn, IntentDot, Toggle } from './forms'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let host: HTMLElement | null = null
/** Render into a fresh host, replacing the last one. */
function show(ui: ReactNode): HTMLElement {
  clear()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  act(() => root!.render(ui))
  return host
}
function clear() {
  if (root) act(() => root!.unmount())
  host?.remove()
  root = host = null
}
afterEach(clear)
const cell = (b: HTMLElement) => b.querySelector('span[class*="inset-y-"]')

describe('Btn kind', () => {
  it('a words-only save is round, so its check never reads as a ticked box, and a sentence link keeps its accent', () => {
    expect(show(<Btn kind="save" variant="link">Sign in with SSO</Btn>).querySelector('button > span')!.className).toContain('rounded-full')
    const link = show(<Btn kind="open" variant="linkAccent">Sign up</Btn>).querySelector('button')!
    expect(link.className).toContain('text-accent-foreground')
    expect(link.querySelector('svg')).toBeNull()
  })

  it('gives every kind that does something a cell, and only those; a Refresh is words and a bare icon', () => {
    for (const kind of Object.keys(BUTTON_KINDS) as ButtonKind[]) {
      const b = show(<Btn kind={kind} variant="ghost">Go</Btn>).querySelector('button')!
      expect(b.textContent).toBe('Go')
      expect(b.dataset.buttonKind).toBe(kind)
      expect(!!cell(b), kind).toBe(BUTTON_KINDS[kind].cell && kind !== 'bring')
      expect(b.dataset.buttonStrength).toBe(kind === 'bring' ? 'third' : 'second')
    }
  })

  it('a filled Delete exists only as a dialog confirm, so it never sits beside a filled Fix', () => {
    const strength = (variant: 'primary' | 'ghost' | 'destructive') => show(<Btn kind="destructive" variant={variant}>Delete</Btn>).querySelector('button')!.dataset.buttonStrength
    expect([strength('primary'), strength('ghost'), strength('destructive')]).toEqual(['second', 'second', 'main'])
    expect(show(<Btn kind="bring">Import CSV</Btn>).querySelector('button')!.dataset.buttonStrength).toBe('main')
  })

  it('has a real border in forced colours, 2px when it is the main one, and an outline on focus', () => {
    const cls = (ui: ReactNode) => show(ui).querySelector('button')!.className.split(/\s+/)
    expect(cls(<Btn kind="run">Run</Btn>)).toEqual(expect.arrayContaining(['forced-colors:border-2', 'forced-colors:focus-visible:outline-2']))
    expect(cls(<Btn kind="open" variant="ghost">Open</Btn>)).toContain('forced-colors:border')
    expect(cls(<Btn variant="primary">No kind</Btn>)).toContain('forced-colors:border-2')
    expect(cls(<Btn kind="quiet" variant="link">Cancel</Btn>).join(' ')).not.toContain('forced-colors:border')
  })

  it('shows the external-link icon after the words when it opens another site', () => {
    const icons = (ui: ReactNode) => show(ui).querySelectorAll('svg').length
    const link = show(<Btn kind="open" href="https://billing.example.test/portal">Manage in Stripe</Btn>)
    expect(link.querySelectorAll('svg')).toHaveLength(1)
    expect(link.querySelector('a')!.lastElementChild!.tagName).toBe('SPAN')
    expect(show(<Btn kind="open" href="#dns">Show DNS records</Btn>).querySelector('svg path')!.getAttribute('d')).toBe('m6 3 5 5-5 5')
    // A relative path stays in the console: a chevron, not the external-link icon.
    const inside = show(<Btn kind="open" href="/fixes?view=queue">Open fixes</Btn>)
    expect(inside.querySelectorAll('svg')).toHaveLength(1)
    expect(inside.querySelector('svg path')!.getAttribute('d')).toBe('m6 3 5 5-5 5')
    expect(icons(<Btn kind="open" href="mailto:help@example.test">Email us</Btn>)).toBe(1)
    expect(icons(<Btn kind="open" external>Open Stripe</Btn>)).toBe(1)
    expect(icons(<Btn kind="send" external>Add to Slack</Btn>)).toBe(2)
    expect(icons(<Btn kind="open" external>Open ↗</Btn>)).toBe(0)
  })

  it('a disabled button stays readable: grey, its label at the muted ink, never faded', () => {
    const b = show(<Btn kind="send" disabled>Post</Btn>).querySelector('button')!
    expect(b.className).toContain('disabled:opacity-100')
    expect(b.className).toContain('text-fg-muted')
    expect(b.className).not.toContain('bg-act-send')
  })

  it('a switch shows on and off in forced colours, where fills are dropped', () => {
    const track = (checked: boolean) => show(<Toggle checked={checked} onChange={() => {}} ariaLabel="x" />).querySelector('[role="switch"] > span')!.className
    expect(track(true)).toContain('forced-colors:forced-color-adjust-none')
    expect(track(true)).toContain('forced-colors:bg-[Highlight]')
    expect(track(false)).toContain('forced-colors:bg-[Canvas]')
  })

  it('a filled Open is an outline, not a fill', () => {
    const link = show(<MemoryRouter><Btn kind="open" to="/fixes">Open fixes</Btn></MemoryRouter>).querySelector('a')!
    expect(link.className).toContain('inset-ring-2')
    expect(link.className).not.toMatch(/bg-(brand|act|danger)/)
  })

  it('keeps one arrow, and the spinner takes the icon’s place', () => {
    expect(show(<Btn kind="open">Triage →</Btn>).querySelector('svg')).toBeNull()
    const busy = show(<Btn kind="run" loading>Run scan</Btn>)
    expect(busy.querySelectorAll('svg')).toHaveLength(1)
    expect(busy.querySelector('button')!.disabled).toBe(true)
  })

  it('a button without a kind looks as it did, and intent names one', () => {
    const el = show(<><Btn variant="ghost">Plain</Btn><Btn intent="fix">Fix</Btn><IntentDot intent="triage" /></>)
    const [plain, fix] = [...el.querySelectorAll('button')]
    expect(plain!.dataset.buttonKind).toBeUndefined()
    expect(fix!.dataset.buttonKind).toBe('fix')
    expect(el.querySelector('[data-intent="triage"] svg')).not.toBeNull()
  })

  it('moves the icon once on press, and not under reduced motion', () => {
    installButtonPress()
    let reduce = false
    vi.stubGlobal('matchMedia', () => ({ matches: reduce }))
    const el = show(<Btn kind="send">Merge</Btn>)
    const animate = vi.fn()
    el.querySelector<HTMLElement>('[data-button-glyph]')!.animate = animate
    const press = () => el.querySelector('button')!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    press()
    expect(animate).toHaveBeenCalledTimes(1)
    reduce = true
    press()
    expect(animate).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })
})
