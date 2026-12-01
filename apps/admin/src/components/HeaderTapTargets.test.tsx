/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/HeaderTapTargets.test.tsx
 * PURPOSE: Live walk 2026-12-01 at a true 390 CSS px, after #1284: the phone
 *          header's controls were under 40 px (team chip 27, app switcher 32,
 *          search 28). Every control in that header carries a 40 px floor
 *          below `sm`, and keeps its compact desktop size from `sm` up.
 *          jsdom has no layout, so the classes are the contract.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SearchButton } from './SearchButton'
import { Btn, HeaderContextChip, HeaderContextChipLink, HeaderContextChipSkeleton } from './ui'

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
  act(() => root.render(createElement(MemoryRouter, null, node)))
}

/** A 40 px floor on phones only: a `max-sm:` height and width, never an unprefixed one. */
function expectPhoneFloor(el: Element | null, name: string) {
  expect(el, name).not.toBeNull()
  const cls = (el as HTMLElement).className.split(/\s+/)
  const tall = cls.includes('max-sm:min-h-10') || cls.includes('max-sm:h-10') || cls.includes('max-sm:size-10')
  const wide = cls.includes('max-sm:min-w-10') || cls.includes('max-sm:w-10') || cls.includes('max-sm:size-10')
  expect(tall, `${name} is 40 px tall on phones`).toBe(true)
  expect(wide, `${name} is 40 px wide on phones`).toBe(true)
  // Desktop keeps the compact size: no unprefixed 40 px utility crept in.
  expect(cls.filter((c) => /^(min-)?(h|w|size)-10$/.test(c)), `${name} desktop size`).toEqual([])
}

describe('phone header tap targets', () => {
  it('the team and app switcher chips (and their link and loading forms) are 40 px on phones', () => {
    render(
      createElement('div', null,
        createElement(HeaderContextChip, { label: 'Personal workspace', 'aria-label': 'Team: Personal workspace — switch team' }),
        createElement(HeaderContextChipLink, { to: '/projects?tab=create' }, 'No apps yet'),
        createElement(HeaderContextChipSkeleton, { label: 'Loading app' }),
      ),
    )
    const chip = container.querySelector('button[aria-label^="Team:"]')
    expectPhoneFloor(chip, 'team chip')
    // The compact desktop chip is still there from sm up.
    expect((chip as HTMLElement).className).toMatch(/(^|\s)min-h-6(\s|$)/)
    // A bare touch rule would race the phone floor on a real phone (coarse and under sm at once).
    expect((chip as HTMLElement).className.split(/\s+/)).not.toContain('pointer-coarse:min-h-8')
    expect((chip as HTMLElement).className.split(/\s+/)).toContain('sm:pointer-coarse:min-h-8')
    expectPhoneFloor(container.querySelector('a[href="/projects?tab=create"]'), 'no-apps link')
    expectPhoneFloor(container.querySelector('[aria-busy="true"]'), 'loading chip')
  })

  it('the search (command palette) button is 40 by 40 on phones and 28 px from sm up', () => {
    render(createElement(SearchButton))
    const btn = container.querySelector('button[aria-label="Open command palette"]')
    expectPhoneFloor(btn, 'search')
    expect((btn as HTMLElement).className).toMatch(/(^|\s)h-7(\s|$)/)
  })

  it('the small ghost buttons (menu, drawer close, bell, shortcuts) keep the 40 px phone floor', () => {
    render(createElement(Btn, { type: 'button', variant: 'ghost', size: 'sm', 'aria-label': 'Open navigation menu', className: 'shrink-0 h-8 w-8 p-0', children: '≡' }))
    expectPhoneFloor(container.querySelector('button[aria-label="Open navigation menu"]'), 'menu button')
  })

  it('the home mark beside the menu button is 40 px on phones', () => {
    // Layout needs auth, a router and live data to render; its phone header
    // markup is read instead (as lib/shell-chrome-static.test.ts does).
    const layout = readFileSync(resolve(__dirname, 'Layout.tsx'), 'utf8')
    const mark = /data-testid="brand-home-link-mobile"\s+className="([^"]+)"/.exec(layout)?.[1] ?? ''
    expect(mark.split(/\s+/)).toEqual(expect.arrayContaining(['size-8', 'max-sm:size-10']))
    // The phone header holds no hand-sized control without the floor.
    const header = /<header className=\{`md:hidden[\s\S]*?<\/header>/.exec(layout)?.[0] ?? ''
    expect(header).toContain('<SearchButton />')
    expect(header).toContain('<OrgSwitcher />')
    expect(header).toContain('<ProjectSwitcher />')
    expect(header).not.toMatch(/<button\b/)
  })
})
