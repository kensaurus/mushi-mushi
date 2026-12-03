/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/report-detail/ContainedBlock.test.tsx
 * PURPOSE: No card-in-card (ADR 0081) and no boxes at all (ADR 0099, owner
 *          2026-12-02: "stop using rounded container and nested container
 *          everywhere"): a ContainedBlock draws no box, inside a card, outside
 *          one or in a modal; a tinted one keeps its hue as a left rule; only
 *          `boxed` (a code well) draws a frame.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Modal } from '../Modal'
import { Card } from '../ui/layout'
import { ContainedBlock } from './ReportSurface'

const parse = (html: string) => {
  const host = document.createElement('div')
  host.innerHTML = html
  return host
}

describe('ContainedBlock', () => {
  it('draws no box outside a card either (ADR 0099)', () => {
    const block = parse(renderToStaticMarkup(<ContainedBlock label="Proposed fix">Text</ContainedBlock>)).querySelector('[data-contained]')!
    expect(block.getAttribute('data-contained')).toBe('flat')
    expect(block.className).not.toMatch(/\brounded-/)
    expect(block.className).not.toMatch(/\bborder\b/)
    expect(block.textContent).toBe('Proposed fixText')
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

  it('draws no box in a modal either; only `boxed` frames a well (ADR 0099)', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => {
      root.render(
        <Card>
          <ContainedBlock>In the card</ContainedBlock>
          <Modal open onClose={() => {}} title="Details">
            <ContainedBlock>In the modal</ContainedBlock>
          </Modal>
        </Card>,
      )
    })
    const blocks = [...document.body.querySelectorAll('[data-contained]')]
    const byText = (t: string) => blocks.find((b) => b.textContent === t)!
    expect(byText('In the card').getAttribute('data-contained')).toBe('flat')
    expect(byText('In the modal').getAttribute('data-contained')).toBe('flat')
    await act(async () => root.unmount())
    host.remove()
  })
})
