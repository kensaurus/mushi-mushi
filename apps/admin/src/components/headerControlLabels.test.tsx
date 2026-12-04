/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/headerControlLabels.test.tsx
 * PURPOSE: Header controls name their action in visible text.
 *
 * Docs (/docs-bridge) and Code size (/health?view=code) share this header.
 * An aria-label or a hover tooltip is not a visible label (report 946aacd7).
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AskMushiLauncherButton } from './AskMushiLauncherButton'
import { SearchButton } from './SearchButton'
import { HelpPopover } from './ui/help-popover'
import { HeaderContextChip } from './ui/chrome'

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

function render(node: Parameters<Root['render']>[0]) {
  act(() => root.render(node))
}

/** The word a person sees, not one hidden until a wide breakpoint or from assistive tech only. */
function visibleWord(text: string): HTMLElement | undefined {
  return [...container.querySelectorAll('span, button')].find((el) => {
    if (el.textContent?.trim() !== text) return false
    if (el.getAttribute('aria-hidden') === 'true') return false
    const cls = (el as HTMLElement).className.split(/\s+/)
    if (cls.includes('hidden') || cls.includes('sr-only')) return false
    return true
  }) as HTMLElement | undefined
}

describe('header controls have visible action labels', () => {
  it('the search control says Search, not only at xl', () => {
    render(createElement(SearchButton))
    expect(visibleWord('Search')).toBeDefined()
  })

  it('Ask Mushi says Ask Mushi on the button', () => {
    render(createElement(AskMushiLauncherButton, { onClick: () => {} }))
    expect(visibleWord('Ask Mushi')).toBeDefined()
  })

  it('the desktop toolbar names Activity and Shortcuts in the button, not only in aria-label', () => {
    const layout = readFileSync(resolve(__dirname, 'Layout.tsx'), 'utf8')
    const toolbar = layout.slice(layout.indexOf('aria-label="Toolbar"'), layout.indexOf('<VersionBadge'))
    expect(toolbar).toContain('>Activity<')
    expect(toolbar).toContain('>Shortcuts<')
    expect(toolbar).not.toMatch(/className="relative h-8 w-8 p-0/)
    expect(toolbar).not.toMatch(/className="h-8 w-8 p-0/)
  })

  it('How this page works stays visible below sm', () => {
    render(createElement(HelpPopover, { title: 'About this page', children: 'Body' }))
    expect(visibleWord('How this page works')).toBeDefined()
  })

  it('a switcher chip shows its action word next to the icon', () => {
    render(
      createElement(HeaderContextChip, {
        kicker: 'Team',
        icon: createElement('svg', { 'aria-hidden': true }),
        label: 'Personal workspace',
      }),
    )
    expect(visibleWord('Team')).toBeDefined()
    expect(container.querySelector('button')?.textContent).toContain('Personal workspace')
  })

  it('the app switcher passes a visible App kicker', () => {
    const project = readFileSync(resolve(__dirname, 'ProjectSwitcher.tsx'), 'utf8')
    expect(project).toContain('kicker="App"')
  })
})
