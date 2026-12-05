/**
 * FILE: apps/admin/src/lib/qualityGate.coverage.test.ts
 * PURPOSE: The screens coverage line names every reason a page was not
 *          checked, including the noisy ones and the side-by-side looks of
 *          early access (ADR 0122), so "0 of 1 pages compared" never shows
 *          without its why.
 */

import { describe, expect, it, vi } from 'vitest'
import { screensCoverageLine } from './qualityGate'

vi.mock('./supabase', () => ({ apiFetch: vi.fn() }))

const line = (why: string[]) =>
  screensCoverageLine({ compared: 0, notChecked: why.map((w, i) => ({ path: `/p${i}`, why: w })), noise: 0.5, scoreDrop: 2 })

describe('screensCoverageLine', () => {
  it('names a page that waits for its side-by-side look', () => {
    expect(line(['comparing'])).toBe('0 of 1 page compared · 1 waits for a side-by-side look · noise ±0.5, held at a drop of 2')
  })

  it('names a failed look, a look that did not agree, and a noisy page', () => {
    expect(line(['side_by_side_failed'])).toContain('1 could not be compared side by side')
    expect(line(['side_by_side_timed_out'])).toContain('1 was not compared side by side in time')
    expect(line(['side_by_side_disagrees', 'side_by_side_disagrees'])).toContain('2 are not conclusive (side by side, the old screen did not win)')
    expect(line(['noisy'])).toContain('1 is not conclusive (its score varies too much)')
  })
})
