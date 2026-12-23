/**
 * FILE: apps/admin/src/lib/qualityGate.coverage.test.ts
 * PURPOSE: The screens coverage line names every reason a page was not
 *          checked, including the noisy ones and the side-by-side looks of
 *          early access (ADR 0122), so "0 of 1 pages compared" never shows
 *          without its why.
 */

import { describe, expect, it, vi } from 'vitest'
import { couldNotCompare, screensCoverageLine } from './qualityGate'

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

  it('names the pages whose difference could not be compared, apart from the worse ones', () => {
    expect(line(['not_found', 'not_found', 'new_page'])).toBe("0 of 3 pages compared · 2 don't exist in the web app · 1 is new with this change · noise ±0.5, held at a drop of 2")
    expect(line(['still_loading', 'loads_differ', 'loads_differ'])).toBe('0 of 3 pages compared · 2 looked different from one load to the next · 1 was still loading after 15 s · noise ±0.5, held at a drop of 2')
    for (const why of ['still_loading', 'loads_differ', 'second_failed', 'time_up', 'errors_unnamed', 'not_found']) expect(couldNotCompare(why)).toBe(true)
    for (const why of ['no_base', 'comparing', 'broken', 'something new']) expect(couldNotCompare(why)).toBe(false)
  })
})
