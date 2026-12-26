/**
 * FILE: apps/admin/src/pages/ReportDetailPage.titleOrder.test.ts
 * PURPOSE: The report's own title comes first, with its status and one button in the same
 *          card, above the open fix PR's blocks (ADR 0153 §6). The page header always reads "Bug report"; with an open fix PR, the PR's
 *          CI, actions and merge preflight drew above the title card and pushed the title
 *          off the first screen, so the heading a person saw was "Bug report"
 *          (repo-hygiene review, 2026-12-06).
 *
 *          ADR 0147 §3 (console review 2026-12-18, P1): the page answers in order. Is it all right
 *          (the title with its status, how it broke), what next (the open PR's actions, the fix,
 *          the triage row), what changed (the fix's progress), then one Evidence area, then the
 *          thread. The identifiers close the aside, folded.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const page = readFileSync(resolve(__dirname, 'ReportDetailPage.tsx'), 'utf8').replace(/\r\n/g, '\n')
const at = (needle: string) => {
  const i = page.indexOf(needle)
  expect(i, needle).toBeGreaterThan(-1)
  return i
}

describe('report page order', () => {
  it('draws the title card first, with the status bar in it, and before every fix-PR block', () => {
    const title = at('<ReportDetailHeader\n')
    expect(page.split('<ReportDetailHeader\n').length).toBe(2)
    const card = page.slice(title, page.indexOf('\n      />\n', title))
    expect(card).toContain('state={')
    expect(card).toContain('<BugStateBar')
    expect(page.split('<BugStateBar').length).toBe(2)
    expect(title).toBeLessThan(at('id="report-fix-actions"'))
    // Merge is made once and drawn here; on a phone it stands at the foot instead (mergeAtFoot).
    expect(title).toBeLessThan(at(') : mergeButton}'))
    expect(page.split('<MergeFixPreflight').length).toBe(2)
    expect(title).toBeLessThan(at('<ReportShippedIn '))
  })

  it('follows ADR 0147 §3: all right, what next, what changed, then Evidence, then the thread', () => {
    const order = [
      '<ReportDetailHeader\n',
      '<BugStateBar',
      '<FeltBrokeSawStrip ',
      'id="report-fix-actions"',
      '<DiagnosisFixHero ',
      '<ReportTriageBar',
      '<FixProgressStream',
      'id="report-evidence"',
      '<ReportComments',
    ].map((needle) => [needle, at(needle)] as const)
    for (let i = 1; i < order.length; i++) {
      expect(order[i][1], `${order[i - 1][0]} before ${order[i][0]}`).toBeGreaterThan(order[i - 1][1])
    }
    // One Evidence area: every source is a row in it, none a panel of its own after it.
    const evidence = at('id="report-evidence"')
    for (const source of ['<EvidenceFold id="report-screenshot"', 'id="report-user-report"', 'id="report-classification"', 'id="report-console-logs"', 'id="report-network"', 'id="report-sentry"', 'id="report-replay"']) {
      expect(at(source), source).toBeGreaterThan(evidence)
      expect(at(source), source).toBeLessThan(at('<ReportComments'))
    }
    // The identifiers are in the folded Developer details group, not a section of their own.
    expect(page).not.toContain('<Section title="Identifiers"')
    expect(at('<IdField label="Report ID"')).toBeGreaterThan(at('<DeveloperDetails '))
  })
})
