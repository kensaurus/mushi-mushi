/**
 * When the console offers "Shipped in PR #" and when it says where a fix
 * shipped (F1, 2026-12-04): by the fix's own PR state, never the report's.
 */
import { describe, expect, it } from 'vitest'
import { canLinkShippedIn, reportShippedIn, shippedInPr } from './shippedIn'

const CLOSED = { pr_url: 'https://github.com/o/r/pull/1307', pr_state: 'closed', merged_at: null, created_at: '2026-12-02T14:24:50Z' }

describe('shippedIn', () => {
  it('a closed unmerged PR with no recorded batch can be linked', () => {
    expect(canLinkShippedIn(CLOSED)).toBe(true)
    expect(canLinkShippedIn({ ...CLOSED, pr_state: 'open' })).toBe(false)
    expect(canLinkShippedIn({ ...CLOSED, merged_at: '2026-12-03T00:00:00Z' })).toBe(false)
    expect(canLinkShippedIn({ ...CLOSED, merged_via_pr_number: 1339 })).toBe(false)
    expect(canLinkShippedIn({ ...CLOSED, pr_url: null })).toBe(false)
  })

  it('names the batch PR, linking only a GitHub URL', () => {
    expect(shippedInPr({ merged_via_pr_number: 1339, merged_via_pr_url: 'https://github.com/o/r/pull/1339' })).toEqual({ number: 1339, url: 'https://github.com/o/r/pull/1339' })
    expect(shippedInPr({ merged_via_pr_number: 1339, merged_via_pr_url: 'https://evil-github.com/x' })).toEqual({ number: 1339, url: null })
    expect(shippedInPr({ merged_via_pr_number: 0 })).toBeNull()
    expect(shippedInPr({})).toBeNull()
  })

  it('the report page: shipped wins, any merged fix hides the form, else the newest PR', () => {
    const linked = { ...CLOSED, merged_at: 'x', merged_via_pr_number: 1339 }
    expect(reportShippedIn([CLOSED, linked]).shipped).toBe(linked)
    expect(reportShippedIn([CLOSED, { ...CLOSED, pr_state: 'merged' }])).toEqual({ shipped: null, linkable: null })
    const older = { ...CLOSED, created_at: '2026-12-01T00:00:00Z' }
    const newer = { ...CLOSED, pr_state: 'open', created_at: '2026-12-03T00:00:00Z' }
    expect(reportShippedIn([older, newer]).linkable).toBeNull()
    expect(reportShippedIn([newer, older].map((a) => ({ ...a, pr_state: 'closed' }))).linkable?.created_at).toBe('2026-12-03T00:00:00Z')
    expect(reportShippedIn(undefined)).toEqual({ shipped: null, linkable: null })
  })
})
