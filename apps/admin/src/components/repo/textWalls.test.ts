/**
 * Owner, 2026-12-15 ("text walls? I thought we discussed this already"): a row says why in one
 * short chip, its sentence in the tooltip, never a quoted excerpt.
 */
import { describe, expect, it } from 'vitest'
import { shortReason } from './MushiCheckLine'
import { mergeBlockerWord } from './OpenPullRequests'
import { mushiCheckState, type MushiCheckView } from '../../lib/mushiCheck'

const checks = (conclusion: string | null) => ({
  required: ['gate'],
  items: [{ name: 'gate', status: conclusion ? 'completed' : 'in_progress', conclusion, required: true }],
}) as never

type Item = MushiCheckView['checks'][number]
const item = (id: Item['id'], status: Item['status'], label: string, detail: string, more: Partial<Item> = {}): Item => ({ id, status, label, detail, ...more })
/** The row's words for a check: its one sentence (mushiCheckState), then the short reason. */
const said = (outcome: MushiCheckView['outcome'], checks: Item[], status: MushiCheckView['status'] = 'done') => {
  const check = { status, outcome, checks, reasons: checks.filter((c) => c.status === 'fail' || c.status === 'not_checked').map((c) => c.detail), override: null, stale: false }
  return shortReason(mushiCheckState(check).line, check)
}

describe('shortReason', () => {
  it('names a copy-fact hold and its file, never the quoted before/after', () => {
    const detail = `It changes a fact in the copy (src/i18n/photoAskCopy.ts:132): "(nothing)" → "quietHours: 'It's night where the roll is. Ask again after 9:00.'". The owner checks facts before they ship.`
    expect(said('hold', [item('facts', 'fail', 'Content facts: 1 changed', detail)])).toBe('Copy fact changed · photoAskCopy.ts:132')
  })
  it('keeps a short reason as it is and cuts a long unnamed one', () => {
    const none = { status: 'done' as const, checks: [] }
    expect(shortReason('Mushi Mushi could not check this commit.', none)).toBe('Mushi Mushi could not check this commit')
    expect(shortReason(`${'x'.repeat(80)}.`, none).length).toBeLessThanOrEqual(42)
  })

  // Fixes, Pull requests, 2026-12-22: "none worse" read "Screen got worse".
  it('a look that settled nothing asks the person to look, and never says a screen got worse', () => {
    const detail = 'Side by side, the old screen of /auth did not win, so Mushi Mushi cannot say it got worse. Check the screens yourself before approving. 5 of 8 compared, none worse. 3 not checked: 2 did not load without secrets, 1 is not conclusive (side by side, the old screen did not win). A page Mushi Mushi could not compare is never a pass.'
    expect(said('not_checked', [item('screens', 'not_checked', 'Screens: not conclusive on /auth — check the screens yourself before approving', detail)])).toBe('Screens: look yourself')
  })

  it('names the screens by the result: worse, not compared, still running', () => {
    expect(said('hold', [item('screens', 'fail', 'Screens: worse on /privacy', 'On /privacy, measured without the judge: 1 more console error. 1 more page got worse.')])).toBe('Screen got worse')
    const setup = item('screens', 'not_checked', 'Screens: not compared (no serve command set)', 'Screens not compared: no serve command set for this app.', { advisory: true })
    expect(said('not_checked', [setup])).toBe('Screens: not compared')
    // A pass with a setup gap is Not checked too, and says the same.
    expect(said('pass', [setup])).toBe('Screens: not compared')
    expect(said('not_checked', [item('screens', 'not_checked', 'Screens: being captured', 'A worker of this app takes the screen capture.')], 'waiting')).toBe('Screens: being captured')
  })

  it.each([
    ['design_rules', 'Removes 1 screen-reader name (aria-label or alt) without a replacement. (src/pages/Home.tsx)', 'Design rule'],
    ['migrations', 'It takes a permission away: screens or functions that use it stop working for that role. (db/1_a.sql:105)', 'It takes a permission away · 1_a.sql:105'],
    ['ci_config', 'It changes .github/workflows/security.yml: CI and workflow changes always wait for a person, whoever opened the pull request.', 'CI files changed'],
    ['facts', 'It changes legal or tax text (public/privacy-policy.html:127): "a" → "b". The owner checks facts before they ship. 5 more went with files this change deletes whole.', 'It changes legal or tax text · privacy-policy.html:127'],
    ['screens', 'On /faq, measured without the judge: a button or link is gone ("Thai tones, explained").', 'Screen got worse'],
  ] as const)('a hold is named by its check, not by a word in its sentence: %s', (id, detail, words) => {
    expect(said('hold', [item(id, 'fail', 'x', detail)])).toBe(words)
  })

  it.each([
    ['policies', 'Policies: not checked (no Security scan)', 'Policies: not checked'],
    ['design_rules', 'Design rules: not all read', 'Design rules: not all read'],
    ['folded_fixes', 'Folded fixes: 1 never reviewed', 'Folded fixes: 1 never reviewed'],
  ] as const)('a check that did not run never reads as a finding: %s', (id, label, words) => {
    expect(said('not_checked', [item(id, 'not_checked', label, 'It changes permissions on a policy, and GitHub sent no diff for 1 screen file (a/b.sql:1).')])).toBe(words)
  })

  it('names a hold from the last items of a check, a bug guard or the API contract', () => {
    expect(said('hold', [item('guards', 'fail', 'Bug guards: 1 weakened', 'A test that guards a fixed bug is skipped (src/pay.test.ts:12) A person decides.')])).toBe('Bug guard weakened · pay.test.ts:12')
    expect(said('hold', [item('api_contract', 'fail', 'API contract: 1 breaking change', 'GET /orders: a field is gone.')])).toBe('API contract')
  })

  it('a note says it never holds, whatever rule it is of', () => {
    expect(said('pass', [item('destructive', 'fail', 'Destructive actions: 1 problem', 'x', { advisory: true })])).toBe('1 note, never a hold')
  })
})

describe('mergeBlockerWord', () => {
  it('says why Merge is off in one or two words, draft first', () => {
    expect(mergeBlockerWord({ checks: checks('failure'), draft: true })).toBe('Draft')
    expect(mergeBlockerWord({ checks: checks('success'), review: { state: 'hold', label: '', fixId: null, verdict: 'hold' } })).toBe('Held by review')
    expect(mergeBlockerWord({ checks: checks('failure') })).toBe('CI failing')
    expect(mergeBlockerWord({ checks: checks(null) })).toBe('CI running')
    expect(mergeBlockerWord({ checks: checks('success') })).toBeNull()
  })

  it('says the words of the row\'s own chip, so a check that did not hold is never read out as a hold', () => {
    const word = (o: Partial<MushiCheckView>) => mergeBlockerWord({ checks: checks('success'), mushiCheck: { id: 'c', headSha: 'a', stale: false, status: 'done', outcome: 'hold', reasons: ['x'], checks: [], postError: null, override: null, checkedAt: 'x', ...o } }, 'block')
    expect(word({})).toBe('Mushi check: Needs you')
    expect(word({ outcome: 'not_checked' })).toBe('Mushi check: Not checked')
    expect(word({ status: 'running' })).toBe('Mushi check: Running')
    expect(word({ outcome: 'pass', reasons: [] })).toBeNull()
  })
})
