/**
 * FILE: packages/server/src/__tests__/ux-cause-marks.test.ts
 * PURPOSE: Your verdict on a Screens finding, kept per cause across checks
 *          (owner's re-check 2026-12-01, R5 and R6). The cause keys below are
 *          the ones one app's checks gave the same feedback-sheet cause on
 *          30 Nov and 1 Dec: they drift, and one mark must keep covering it.
 */
import { describe, expect, it } from 'vitest'
import { CauseMarkBody, chosenFiling, markAccuracy, markForCause, markView, readCauseMark, reuseKeys, shippedFixes, type CauseMark } from '../../supabase/functions/_shared/ux-cause-marks.ts'
import { planFiling, type UxCause } from '../../supabase/functions/_shared/ux-scorecard.ts'

const mark = (patternKey: string, verdict: CauseMark['verdict'] = 'not_a_problem'): CauseMark => ({
  patternKey,
  dimension: patternKey.split(':')[1]!,
  verdict,
  reason: verdict === 'not_a_problem' ? 'capture_fault' : null,
  note: null,
  at: '2026-12-01T23:30:00Z',
  reportId: null,
})

describe('a verdict', () => {
  it('needs a reason exactly when it says "not a problem", and nothing unknown', () => {
    const base = { patternKey: 'ux:hierarchy:shared-feedback-widget', dimension: 'hierarchy', title: 'Feedback panel covers reading content' }
    expect(CauseMarkBody.safeParse({ ...base, verdict: 'not_a_problem', reason: 'capture_fault', note: 'Our own sheet' }).success).toBe(true)
    expect(CauseMarkBody.safeParse({ ...base, verdict: 'not_a_problem' }).success).toBe(false)
    expect(CauseMarkBody.safeParse({ ...base, verdict: 'confirmed' }).success).toBe(true)
    expect(CauseMarkBody.safeParse({ ...base, verdict: 'confirmed', reason: 'wrong' }).success).toBe(false)
    expect(CauseMarkBody.safeParse({ ...base, verdict: 'bug' }).success).toBe(false)
    expect(CauseMarkBody.safeParse({ ...base, verdict: 'confirmed', extra: 1 }).success).toBe(false)
    expect(CauseMarkBody.safeParse({ ...base, patternKey: 'not-a-key', verdict: 'confirmed' }).success).toBe(false)
  })

  it('reads a stored row back, and refuses one that is not a verdict', () => {
    expect(readCauseMark({ pattern_key: 'ux:copy:x', dimension: 'copy', verdict: 'bug', reason: null, note: null, report_id: 'r1', marked_at: '2026-12-01T00:00:00Z' })).toEqual({ patternKey: 'ux:copy:x', dimension: 'copy', verdict: 'bug', reason: null, note: null, at: '2026-12-01T00:00:00Z', reportId: 'r1' })
    expect(readCauseMark({ pattern_key: 'ux:copy:x', verdict: 'maybe' })).toBeNull()
    expect(readCauseMark(null)).toBeNull()
  })
})

describe('one mark covers its cause on later checks', () => {
  const marks = new Map([['ux:hierarchy:shared-feedback-widget', mark('ux:hierarchy:shared-feedback-widget')]])

  it('by its own key, or a reworded key in the same dimension', () => {
    expect(markForCause({ patternKey: 'ux:hierarchy:shared-feedback-widget', dimension: 'hierarchy' }, marks)?.verdict).toBe('not_a_problem')
    expect(markForCause({ patternKey: 'ux:hierarchy:shared-feedback-widget-reading', dimension: 'hierarchy' }, marks)?.patternKey).toBe('ux:hierarchy:shared-feedback-widget')
    expect(markForCause({ patternKey: 'ux:hierarchy:shared-feedback-widget-overlay', dimension: 'hierarchy' }, marks)).not.toBeNull()
  })

  it('never across dimensions, and never for an unrelated cause', () => {
    expect(markForCause({ patternKey: 'ux:copy:shared-feedback-widget', dimension: 'copy' }, marks)).toBeNull()
    expect(markForCause({ patternKey: 'ux:hierarchy:simulation-bars-cover-story', dimension: 'hierarchy' }, marks)).toBeNull()
    expect(markForCause({ patternKey: 'bogus', dimension: 'hierarchy' }, marks)).toBeNull()
  })

  it('offers marked keys to the grouping for reuse, after the open reports’ keys', () => {
    expect(reuseKeys(['ux:copy:a', 'ux:hierarchy:shared-feedback-widget'], marks.values())).toEqual(['ux:copy:a', 'ux:hierarchy:shared-feedback-widget'])
    expect(reuseKeys([], [mark('ux:copy:b')])).toEqual(['ux:copy:b'])
  })
})

