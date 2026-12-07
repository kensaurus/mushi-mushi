/**
 * FILE: clip-text.test.ts
 * PURPOSE: An agent's answer is shortened at a sentence or a word, with "…", never mid-word or inside
 *          a code span (live test run 3, 2026-12-07: "… The Download button does not say why it is
 *          disabled. `ScreensDownload The pull request is still open.").
 */
import { describe, expect, it } from 'vitest'
import { clipAtBoundary } from '../../supabase/functions/_shared/clip-text.ts'

// Run 3's answer as the agent gave it, before Mushi cut it at 500 characters (the end is reconstructed).
const RUN3 =
  'A keyboard user can reach and open the Not scored group after 9c5b515. The group chip is a `button` (`screens-group-unscored`). Enter or Space sets that filter, and the group’s `details` opens because `open` is true when `filter === g.id`. The heading is a `summary` in the tab order. Enter or Space fires a click, `onChoose` sets `opened.unscored`, and the group opens. Neither control is disabled or taken out of the tab order.\n\nThe Download button does not say why it is disabled. `ScreensDownload` renders a `Btn` with `disabled` when nothing can be saved, and no title, tooltip or muted reason beside it.'

describe('clipAtBoundary', () => {
  it('keeps text that fits', () => {
    expect(clipAtBoundary('Short answer.', 500)).toBe('Short answer.')
    expect(clipAtBoundary(RUN3, 1000)).toBe(RUN3)
  })

  it('run 3 at 500: ends at a whole sentence with "…", never inside a code span', () => {
    const out = clipAtBoundary(RUN3, 500)
    expect(out.length).toBeLessThanOrEqual(500)
    expect(out.endsWith('…')).toBe(true)
    expect(out).toContain('Neither control is disabled or taken out of the tab order.')
    expect(out).not.toContain('`ScreensDownload')
    expect((out.match(/`/g) ?? []).length % 2).toBe(0)
  })

  it('with no sentence end in reach, ends at a word', () => {
    const words = 'word '.repeat(60).trim()
    const out = clipAtBoundary(words, 100)
    expect(out.length).toBeLessThanOrEqual(100)
    expect(out).toMatch(/word…$/)
  })

  it('one long token is cut hard, still with "…"', () => {
    const out = clipAtBoundary('x'.repeat(300), 50)
    expect(out).toBe(`${'x'.repeat(49)}…`)
  })
})
