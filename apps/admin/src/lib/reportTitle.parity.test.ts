/**
 * FILE: apps/admin/src/lib/reportTitle.parity.test.ts
 * PURPOSE: One bug has one title. Bugs reads the report's row, Fixes reads the title the server sends:
 *          both must say the same words, and nobody picks a title another way.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { bugTitle, reportHeadline, reportTitle } from './plainTitle'
import { trackerIdLast } from './format'

// A server file, outside this app's type project.
const { reportTitle: serverTitle } = (await import(
  /* @vite-ignore */ pathToFileURL(resolve(__dirname, '../../../../packages/server/supabase/functions/_shared/report-display-title.ts')).href
)) as { reportTitle: typeof reportTitle }

const ROWS = {
  'a title beside another summary': { title: 'The cart forgets a voucher', summary: 'applyVoucher() drops state on re-render', description: 'my voucher is gone' },
  'no title': { title: null, summary: 'Audio breaks on iOS. It happens after a call.', description: 'x' },
  'only what the reporter wrote': { title: null, summary: null, description: 'I pressed Save and nothing happened! Then I left.' },
  'an early dash': { title: 'Save is slow — it takes nine seconds', summary: null, description: null },
  'a late dash': { title: 'Small controls are hard to identify across pages — The controls have no labels', summary: null, description: null },
  'a tracker id': { title: 'BL-014: the export times out on slow phones', summary: null, description: null },
  'a tracker id and a dash': { title: 'GH-7 — Login loops when offline — it never ends', summary: null, description: null },
  'a known hole in a package': { title: 'Known security hole in left-pad 1.2.3: upgrade to 1.2.4', summary: null, description: null },
  'marks': { title: '**Checkout** fails in `pay()`', summary: null, description: null },
  'no sentence end': { title: null, summary: null, description: 'word '.repeat(200) },
  'an empty title': { title: '  ', summary: 'The list jumps', description: null },
  'nothing': { title: null, summary: null, description: null },
}

describe("a bug's title", () => {
  it.each(Object.entries(ROWS))('is the same on Bugs and on Fixes: %s', (_name, row) => {
    const sent = serverTitle(row)
    // The Fixes rows (FixesQueuePage RowTitle) and its older list (fixReportLabel).
    const fixes = sent ? trackerIdLast(bugTitle(sent, Number.POSITIVE_INFINITY)) : null
    // The Bugs rows (BugPanel rowTitle).
    const bugs = reportTitle(row)
    expect(fixes).toBe(bugs)
    expect(reportHeadline(sent ?? '')).toBe(bugs ?? '')
  })

  it('is picked in one place on each side', () => {
    const root = resolve(__dirname, '../../../..')
    const picks = /\btitle\s*(?:\?\?|\|\|)\s*[\w.?!]*\bsummary\b/
    // These compare rows, or show the whole text on hover: they name nothing.
    const notATitle = ['reportDisplayRows.ts', 'ReportRowView.tsx', 'fixFirst.ts', 'SignalsList.tsx']
    const found = ['apps/admin/src/components', 'apps/admin/src/lib', 'apps/admin/src/pages'].flatMap((dir) =>
      readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
        .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !notATitle.some((n) => f.endsWith(n)))
        .filter((f) => picks.test(readFileSync(join(root, dir, f), 'utf8'))),
    )
    expect(found).toEqual([])
  })
})
