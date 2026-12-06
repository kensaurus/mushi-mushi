/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { MiniInlineBar, RecommendedAction, StatCard } from './metrics'

describe('MiniInlineBar', () => {
  it('is a named meter with range values when labeled', () => {
    const html = renderToStaticMarkup(<MiniInlineBar value={30} max={60} aria-label="Confidence" />)
    expect(html).toContain('role="meter"')
    expect(html).toContain('aria-valuenow="50"')
  })

  it('puts no range ARIA on an unlabeled bar and hides it instead', () => {
    const html = renderToStaticMarkup(<MiniInlineBar value={30} />)
    expect(html).not.toContain('aria-valuenow')
    expect(html).toContain('aria-hidden="true"')
  })
})

// A disabled "Start a fix" said why only to someone who hovered it (feedback 2026-11-22).
describe('RecommendedAction CTA note', () => {
  it('shows the note under a disabled CTA, describes the button with it, and keeps the hover text', () => {
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(
      <RecommendedAction
        title="Triage this report"
        cta={{ label: 'Start a fix', onClick: () => {}, disabled: true, title: 'Set up first: Autofix enabled.' }}
        ctaNote={<span>To start a fix: Turn on Autofix (3 of 4 done)</span>}
      />,
    )
    const button = host.querySelector('button')!
    expect(button.disabled).toBe(true)
    expect(button.title).toBe('Set up first: Autofix enabled.')
    const note = host.querySelector(`[id="${button.getAttribute('aria-describedby')}"]`)
    expect(note?.textContent).toBe('To start a fix: Turn on Autofix (3 of 4 done)')
  })

  it('renders the CTA alone without a note', () => {
    const html = renderToStaticMarkup(<RecommendedAction title="t" cta={{ label: 'Go', onClick: () => {} }} />)
    expect(html).not.toContain('aria-describedby')
  })
})

// Owner walk 2026-12-01: Screens tiles read "Show Add" to a screen reader (ADR 0078).
describe('a linked StatCard', () => {
  it('is named by its label, its value and where it goes; the hover text is hidden from assistive tech', () => {
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/screens']}>
        <StatCard label="Serious problems" value={34} detail="High impact, seen on the screen" to="/screens?causes=serious" linkText="Show the serious problems" />
      </MemoryRouter>,
    )
    const link = host.querySelector('a')!
    expect(link.getAttribute('aria-label')).toBe('Serious problems: 34. Show the serious problems')
    const swap = [...host.querySelectorAll('.stat-card-swap-secondary')]
    expect(swap.length).toBeGreaterThan(0)
    for (const el of swap) expect(el.getAttribute('aria-hidden')).toBe('true')
  })
})

// Consistency pass 2026-12-06: Card drops horizontal padding (ADR 0099), so a plain StatCard sat flush
// while a linked one kept its link's px-4; a strip of both did not line up (Tester home).
describe('StatCard inset', () => {
  it('a plain and a linked stat have the same horizontal inset, and the label fills its row', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { createElement } = await import('react')
    const { MemoryRouter } = await import('react-router-dom')
    const { StatCard } = await import('./metrics')
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(
      createElement(MemoryRouter, null,
        createElement(StatCard, { label: 'Accepted', value: '0', hint: 'all-time reports' }),
        createElement(StatCard, { label: 'Balance', value: '0 pts', hint: 'redeemable now', to: '/tester/wallet' }),
      ),
    )
    const plainInset = host.querySelector('[data-testid="stat-card-inset"]')
    const link = host.querySelector('a')
    expect(plainInset?.className.split(/\s+/)).toContain('px-4')
    expect(link?.className.split(/\s+/)).toContain('px-4')
    const plainLabel = host.querySelector('span[title="Accepted"]')
    expect(plainLabel?.className.split(/\s+/)).toContain('flex-1')
  })
})
