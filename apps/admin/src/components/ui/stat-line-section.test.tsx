/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/ui/stat-line-section.test.tsx
 * PURPOSE: Snapshot strips as one line (ADR 0081, 2026-12-02): a tile's accent
 *          becomes a dot, its sub-line and tooltip the hover text, its link a
 *          link that says where it goes; no card around the numbers.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { StatLineSection, useStatLineItems, type StatTileLike } from './stat-line'

function Strip({ tiles, title = 'Users snapshot' }: { tiles: StatTileLike[]; title?: string }) {
  const items = useStatLineItems(tiles)
  return <StatLineSection title={title} items={items} data-testid="snap" />
}

const render = (tiles: StatTileLike[]) => {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(
    <MemoryRouter initialEntries={['/users']}>
      <Strip tiles={tiles} />
    </MemoryRouter>,
  )
  return host
}

describe('StatLineSection', () => {
  it('states each number on one line under the section name, with no card', () => {
    const host = render([
      { key: 'paid', label: 'Paid users', value: 3, accent: 'text-warn', detail: 'On a paid plan', tooltip: 'People paying now', to: '/users?plan=paid' },
      { key: 'mrr', label: 'MRR (USD)', value: '$0' },
    ])
    const section = host.querySelector('[data-testid="snap"]')!
    expect(section.querySelector('h2')!.textContent).toBe('Users snapshot')
    expect(section.className).not.toMatch(/\b(border|rounded-card|shadow-card|bg-surface)/)
    const paid = section.querySelector('[data-testid="stat-paid"]')!
    expect(paid.textContent).toContain('Paid users')
    expect(paid.textContent).toContain('3')
    expect(paid.tagName).toBe('A')
    expect(paid.getAttribute('href')).toBe('/users?plan=paid')
    expect(paid.innerHTML).toContain('On a paid plan')
    expect(paid.innerHTML).toContain('People paying now')
    expect(section.querySelector('[data-testid="stat-mrr"]')!.textContent).toContain('$0')
  })

  it('renders nothing with no numbers', () => {
    expect(render([]).querySelector('[data-testid="snap"]')).toBeNull()
  })

  it('reads a structured tile tooltip as one sentence of hover text', () => {
    const host = render([
      {
        key: 'paid',
        label: 'Paid users',
        value: 3,
        tooltip: { sections: [{ label: 'Shows', body: 'Paid seats.' }, { label: 'Counted', body: 'Now.' }], callout: { text: 'Check billing.' } },
      },
    ])
    expect(host.querySelector('[data-testid="stat-paid"]')!.getAttribute('title')).toBe('Shows: Paid seats. Counted: Now. Check billing.')
  })
})
