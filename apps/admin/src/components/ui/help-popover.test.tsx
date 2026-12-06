/**
 * @vitest-environment jsdom
 */

/**
 * "How this page works" (pattern P2): the explainer opens from a header
 * button as a non-modal popover, closes on Escape, and marks the page's help
 * read the first time it opens.
 */

import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HelpPopover, PageHelpPopover } from './help-popover'
import { isPageHelpRead } from '../../lib/pageHelpRead'
import { askMushiPanel, useAskMushiPanel } from '../../lib/useAskMushiPanel'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  window.localStorage.clear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function render(el: ReactElement, path = '/judge') {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [path] }, el))
  })
}

function trigger(): HTMLButtonElement {
  return container.querySelector('[data-testid="help-popover-trigger"]') as HTMLButtonElement
}

describe('HelpPopover', () => {
  it('opens a non-modal dialog with the content and closes on Escape', async () => {
    await render(createElement(HelpPopover, { title: 'How Mushi works', children: createElement('p', null, 'Bugs in, fixes out.') }))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(trigger().getAttribute('aria-expanded')).toBe('false')

    await act(async () => trigger().click())
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog?.getAttribute('aria-modal')).toBe('false')
    expect(dialog?.textContent).toContain('Bugs in, fixes out.')
    expect(trigger().getAttribute('aria-expanded')).toBe('true')

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('closes on a click outside', async () => {
    await render(createElement(HelpPopover, { title: 'Help', children: 'Body' }))
    await act(async () => trigger().click())
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })
})

describe('PageHelpPopover', () => {
  it('shows the three help sections and marks the route read on first open', async () => {
    await render(
      createElement(PageHelpPopover, {
        title: 'About triage grading',
        whatIsIt: 'A second model grades each diagnosis.',
        useCases: ['See whether grades improve'],
        howToUse: 'Open a low grade to read why.',
      }),
    )
    // Unread, but no dot on the trigger (owner 2026-12-06: it read as a stray mark).
    expect(trigger().querySelector('.bg-brand')).toBeNull()
    expect(isPageHelpRead('judge')).toBe(false)

    await act(async () => trigger().click())
    const text = document.querySelector('[role="dialog"]')?.textContent ?? ''
    expect(text).toContain('What it is')
    expect(text).toContain('When to use it')
    expect(text).toContain('How to use it')
    expect(text).toContain('A second model grades each diagnosis.')
    expect(isPageHelpRead('judge')).toBe(true)
    expect(trigger().querySelector('.bg-brand')).toBeNull()
  })

  // Owner 2026-12-06: one place for page help, a right-side panel with the guide and related pages.
  it('opens the help panel with the sections, the page guide and the related pages', async () => {
    await render(
      createElement(PageHelpPopover, {
        title: 'About agent skills',
        whatIsIt: 'Run skills on bug reports.',
        howToUse: 'Pick a skill.',
        extra: createElement('p', null, 'How to run a skill on a bug'),
        relatedLinks: [{ to: '/fixes', label: 'Fixes' }] as never,
      }),
      '/skills',
    )
    expect(document.querySelector('[data-testid="page-help-panel"]')).toBeNull()
    await act(async () => trigger().click())
    const panel = document.querySelector('[data-testid="page-help-panel"]')!
    expect(panel.textContent).toContain('Run skills on bug reports.')
    expect(panel.querySelector('[data-testid="page-help-panel-guide"]')?.textContent).toBe('How to run a skill on a bug')
    expect(panel.querySelector('[data-testid="page-help-related"] a')?.getAttribute('href')).toBe('/fixes')
    // The console's link style, not an underlined blue browser link (lead review of the shots, 2026-12-06).
    const related = panel.querySelector('[data-testid="page-help-related"] a')!
    expect(related.className).toContain('text-fg')
    expect(related.className.split(/\s+/)).not.toContain('underline')
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
  })

  it('shares the right-hand slot with Ask Mushi: one panel at a time', async () => {
    const Probe = () => createElement('span', { 'data-testid': 'ask-state' }, useAskMushiPanel().isOpen ? 'open' : 'closed')
    const ask = () => document.querySelector('[data-testid="ask-state"]')!.textContent
    askMushiPanel.open()
    await render(createElement('div', null, createElement(PageHelpPopover, { title: 'T', whatIsIt: 'W', howToUse: 'H' }), createElement(Probe)), '/skills')
    expect(ask()).toBe('open')
    await act(async () => trigger().click())
    // Opening help closes Ask Mushi.
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    expect(ask()).toBe('closed')
    await act(async () => {
      askMushiPanel.open()
    })
    // Ask Mushi opening closes help (the drawer then plays its exit).
    expect(ask()).toBe('open')
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    await act(async () => {
      askMushiPanel.close()
    })
  })
})

// 2026-12-05: a page header shows "How this page works" on phones too; other help buttons keep the compact "?".
describe('the help label on phones', () => {
  const label = (text: string) => [...trigger().querySelectorAll('span')].find((s) => s.textContent === text)!
  it('a page header shows its label at every width', async () => {
    await render(createElement(PageHelpPopover, { title: 'T', whatIsIt: 'W', useCases: [], howToUse: 'H' }))
    expect(label('How this page works').className.split(/\s+/)).not.toContain('hidden')
  })
  it('any other help button hides its label below sm', async () => {
    await render(createElement(HelpPopover, { label: 'How workers work', title: 'T', children: 'B' }))
    expect(label('How workers work').className.split(/\s+/)).toEqual(expect.arrayContaining(['hidden', 'sm:inline']))
  })
})

// Owner 2026-12-06 (overlays): one surface, no box in a box. Inside the open help panel nothing draws
// a full border box: the sections and a page's guide are plain headed text.
describe('the help panel is one surface', () => {
  const boxes = (root: Element) =>
    [...root.querySelectorAll('*')].filter((el) => (el.getAttribute('class') ?? '').split(/\s+/).some((t) => /^border(-2)?$/.test(t))).map((el) => el.getAttribute('class'))

  it('draws no bordered box for the sections or a guide', async () => {
    const { FeatureExplainPanel } = await import('../FeatureExplainPanel')
    await render(
      createElement(PageHelpPopover, {
        title: 'T',
        whatIsIt: 'W',
        useCases: ['U'],
        howToUse: 'H',
        extra: createElement(FeatureExplainPanel, { title: 'How to run a skill on a bug', summary: 'S' }, createElement('p', null, 'Body')),
      }),
      '/skills',
    )
    await act(async () => trigger().click())
    const panel = document.querySelector('[data-testid="page-help-panel"]')!
    expect(panel.textContent).toContain('How to run a skill on a bug')
    expect(panel.querySelector('details')).toBeNull()
    expect(boxes(panel)).toEqual([])
  })

  it('the /skills guide is plain inside the panel', async () => {
    const { SkillsPipelineGuide } = await import('../skills/SkillsPipelineGuide')
    const { InHelpPanelContext } = await import('./help-popover')
    await render(createElement(InHelpPanelContext.Provider, { value: true }, createElement(SkillsPipelineGuide, {})), '/skills')
    expect(boxes(container)).toEqual([])
  })
})
