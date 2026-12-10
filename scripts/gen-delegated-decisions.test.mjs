/**
 * gen-delegated-decisions parses the real decisions doc, keeps the committed JSON in step with
 * it, finds each entry's date in its heading or on its Decision-makers line, makes GitHub's
 * anchors, and fails an entry with no Status line, an unknown status, no date, or a repeated id
 * (review r4 R4-3, 2026-12-10).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { OUT, SOURCE, githubAnchor, parseDecisions, render } from './gen-delegated-decisions.mjs'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')

const entry = (heading, { status = 'proposed — not yet accepted by the owner', makers = "lead (Claude), on the owner's delegation (2026-12-08/09)" } = {}) =>
  [`### ${heading}`, '', '- **Decision:** x', status == null ? null : `- **Status:** ${status}`, makers == null ? null : `- **Decision-makers:** ${makers}`, '- **Owner:** accept / change', '']
    .filter((l) => l != null)
    .join('\n')

test('the real doc parses with no errors and the committed JSON matches it', () => {
  const { decisions, errors } = parseDecisions(readFileSync(join(ROOT, SOURCE), 'utf8'))
  assert.deepEqual(errors, [])
  assert.ok(decisions.length >= 28)
  for (const d of decisions) {
    assert.match(d.date, /^\d{4}-\d{2}-\d{2}$/, d.id)
    assert.ok(['proposed', 'accepted', 'changed', 'rejected'].includes(d.status), d.id)
  }
  assert.equal(readFileSync(join(ROOT, OUT), 'utf8').replace(/\r\n/g, '\n'), render(decisions), 'run pnpm gen:delegated-decisions')
})

test('the date comes from the heading first, then from the Decision-makers line', () => {
  const md = [
    '# Decisions', '', '## Group', '',
    entry('D1. Undated heading'),
    entry('D2. Dated heading (2026-12-09; changed 2026-12-10)'),
    entry('D3. Only a single day', { makers: 'lead, on the delegation (2026-11-30)' }),
  ].join('\n')
  const { decisions, errors } = parseDecisions(md)
  assert.deepEqual(errors, [])
  assert.deepEqual(decisions.map((d) => [d.id, d.date]), [['D1', '2026-12-08'], ['D2', '2026-12-09'], ['D3', '2026-11-30']])
  // The heading's date note is not part of the title.
  assert.equal(decisions[1].title, 'Dated heading')
})

test('status is the first word of the Status line, inside the entry only', () => {
  const md = [
    'Intro: **Status** is *proposed* until the owner accepts it.', '',
    entry('D1. Accepted one', { status: 'accepted by the owner (2026-12-20)' }),
    entry('D2. Changed one', { status: 'Changed — see ADR 0140' }),
  ].join('\n')
  const { decisions, errors } = parseDecisions(md)
  assert.deepEqual(errors, [])
  assert.deepEqual(decisions.map((d) => d.status), ['accepted', 'changed'])
})

test('fails an entry with no Status line, an unknown status, no date, or a repeated id', () => {
  const md = [
    entry('D1. No status', { status: null }),
    entry('D2. Odd status', { status: 'pending' }),
    entry('D3. No date', { makers: 'lead' }),
    entry('D4. First'),
    entry('D4. Again'),
  ].join('\n')
  const { errors } = parseDecisions(md)
  assert.equal(errors.length, 4)
  assert.match(errors[0], /^D1: no "- \*\*Status:\*\*" line/)
  assert.match(errors[1], /^D2: Status "pending"/)
  assert.match(errors[2], /^D3: no date/)
  assert.match(errors[3], /^D4: listed twice/)
})

test('a Status line under the next section does not count for the entry before it', () => {
  const md = [entry('D1. Lost status', { status: null }), '## Next section', '', '- **Status:** proposed'].join('\n')
  assert.match(parseDecisions(md).errors[0], /^D1: no "- \*\*Status:\*\*" line/)
})

test('a doc with no entries fails', () => {
  assert.equal(parseDecisions('# Nothing here\n').errors.length, 1)
})

test("anchors follow GitHub's rule on the hard headings", () => {
  assert.equal(githubAnchor("D2. +23% Stage 2 input accepted over the plan's 15% budget"), 'd2-23-stage-2-input-accepted-over-the-plans-15-budget')
  assert.equal(githubAnchor("D3. Stage 2's model follows the project's AI provider (`gpt-6.1-terra`)"), 'd3-stage-2s-model-follows-the-projects-ai-provider-gpt-61-terra')
  assert.equal(githubAnchor('D4. `ebt_v1` starts on the owner\'s own apps only'), 'd4-ebt_v1-starts-on-the-owners-own-apps-only')
  assert.equal(
    githubAnchor('D14. "Fixed" is "Live" until confirmed, for the console and the reporter (2026-12-09; changed the same night, review r2)'),
    'd14-fixed-is-live-until-confirmed-for-the-console-and-the-reporter-2026-12-09-changed-the-same-night-review-r2',
  )
  assert.equal(githubAnchor('D26. "Rage clicks per 1,000 sessions" is counted'), 'd26-rage-clicks-per-1000-sessions-is-counted')
  // An em dash goes and leaves both spaces, as on GitHub.
  assert.equal(githubAnchor('D9. A — B'), 'd9-a--b')
})

test('render is stable: fixed key order, LF, trailing newline', () => {
  const text = render([{ anchor: 'd1-x', status: 'proposed', date: '2026-12-08', title: 'X', id: 'D1' }])
  assert.ok(text.endsWith(']\n'))
  assert.ok(!text.includes('\r'))
  assert.deepEqual(Object.keys(JSON.parse(text)[0]), ['id', 'title', 'date', 'status', 'anchor'])
})
