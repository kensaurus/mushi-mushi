/**
 * FILE: packages/server/src/__tests__/ux-empty-account.test.ts
 * PURPOSE: Review r4. The 2026-12-10 signed-in check signed in with a test account that had no apps,
 *          so each page was checked empty. Screens says so when the run signed in and a page's
 *          console header showed "No apps yet" (that run: 63 of 72 pages; the 6 tester-portal
 *          pages have their own header). Never on a signed-out check or from a page's own body.
 */

import { describe, expect, it } from 'vitest'
import { checkedWithEmptyAccount, EMPTY_ACCOUNT_LINE } from '../../supabase/functions/_shared/ux-empty-account.ts'

// The facts text as packages/ux scorecard.ts writes it: the header line, then the page.
const page = (header: string | null, body = 'Fixes ? How this page works') => ({ text: header == null ? body : `Outside the page content: ${header}\n${body}` })
const EMPTY = 'Fixes Search Ctrl K Latest stable 1.45.0 Personal workspace Free No apps yet →'
const WITH_APP = 'Fixes Search Ctrl K Latest stable 1.45.0 Personal workspace Free glot.it'

describe('checkedWithEmptyAccount', () => {
  it('is true when the run signed in and a console header shows no apps; other headers and pages say nothing', () => {
    // The tester portal's header ("Wallet") has no app switcher; a sign-in page has no header.
    expect(checkedWithEmptyAccount({ has_account: true }, [page(EMPTY), page(EMPTY), page('Wallet'), page(null, 'Sign in to Mushi Mushi')])).toBe(true)
  })

  it('is false when every console header lists an app', () => {
    expect(checkedWithEmptyAccount({ has_account: true }, [page(WITH_APP), page(WITH_APP), page('Wallet')])).toBe(false)
  })

  it('is false on a signed-out check, or with no page that shows the header', () => {
    expect(checkedWithEmptyAccount({ has_account: false }, [page(EMPTY)])).toBe(false)
    expect(checkedWithEmptyAccount({ has_account: null }, [page(EMPTY)])).toBe(false)
    expect(checkedWithEmptyAccount({ has_account: true }, [page(null), { text: 42 }, null])).toBe(false)
    expect(checkedWithEmptyAccount({ has_account: true }, [])).toBe(false)
  })

  it('reads "No apps yet" only in the header, never in the page body', () => {
    expect(checkedWithEmptyAccount({ has_account: true }, [page(WITH_APP, 'No apps yet in this team')])).toBe(false)
  })

  it('says it in one plain sentence', () => {
    expect(EMPTY_ACCOUNT_LINE).toBe("This check's test account has no apps yet, so each page was checked empty.")
  })
})
