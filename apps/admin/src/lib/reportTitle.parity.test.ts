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
    // `title ?? summary`, and the other way round or without the title: the fault of 2027-01-01.
    const then = String.raw`\b(?:\?\.trim\(\))?\s*(?:\?\?|\|\|)\s*[\w.?!]*\b`
    const picks = new RegExp(String.raw`\btitle${then}summary\b|\bsummary${then}(?:title|description)\b`)
    // Each of these names no bug on a console page beside Bugs and Fixes, or says why it is apart.
    const apart: Record<string, string> = {
      // Console
      'components/reports/reportDisplayRows.ts': 'compares rows',
      'lib/fixFirst.ts': 'compares rows',
      'components/reports/ReportRowView.tsx': 'the whole text, on hover',
      'components/reports/SignalsList.tsx': "a click's own words, and the key of a group",
      'lib/bugGroups.ts': 'the key of a group',
      'components/report-detail/BeforeAfterCard.tsx': 'what was wrong, as a text',
      'components/report-detail/fixPrompt.ts': 'a text for a coding agent',
      // Server
      '_shared/report-display-title.ts': 'the rule itself',
      '_shared/notifications.ts': 'messages to reporters',
      '_shared/reporter-copy.ts': "messages to reporters: their own words first",
      '_shared/release-body.ts': 'release notes',
      'release-builder/index.ts': 'release notes',
      '_shared/ops-commands.ts': 'Slack',
      '_shared/slack.ts': 'Slack',
      '_shared/slack-reporter-reply.ts': 'Slack',
      'api/routes/slack-events-core.ts': 'Slack',
      'api/routes/ops-sweep.ts': 'Slack',
      '_shared/report-groups.ts': 'the stored name of a group',
      'api/routes/graph-query.ts': 'the name of a group on the map',
      'api/routes/ai-scan.ts': "a finding's own title",
      'api/routes/dashboard.ts': 'summaries; Home names bugs by the fix queue',
      'fix-verifier/index.ts': 'a text on the pull request',
      'mcp/index.ts': 'a text for a coding agent',
    }
    const files = (dir: string) =>
      readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
        .map((f) => f.replaceAll('\\', '/'))
        .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.includes('node_modules/'))
        .filter((f) => picks.test(readFileSync(join(root, dir, f), 'utf8')))
    const found = [...files('apps/admin/src'), ...files('packages/server/supabase/functions')]
    expect(found.filter((f) => !(f in apart))).toEqual([])
  })
})
