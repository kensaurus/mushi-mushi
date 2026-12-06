/**
 * FILE: apps/admin/src/pages/ReportDetailPage.titleOrder.test.ts
 * PURPOSE: The report's own title sits right under its status, above the open fix PR's
 *          blocks. The page header always reads "Bug report"; with an open fix PR, the PR's
 *          CI, actions and merge preflight drew above the title card and pushed the title
 *          off the first screen, so the heading a person saw was "Bug report"
 *          (repo-hygiene review, 2026-12-06).
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const page = readFileSync(resolve(__dirname, 'ReportDetailPage.tsx'), 'utf8')
const at = (needle: string) => {
  const i = page.indexOf(needle)
  expect(i, needle).toBeGreaterThan(-1)
  return i
}

describe('report page order', () => {
  it('draws the title card after the status bar and before every fix-PR block', () => {
    const title = at('<ReportDetailHeader ')
    expect(page.split('<ReportDetailHeader ').length).toBe(2)
    expect(title).toBeGreaterThan(at('<BugStateBar'))
    expect(title).toBeLessThan(at('id="report-fix-actions"'))
    expect(title).toBeLessThan(at('<MergeFixPreflight'))
    expect(title).toBeLessThan(at('<ReportShippedIn '))
  })
})
