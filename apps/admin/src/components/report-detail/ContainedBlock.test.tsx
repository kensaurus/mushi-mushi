/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/report-detail/ContainedBlock.test.tsx
 * PURPOSE: No card-in-card (ADR 0081, owner 2026-12-02): a ContainedBlock
 *          inside a Card draws no box of its own; a tinted one keeps its hue
 *          as a left rule; outside a card (a drawer, a modal) it keeps its box.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Card } from '../ui/layout'
import { ContainedBlock } from './ReportSurface'

const parse = (html: string) => {
  const host = document.createElement('div')
  host.innerHTML = html
  return host
}

describe('ContainedBlock', () => {
  it('keeps its box outside a card', () => {
    const block = parse(renderToStaticMarkup(<ContainedBlock label="Proposed fix">Text</ContainedBlock>)).querySelector('[data-contained]')!
    expect(block.getAttribute('data-contained')).toBe('box')
    expect(block.className).toContain('rounded-lg')
    expect(block.className).toContain('border')
  })

  it('draws no box inside a card, and keeps its label and content', () => {
    const host = parse(renderToStaticMarkup(<Card><ContainedBlock label="Proposed fix">Text</ContainedBlock></Card>))
    const block = host.querySelector('[data-contained]')!
    expect(block.getAttribute('data-contained')).toBe('flat')
    expect(block.className).not.toContain('rounded-lg')
    expect(block.className).not.toMatch(/\bbg-/)
    expect(block.className).not.toMatch(/\bborder\b/)
    expect(block.textContent).toBe('Proposed fixText')
  })

  it('keeps a tinted block\'s meaning inside a card as a rule in its hue, not a fill', () => {
    const block = parse(renderToStaticMarkup(<Card elevated><ContainedBlock tone="warn">Careful</ContainedBlock></Card>)).querySelector('[data-contained]')!
    expect(block.className).toContain('border-l-2')
    expect(block.className).toContain('border-warn/60')
    expect(block.className).not.toContain('bg-warn-muted')
  })

  it('keeps the box inside a card when asked to', () => {
    const block = parse(renderToStaticMarkup(<Card><ContainedBlock boxed>Log</ContainedBlock></Card>)).querySelector('[data-contained]')!
    expect(block.getAttribute('data-contained')).toBe('box')
  })
})