describe('accuracy (R6)', () => {
  it('counts a bug as real, and "not a problem" against', () => {
    expect(markAccuracy([mark('ux:copy:a', 'confirmed'), mark('ux:copy:b', 'bug'), mark('ux:copy:c')])).toEqual({ confirmed: 2, notAProblem: 1 })
    expect(markAccuracy([])).toEqual({ confirmed: 0, notAProblem: 0 })
  })
})

describe('"Make it a bug" files the one cause a person chose', () => {
  it('whatever its confidence, where the automatic filing would skip it', () => {
    const weak: UxCause = { patternKey: 'ux:copy:faint', dimension: 'copy', severity: 'low', kind: 'page', title: 'Faint label', problem: 'p', fix: 'f', pages: [{ key: '/a', label: 'A', issueTitle: 'Faint label', evidence: '' }], confidence: 0.4, evidenceSeen: false }
    expect(planFiling([weak], [], 1).file).toEqual([])
    expect(chosenFiling(weak, new Set()).file.map((c) => c.patternKey)).toEqual(['ux:copy:faint'])
    // Already open: it refreshes that bug instead of filing a second.
    expect(chosenFiling(weak, new Set(['ux:copy:faint']))).toEqual({ file: [], update: [weak], overCap: [] })
  })
})

// Owner 2026-12-04: 36 of the 47 "Fix these first" items had a merged fix and still read as open bugs.
describe('a bug made from a finding whose fix shipped', () => {
  const fix = (report_id: string, merged_at: string | null, pr_number: number, via: number | null = null) => ({
    report_id,
    pr_number,
    pr_url: `https://github.com/acme/app/pull/${pr_number}`,
    merged_at,
    merged_via_pr_number: via,
    merged_via_pr_url: via ? `https://github.com/acme/app/pull/${via}` : null,
  })

  it('names the release PR that carried a folded fix, else the fix PR, newest merge first', () => {
    const shipped = shippedFixes([
      fix('r1', '2026-12-02T10:00:00Z', 1300, 1346),
      fix('r2', '2026-11-30T10:00:00Z', 1280),
      fix('r2', '2026-12-03T10:00:00Z', 1350),
      fix('r3', null, 1360),
    ])
    expect(shipped.get('r1')).toEqual({ pr: 1346, url: 'https://github.com/acme/app/pull/1346', at: '2026-12-02T10:00:00Z' })
    expect(shipped.get('r2')?.pr).toBe(1350)
    // An open or closed-unmerged fix has not shipped.
    expect(shipped.has('r3')).toBe(false)
  })

  it('counts a bug marked fixed with no merged fix on record, without a PR', () => {
    expect(shippedFixes([], ['r9']).get('r9')).toEqual({ pr: null, url: null, at: null })
  })

  it('shows on the bug mark only, never on a confirm or a "not a problem"', () => {
    const shipped = shippedFixes([fix('r1', '2026-12-02T10:00:00Z', 1300)])
    const bug = { ...mark('ux:copy:faint', 'bug'), reportId: 'r1' }
    expect(markView(bug, shipped)?.fixed).toEqual({ pr: 1300, url: 'https://github.com/acme/app/pull/1300', at: '2026-12-02T10:00:00Z' })
    expect(markView({ ...bug, reportId: 'r2' }, shipped)?.fixed).toBeUndefined()
    expect(markView({ ...mark('ux:copy:faint', 'confirmed'), reportId: 'r1' }, shipped)?.fixed).toBeUndefined()
    expect(markView(bug)?.fixed).toBeUndefined()
  })
})
