/**
 * FILE: apps/admin/src/components/ui/SegmentedControl.test.tsx
 * PURPOSE: A scrollable segmented control scrolls sideways instead of
 *          squeezing its tabs: labels stay on one line and a count badge
 *          stays next to its label (Settings tabs at 390px, 2026-10-25).
 */

import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { SEGMENT_TRACK_DEFAULT, SegmentedControl } from './forms'

const OPTIONS = [
  { id: 'general', label: 'General' },
  { id: 'byok', label: 'AI keys', count: 1 },
  { id: 'web', label: 'Web tools' },
  { id: 'sdk', label: 'SDK & connection' },
] as const

const html = (props: { scrollable?: boolean; wrap?: boolean } = {}) =>
  renderToStaticMarkup(
    <SegmentedControl
      value="general"
      options={OPTIONS}
      onChange={vi.fn()}
      ariaLabel="Settings sections"
      {...props}
    />,
  )

describe('SegmentedControl scroll strip', () => {
  it('keeps every segment at its natural width so the strip scrolls', () => {
    const out = html({ scrollable: true })
    expect(out).toContain('overflow-x-auto')
    expect(out).toContain('w-max')
    // One shrink-0 per segment: none of the four may be squeezed.
    expect(out.match(/shrink-0/g)?.length).toBe(OPTIONS.length)
  })

  it('never wraps a label or splits its count badge', () => {
    const out = html({ scrollable: true })
    expect(out.match(/whitespace-nowrap/g)?.length).toBe(OPTIONS.length)
  })

  // A choice on Personas stuck out of its card (2026-12-24): an option longer than the card may take two lines.
  it('lets an option wider than the whole track take two lines when the control wraps', () => {
    const out = html({ wrap: true })
    expect(out).not.toContain('shrink-0')
    expect(out).not.toMatch(/(?<!:)whitespace-nowrap/)
    expect(out.match(/(?<!:)max-w-full text-left/g)?.length).toBe(OPTIONS.length)
    // The default track wraps on a phone only.
    expect(html().match(/max-sm:whitespace-normal/g)?.length).toBe(OPTIONS.length)
  })
})

// Console polish 2026-11-22: the selected-tab note named Connect's "Studio" tab, renamed "Editor".
// Connect has no section tabs since ADR 0069 (one step at a time), so the note names no Connect tab.
describe('SegmentedControl notes', () => {
  it('names no Connect tab that the page does not show', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const forms = readFileSync(join(__dirname, 'forms.tsx'), 'utf8')
    const connect = readFileSync(join(__dirname, '../../pages/ConnectPage.tsx'), 'utf8')
    expect(connect).not.toContain('<SectionAnchorNav')
    expect(forms).toContain('(a selected tab beside "Add to Cursor")')
    expect(forms).not.toMatch(/Connect: "[^"]+" tab/)
  })
})

// Consistency pass 2026-12-06: Compliance's five tabs ran past a 390 px column ("Reside…") with
// nothing to scroll them; the default track (neither wrap nor scrollable) now wraps on a phone.
// The real measurement is SegmentedControl.phone.browser.test.tsx.
describe('SegmentedControl default track on a phone', () => {
  it('wraps below sm, and keeps one row from sm up', () => {
    const out = html()
    expect(SEGMENT_TRACK_DEFAULT).toBe('inline-flex max-sm:flex-wrap')
    expect(out).toContain('max-sm:flex-wrap')
    expect(out).not.toMatch(/class="[^"]*(?<!max-sm:)flex-wrap/)
  })

  it('with a label, the label and the track may wrap too', () => {
    const out = renderToStaticMarkup(<SegmentedControl value="general" options={OPTIONS} onChange={vi.fn()} label="Show" />)
    expect(out.match(/max-sm:flex-wrap/g)?.length).toBe(2)
  })
})
