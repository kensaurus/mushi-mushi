/**
 * FILE: packages/server/src/__tests__/pr-check.test.ts
 * PURPOSE: The outcome of "Mushi check" on one pull request head (ADR 0116)
 *          and what GitHub shows: Pass, Hold or Not checked; a screen change
 *          Mushi could not compare is never a pass (words: OK, Needs you, Not checked); block mode turns Hold into
 *          failure and Not checked into action_required, report-only mode
 *          into neutral; an owner's override reads success with who and why.
 *          Also the floor: a page that falls below it holds (screen-pair).
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { carriedOverrideReason, checkRunOutput, conclusionFor, evaluatePrCheck, onlyPinnedActionBumps, overrideCarries, policiesCoverage, screensCoverage, type FoldedFix, type PrScreens } from '../../supabase/functions/_shared/pr-check.ts'
import { QUALITY_POLICY_DEFAULTS, qualityPolicyFromRow, parseQualityPolicyPatch } from '../../supabase/functions/_shared/quality-gate.ts'
import { DEFAULT_SCREEN_FLOOR, pairVerdict, type PairPage } from '../../supabase/functions/_shared/screen-pair.ts'
import type { PrCheckFile } from '../../supabase/functions/_shared/pr-check-rules.ts'

// A new app's row: the column default floor (apps from before 2026-12-05 keep 0).
const policy = { ...QUALITY_POLICY_DEFAULTS, prCheckMode: 'block' as const, screensFloor: DEFAULT_SCREEN_FLOOR }
const added = (filename: string, lines: string[]): PrCheckFile => ({
  filename,
  patch: [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join('\n'),
  head: lines.join('\n'),
})
const side = (score: number, hash: string, second?: number) => ({ judgments: second === undefined ? [score] : [score, second], shotHash: hash, broken: false, signInNeeded: false })
const page = (path: string, before: number, after: number, twice = true): PairPage => ({
  path,
  base: side(before, `b${path}`, twice ? before : undefined),
  head: side(after, `h${path}`, twice ? after : undefined),
})
const run = (files: PrCheckFile[], screens: PrScreens, complete = true) => evaluatePrCheck({ files, filesComplete: complete, screens, policy })

describe('evaluatePrCheck', () => {
  it('passes a server-only change with nothing to compare, saying no screen changed', () => {
    const r = run([added('supabase/functions/api/x.ts', ['export const a = 1'])], { state: 'none', why: 'unused' })
    expect(r.outcome).toBe('pass')
    expect(r.uiTouched).toBe(false)
    expect(r.checks.find((c) => c.id === 'screens')!.status).toBe('not_needed')
    const out = checkRunOutput(r, { mode: 'block', override: null, detailsUrl: 'https://mushi.example/x' })
    expect(out.conclusion).toBe('success')
    expect(out.title).toBe('OK: No screen changed, and nothing Mushi Mushi checked got worse.')
  })

  it('a screen change with no capture is Not checked, never a pass, with the reason', () => {
    const r = run([added('src/Page.tsx', ['export const P = () => <p>Hello there</p>'])], { state: 'none', why: 'Set how your app is served locally (Settings, Quality gate).' })
    expect(r.outcome).toBe('not_checked')
    expect(r.reasons).toContain('Set how your app is served locally (Settings, Quality gate).')
    expect(checkRunOutput(r, { mode: 'block', override: null, detailsUrl: 'u' }).conclusion).toBe('action_required')
    expect(checkRunOutput(r, { mode: 'warn', override: null, detailsUrl: 'u' }).conclusion).toBe('neutral')
  })

  describe('a change too large to read in full', () => {
    const noDiff = (filename: string): PrCheckFile => ({ filename, patch: null, head: null })
    const screens = Array.from({ length: 4 }, (_, i) => noDiff(`src/components/Card${i}.tsx`))
    const styles = [noDiff('src/app.css'), noDiff('src/theme.scss')]
    const r = run([...screens, ...styles], { state: 'none', why: '' }, false)

    it('every reason says something, and says it once', () => {
      expect(r.outcome).toBe('not_checked')
      expect(r.reasons.filter((x) => x.trim() === '')).toEqual([])
      expect(new Set(r.reasons).size).toBe(r.reasons.length)
      expect(r.checks.filter((c) => c.detail.trim() === '')).toEqual([])
      expect(r.checks[0]).toMatchObject({ id: 'screens', status: 'not_checked', detail: 'The screens were not compared, because Mushi Mushi could not read the whole change.' })
    })

    it('the files without a diff are one line with one number, and it says what it counts', () => {
      const about = r.reasons.filter((x) => x.includes('no diff'))
      expect(about).toEqual(['GitHub sent no diff for 6 screen, style and copy files (src/components/Card0.tsx, src/components/Card1.tsx, src/components/Card2.tsx and 3 more), so they were not checked.'])
      for (const id of ['design_rules', 'comprehension', 'facts']) expect(r.checks.find((c) => c.id === id), id).toMatchObject({ status: 'not_checked', detail: about[0] })
    })

    it("GitHub's table has a reason in every row", () => {
      const { summary } = checkRunOutput(r, { mode: 'block', override: null, detailsUrl: 'u' })
      expect(summary).not.toMatch(/\|\s*\|\s*$/m)
    })

    it('content facts say "not all read" where a file with facts was not read, and "none changed" only when all were', () => {
      const facts = (files: PrCheckFile[]) => run(files, { state: 'none', why: 'No worker.' }).checks.find((c) => c.id === 'facts')!
      expect(facts([noDiff('docs/legal/terms.md')])).toMatchObject({ status: 'not_checked', label: 'Content facts: not all read', detail: expect.stringContaining('(docs/legal/terms.md)') })
      expect(facts([noDiff('src/server/big.sql'), noDiff('src/components/Card.test.tsx')])).toMatchObject({ status: 'not_needed', label: 'Content facts: none changed' })
      // Moved without an edit, or deleted: nothing was left unread.
      expect(facts([{ ...noDiff('src/components/Card.tsx'), status: 'renamed', changes: 0 }]).status).toBe('not_needed')
      expect(facts([{ ...noDiff('src/components/Card.tsx'), status: 'removed' }]).status).toBe('not_needed')
      // A changed fact that was read still leads.
      const price: PrCheckFile = { filename: 'src/locales/en.json', status: 'modified', patch: '@@ -1 +1 @@\n-"price": "Now $5 a month"\n+"price": "Now $9 a month"', head: null }
      expect(facts([price, noDiff('src/components/Card.tsx')])).toMatchObject({ status: 'fail', label: 'Content facts: 1 changed' })
    })

    it('one file reads as one', () => {
      const one = run([noDiff('src/components/Card.tsx')], { state: 'none', why: 'No worker.' })
      expect(one.reasons).toContain('GitHub sent no diff for 1 screen file (src/components/Card.tsx), so it was not checked.')
    })
  })

  it('holds on a confirmed drop of 2, and on a page falling below the floor', () => {
    const files = [added('src/Page.tsx', ['export const P = () => <p>Hello there</p>'])]
    const drop = run(files, { state: 'pair', pair: [page('/settings', 7, 5)] })
    expect(drop.outcome).toBe('hold')
    expect(drop.checks[0]!.label).toBe('Screens: 7 → 5 on /settings (held)')
    const floor = run(files, { state: 'pair', pair: [page('/home', 6.5, 5)] })
    expect(floor.outcome).toBe('hold')
    expect(floor.checks[0]!.label).toBe('Screens: 6.5 → 5 on /home, below the floor of 6 (held)')
    // Wobbling across the floor by the noise is not a fall.
    expect(run(files, { state: 'pair', pair: [page('/home', 6, 5.5)] }).outcome).toBe('pass')
    // A page that was already under the floor and stayed level does not hold.
    expect(run(files, { state: 'pair', pair: [page('/home', 5, 5)] }).outcome).toBe('pass')
    const held = checkRunOutput(drop, { mode: 'block', override: null, detailsUrl: 'u' })
    expect(held.conclusion).toBe('failure')
    expect(held.title).toBe('Needs you: held. /settings fell 2 on two judgments of each side (noise ±0.5; the hold line is 2).')
  })

  // ADR 0122, lead 2026-12-05: a side-by-side look that never came is neutral, never a hold or a stop.
  it('a timed-out side-by-side look is an advisory Not checked: neutral on GitHub in block mode', () => {
    const files = [added('src/Page.tsx', ['export const P = () => <p>Hello there</p>'])]
    const pair = [page('/settings', 7, 4)]
    const waiting = evaluatePrCheck({ files, filesComplete: true, screens: { state: 'pair', pair }, policy, pairwise: true })
    expect(waiting.checks[0]).toMatchObject({ status: 'not_checked' })
    expect(waiting.checks[0]!.advisory).toBeUndefined()
    expect(checkRunOutput(waiting, { mode: 'block', override: null, detailsUrl: 'u' }).conclusion).toBe('action_required')
    const late = evaluatePrCheck({ files, filesComplete: true, screens: { state: 'pair', pair }, policy, pairwise: true, pairwiseTimedOut: true })
    expect(late.outcome).toBe('not_checked')
    expect(late.checks[0]).toMatchObject({ status: 'not_checked', advisory: true, label: 'Screens not compared (timed out)' })
    const out = checkRunOutput(late, { mode: 'block', override: null, detailsUrl: 'u' })
    expect(out.conclusion).toBe('neutral')
    expect(out.title).toContain('Screens not compared (timed out)')
    // Another gap or a hold keeps its weight.
    expect(conclusionFor('hold', 'block', null, true)).toBe('failure')
    expect(conclusionFor('not_checked', 'block', null, false)).toBe('action_required')
  })

  it('holds on a comprehension or destructive rule, listing file and line in the check text', () => {
    const r = run(
      [added('src/D.tsx', ['export function Row() {', '  const [remove, setRemove] = useState(() => new Set(all))', '  return <button onClick={() => setConfirm(true)}>Remove selected</button>', '}'])],
      { state: 'pair', pair: [page('/', 7, 7)] },
    )
    expect(r.outcome).toBe('hold')
    expect(r.checks.find((c) => c.id === 'destructive')!.status).toBe('fail')
    const out = checkRunOutput(r, { mode: 'block', override: null, detailsUrl: 'u' })
    expect(out.text).toContain('`src/D.tsx:2`')
  })

  it('a file list Mushi could not read in full is Not checked', () => {
    const r = run([added('README.md', ['hi'])], { state: 'none', why: 'n/a' }, false)
    expect(r.outcome).toBe('not_checked')
    expect(r.reasons.join(' ')).toContain('3,000')
  })

  it('waiting for screens is Not checked until they come back', () => {
    const r = run([added('src/Page.tsx', ['<p>x</p>'])], { state: 'waiting', note: 'A worker of this app is capturing.' })
    expect(r.outcome).toBe('not_checked')
    expect(r.checks[0]!.label).toBe('Screens: being captured')
  })
})

describe('conclusionFor and the override', () => {
  it('maps every outcome per mode, and an override to success with who and why', () => {
    expect(conclusionFor('pass', 'block', null)).toBe('success')
    expect(conclusionFor('hold', 'block', null)).toBe('failure')
    expect(conclusionFor('not_checked', 'block', null)).toBe('action_required')
    expect(conclusionFor('hold', 'warn', null)).toBe('neutral')
    expect(conclusionFor('hold', 'block', { by: 'kenji', reason: 'copy only' })).toBe('success')
    const out = checkRunOutput({ outcome: 'hold', checks: [], reasons: ['x'] }, { mode: 'block', override: { by: 'kenji', reason: 'reviewed the screens myself' }, detailsUrl: 'u' })
    expect(out.title).toBe('Overridden by kenji: reviewed the screens myself')
    expect(out.summary).toContain('Without the override this head is **Needs you**')
  })

  it('keeps text from the pull request inside its table cell', () => {
    const out = checkRunOutput({ outcome: 'hold', checks: [{ id: 'comprehension', status: 'fail', label: 'a | b', detail: 'line\nbreak `tick`' }], reasons: ['r'] }, { mode: 'block', override: null, detailsUrl: 'u' })
    expect(out.summary).toContain('| a \\| b | Needs you | line break \'tick\' |')
  })

  it('escapes a backslash first, so a name ending in one cannot unescape the cell bar', () => {
    const out = checkRunOutput({ outcome: 'hold', checks: [{ id: 'comprehension', status: 'fail', label: 'dir\\', detail: 'a\\|b' }], reasons: ['r'] }, { mode: 'block', override: null, detailsUrl: 'u' })
    expect(out.summary).toContain('| dir\\\\ | Needs you | a\\\\\\|b |')
  })
})

describe('the policy fields of Mushi check', () => {
  // Upgrade rule (2026-12-05): an app with no floor stored keeps its old behaviour (no floor);
  // new apps get 6 from the column default. This test asserted a code default of 6 before.
  it('defaults to off with no floor when none is stored, and reads and validates the columns', () => {
    expect(QUALITY_POLICY_DEFAULTS.prCheckMode).toBe('off')
    expect(QUALITY_POLICY_DEFAULTS.screensFloor).toBe(0)
    expect(qualityPolicyFromRow({ pr_check_mode: 'block', screens_floor: 0 })).toMatchObject({ prCheckMode: 'block', screensFloor: 0 })
    expect(qualityPolicyFromRow({ pr_check_mode: 'block', screens_floor: 6 })).toMatchObject({ screensFloor: 6 })
    expect(qualityPolicyFromRow({ pr_check_mode: 'nope', screens_floor: 12 })).toMatchObject({ prCheckMode: 'off', screensFloor: 0 })
    expect(parseQualityPolicyPatch({ prCheckMode: 'block' })).toEqual({ ok: false, message: "Say why you change the gate's mode (a few words). It goes to the audit log." })
    expect(parseQualityPolicyPatch({ prCheckMode: 'block', reason: 'dogfood on our own PRs' })).toEqual({ ok: true, patch: { pr_check_mode: 'block' } })
    expect(parseQualityPolicyPatch({ screensFloor: 10 })).toEqual({ ok: false, message: 'screensFloor is 0 (no floor) to 9.' })
    expect(parseQualityPolicyPatch({ screensFloor: 7 })).toEqual({ ok: true, patch: { screens_floor: 7 } })
  })

  it('a fix gate without a floor (0) keeps ADR 0112 behaviour', () => {
    expect(pairVerdict([page('/home', 6.5, 5)], { scoreDrop: 2, floor: 0 }).verdict).toBe('ship')
    expect(pairVerdict([page('/home', 6.5, 5)], { scoreDrop: 2, floor: 6 }).verdict).toBe('hold')
    // A page exactly on the floor that falls 1.5 (under the 2-point line, over the 1-point margin) holds.
    expect(pairVerdict([page('/home', 6, 4.5)], { scoreDrop: 2, floor: 6 }).verdict).toBe('hold')
    // A fall of exactly the margin does not.
    expect(pairVerdict([page('/home', 6, 5)], { scoreDrop: 2, floor: 6 }).verdict).toBe('ship')
    // One judgment under the floor waits for a second look, like a drop.
    expect(pairVerdict([page('/home', 6.5, 5, false)], { scoreDrop: 2, floor: 6 }).needsConfirm).toEqual(['/home'])
  })
})

describe('rules every pull request gets (ADR 0116)', () => {
  const none: PrScreens = { state: 'none', why: 'n/a' }

  it('a CI or workflow change always holds, whoever opened it', () => {
    const r = run([added('.github/workflows/release-mobile.yml', ['on: push'])], none)
    expect(r.outcome).toBe('hold')
    expect(r.checks.find((c) => c.id === 'ci_config')).toMatchObject({ status: 'fail', label: 'CI and workflows: 1 file changed' })
    expect(r.reasons[0]).toContain('always wait for a person')
    for (const f of ['.github/actions/setup/action.yml', '.github/CODEOWNERS', '.gitlab-ci.yml', '.husky/pre-push', 'lefthook.yml']) {
      expect(run([added(f, ['x'])], none).outcome).toBe('hold')
    }
    expect(run([added('docs/github-workflows.md', ['x'])], none).checks.find((c) => c.id === 'ci_config')!.status).toBe('not_needed')
  })

  it('a changed content fact holds, and the check text lists it before and after', () => {
    const file = { filename: 'locales/en/pricing.json', head: null, patch: ['@@ -1 +1 @@', '-  "pro": "Pro, $9 a month"', '+  "pro": "Pro, $12 a month"'].join('\n') }
    const r = run([file], none)
    expect(r.outcome).toBe('hold')
    const out = checkRunOutput(r, { mode: 'block', override: null, detailsUrl: 'u' })
    expect(out.text).toContain('| `locales/en/pricing.json:1` | "pro": "Pro, $9 a month" | "pro": "Pro, $12 a month" |')
  })

  // D22 as changed by the lead, on the owner's delegation (2026-12-10, review r3 P0-2): 202 held fixes shipped in batches
  // in 31 days with no person deciding. A fold agent's "Resolved <id>" line no longer clears a hold; a person's decision does.
  it('a folded fix whose AI review held holds the PR until a person decides it; a "Resolved" line does not clear it', () => {
    const files = [added('README.md', ['x'])]
    const held = run(files, none)
    expect(held.checks.find((c) => c.id === 'folded_fixes')!.status).toBe('not_needed')
    const fold = (folded: Array<FoldedFix>) => evaluatePrCheck({ files, filesComplete: true, screens: none, policy, folded })
    const id = '3f2c1a9e-0b7d-4c1e-9a55-0d9e8a7b6c5d'
    const r = fold([{ reportId: id, verdict: 'hold', explained: false, attemptId: 'att-1', decideUrl: 'https://console.test/fixes?view=holds&held=att-1' }, { reportId: 'aaaaaaaa-0b7d-4c1e-9a55-0d9e8a7b6c5d', verdict: 'merge', explained: false }])
    expect(r.outcome).toBe('hold')
    const item = r.checks.find((c) => c.id === 'folded_fixes')!
    expect(item).toMatchObject({ status: 'fail', label: 'Folded fixes: 1 of 2 held, no person decided', evidence: { heldAttemptIds: ['att-1'] } })
    expect(item.detail).toContain('A person decides whether it ships')
    expect(item.detail).toContain('Decide it here: https://console.test/fixes?view=holds&held=att-1')
    // The fold agent's explanation is shown, and it does not decide.
    const explained = fold([{ reportId: id, verdict: 'fix_first', explained: true }])
    expect(explained.outcome).toBe('hold')
    expect(explained.checks.find((c) => c.id === 'folded_fixes')!.detail).toContain('it does not decide')
    // "Fix first" holds like "hold".
    expect(fold([{ reportId: id, verdict: 'fix_first', explained: false }]).outcome).toBe('hold')
    // Never reviewed: nobody checked it, so not a pass.
    expect(fold([{ reportId: id, verdict: null, explained: false }]).outcome).toBe('not_checked')
  })

  // D28 (lead, 2026-12-10): every app ran Report only, so an undecided held fix was shown and merged anyway.
  it('an undecided held member fails the GitHub check in Report only too; other findings stay neutral there; Off never posts', () => {
    const files = [added('README.md', ['x'])]
    const id = '3f2c1a9e-0b7d-4c1e-9a55-0d9e8a7b6c5d'
    const fold = (f: Partial<FoldedFix>) => evaluatePrCheck({ files, filesComplete: true, screens: none, policy, folded: [{ reportId: id, verdict: 'hold', explained: true, attemptId: 'att-1', ...f }] })
    const undecided = fold({})
    const out = checkRunOutput(undecided, { mode: 'warn', override: null, detailsUrl: 'u' })
    expect(out.conclusion).toBe('failure')
    expect(out.summary).toContain('except for a fix the AI review held')
    expect(checkRunOutput(fold({ person: 'needs_fix' }), { mode: 'warn', override: null, detailsUrl: 'u' }).conclusion).toBe('failure')
    expect(checkRunOutput(fold({ person: 'cleared' }), { mode: 'warn', override: null, detailsUrl: 'u' }).conclusion).toBe('success')
    expect(checkRunOutput(undecided, { mode: 'block', override: null, detailsUrl: 'u' }).conclusion).toBe('failure')
    // Another finding in Report only: unchanged, neutral.
    const facts = run([{ filename: 'locales/en/pricing.json', head: null, patch: ['@@ -1 +1 @@', '-  "pro": "Pro, $9 a month"', '+  "pro": "Pro, $12 a month"'].join('\n') }], none)
    expect(facts.outcome).toBe('hold')
    expect(checkRunOutput(facts, { mode: 'warn', override: null, detailsUrl: 'u' }).conclusion).toBe('neutral')
    // A quality-gate hold on a member the review passed is not a held member: neutral in Report only.
    const quality = evaluatePrCheck({ files, filesComplete: true, screens: none, policy, folded: [{ reportId: id, verdict: 'merge', explained: false, quality: { verdict: 'hold', approved: false } }] })
    expect(checkRunOutput(quality, { mode: 'warn', override: null, detailsUrl: 'u' }).conclusion).toBe('neutral')
    expect(conclusionFor('hold', 'off', null, false, true)).toBe('neutral')
    expect(conclusionFor('hold', 'warn', null, false, true)).toBe('failure')
    expect(conclusionFor('hold', 'warn', { by: 'owner', reason: 'read it' } as never, false, true)).toBe('success')
  })

  it('a person\'s decision is the only thing that lets a held member through', () => {
    const files = [added('README.md', ['x'])]
    const id = '3f2c1a9e-0b7d-4c1e-9a55-0d9e8a7b6c5d'
    const fold = (f: Partial<FoldedFix>) => evaluatePrCheck({ files, filesComplete: true, screens: none, policy, folded: [{ reportId: id, verdict: 'hold', explained: true, attemptId: 'att-1', ...f }] })
    expect(fold({ person: 'cleared' }).outcome).toBe('pass')
    expect(fold({ person: 'cleared' }).checks.find((c) => c.id === 'folded_fixes')).toMatchObject({ status: 'pass', evidence: { heldAttemptIds: ['att-1'] } })
    expect(fold({ person: null }).outcome).toBe('hold')
    const needsFix = fold({ person: 'needs_fix' })
    expect(needsFix.outcome).toBe('hold')
    expect(needsFix.checks.find((c) => c.id === 'folded_fixes')).toMatchObject({ status: 'fail', label: 'Folded fixes: 1 of 1 a person said needs a fix' })
    // A person cleared it, and it is high-risk: it still waits for a person to read its diff (ADR 0132).
    expect(fold({ person: 'cleared', diffRead: { need: { required: true, areas: ['sign-in'] }, status: 'not_read' } }).outcome).toBe('hold')
    expect(fold({ person: 'cleared', diffRead: { need: { required: true, areas: ['sign-in'] }, status: 'read' } }).outcome).toBe('pass')
    // A held fix the batch does not list fails until it is listed, even when a person cleared it.
    expect(fold({ person: 'cleared', unlistedPr: 1414 }).checks.find((c) => c.id === 'folded_fixes')!.label).toBe('Folded fixes: 1 held fix not listed')
  })

  // S-D (audit-pipeline Critical #1, pr_check_fold_quality): a fold is checked like its members.
  it('a folded fix the quality gate held, or asked a person about, holds the fold until an owner approves it; a Resolved line does not clear it', () => {
    const files = [added('README.md', ['x'])]
    const id = '3f2c1a9e-0b7d-4c1e-9a55-0d9e8a7b6c5d'
    const fold = (quality: { verdict: 'ship' | 'hold' | 'needs_you'; approved: boolean } | null | undefined) =>
      evaluatePrCheck({ files, filesComplete: true, screens: none, policy, folded: [{ reportId: id, verdict: 'merge', explained: true, ...(quality === undefined ? {} : { quality }) }] })
    const held = fold({ verdict: 'hold', approved: false })
    expect(held.outcome).toBe('hold')
    expect(held.checks.find((c) => c.id === 'folded_fixes')).toMatchObject({ status: 'fail', label: 'Folded fixes: 1 of 1 the quality gate held' })
    expect(fold({ verdict: 'needs_you', approved: false }).outcome).toBe('hold')
    expect(fold({ verdict: 'hold', approved: true }).outcome).toBe('pass')
    expect(fold({ verdict: 'ship', approved: false }).outcome).toBe('pass')
    // No stored verdict, or the flag off (no quality field): the AI review decides, as before.
    expect(fold(null).outcome).toBe('pass')
    expect(fold(undefined).outcome).toBe('pass')
  })
})

describe('the screens floor on upgrade (migration 20261205300000)', () => {
  const sql = readFileSync(fileURLToPath(new URL('../../supabase/migrations/20261205300000_pr_checks.sql', import.meta.url)), 'utf8')
  it('fills apps that exist with 0 (no floor) and gives new apps the default floor', () => {
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS screens_floor smallint NOT NULL DEFAULT 0$/m)
    expect(sql).toContain(`ALTER TABLE public.project_settings ALTER COLUMN screens_floor SET DEFAULT ${DEFAULT_SCREEN_FLOOR};`)
    expect(sql.indexOf('SET DEFAULT')).toBeGreaterThan(sql.indexOf('ADD COLUMN IF NOT EXISTS screens_floor'))
  })
})

describe('content facts item: a routine date stamp passes, with the rows shown', () => {
  const bump = (from: string, to: string): PrCheckFile => ({
    filename: 'src/content/public-docs/manifest.ts',
    head: null,
    patch: `@@ -603,1 +603,1 @@
-    lastUpdated: "${from}",
+    lastUpdated: "${to}",`,
  })
  const facts = (files: PrCheckFile[], headDate?: string) =>
    evaluatePrCheck({ files, filesComplete: true, headDate, screens: { state: 'none', why: 'n/a' }, policy }).checks.find((c) => c.id === 'facts')

  it("passes a stamp moved to the head commit's day and still lists it", () => {
    const item = facts([bump('2026-11-10', '2026-12-05')], '2026-12-05T09:12:00Z')
    expect(item).toMatchObject({ status: 'pass', label: 'Content facts: 1 date stamp updated' })
    expect(item?.facts).toHaveLength(1)
  })

  it("holds the same change when the head commit's date is unknown", () => {
    expect(facts([bump('2026-11-10', '2026-12-05')])).toMatchObject({ status: 'fail' })
  })
})

describe('overrideCarries: only line-level holds with byte-identical lines carry', () => {
  const fact = (after: string) => ({ id: 'facts' as const, status: 'fail' as const, label: 'Content facts: 1 changed', facts: [{ file: 'src/content/plans.ts', line: 12, before: '$9', after }] })
  it('the same fact on another line carries; a changed one or a new item does not', () => {
    expect(overrideCarries([fact('$12')], [{ ...fact('$12'), facts: [{ file: 'src/content/plans.ts', line: 40, before: '$9', after: '$12' }] }])).toBe(true)
    expect(overrideCarries([fact('$12')], [fact('$15')])).toBe(false)
    expect(overrideCarries([fact('$12')], [fact('$12'), { id: 'ci_config', status: 'fail', label: 'CI and workflows: 1 file changed' }])).toBe(false)
  })
  it('a screen hold has no lines to compare, so it never carries', () => {
    const screens = { id: 'screens' as const, status: 'fail' as const, label: 'Screens: 7 → 5 on /settings (held)' }
    expect(overrideCarries([screens], [screens])).toBe(false)
  })
  it('the stored reason names the head once, however often it carries', () => {
    expect(carriedOverrideReason('c'.repeat(40), carriedOverrideReason('b'.repeat(40), 'checked'))).toBe('Carried from ccccccc: checked')
  })
})

// ADR 0116 Block promotion (lead 2026-12-06): a setup gap is advisory, says why, links, is never OK and is counted.
describe('setup gaps: advisory, linked, never OK, counted', () => {
  const ui = [added('apps/admin/src/pages/Home.tsx', ['<p>Hi</p>'])]
  const setup: PrScreens = { state: 'setup', why: 'n/a', settingsUrl: 'https://mushi.example/fixes?view=attempts&project=p1#quality-gate' }

  it('no serve command: screens Not checked with the exact reason and the setting link, advisory (neutral in Block), never OK', () => {
    const r = run(ui, setup)
    const s = r.checks.find((c) => c.id === 'screens')!
    expect(s).toMatchObject({ status: 'not_checked', advisory: true, label: 'Screens: not compared (no serve command set)', evidence: { setup: 'serve_command' } })
    expect(s.detail.startsWith('Screens not compared: no serve command set for this app.')).toBe(true)
    expect(s.detail).toContain('https://mushi.example/fixes?view=attempts&project=p1#quality-gate')
    expect(r.outcome).toBe('not_checked')
    expect(checkRunOutput(r, { mode: 'block', override: null, detailsUrl: 'https://mushi.example/fixes' }).conclusion).toBe('neutral')
  })

  it('an incomplete file list keeps it a blocking Not checked; a hold next to it still blocks', () => {
    const partial = run(ui, setup, false)
    expect(partial.checks.find((c) => c.id === 'screens')!.advisory).toBeUndefined()
    expect(checkRunOutput(partial, { mode: 'block', override: null, detailsUrl: 'https://mushi.example/fixes' }).conclusion).toBe('action_required')
    const held = run([...ui, added('.github/workflows/ci.yml', ['on: push'])], setup)
    expect(held.outcome).toBe('hold')
    expect(checkRunOutput(held, { mode: 'block', override: null, detailsUrl: 'https://mushi.example/fixes' }).conclusion).not.toBe('neutral')
  })

  it('screensCoverage and policiesCoverage count compared, setup gaps and other not-compared items', () => {
    const row = (ui_touched: boolean, ...checks: Array<Record<string, unknown>>) => ({ status: 'done', ui_touched, checks })
    const rows = [
      row(true, { id: 'screens', status: 'pass' }, { id: 'policies', status: 'fail' }),
      row(true, { id: 'screens', status: 'fail' }, { id: 'policies', status: 'not_needed' }),
      row(true, { id: 'screens', status: 'not_checked', advisory: true, evidence: { setup: 'serve_command' } }, { id: 'policies', status: 'not_checked', evidence: { setup: 'security_scan' } }),
      row(true, { id: 'screens', status: 'not_checked' }, { id: 'policies', status: 'not_checked' }),
      row(false, { id: 'screens', status: 'not_needed' }),
      { status: 'running', ui_touched: true, checks: [{ id: 'screens', status: 'pass' }] },
    ]
    expect(screensCoverage(rows)).toEqual({ touched: 4, compared: 2, unconfigured: 1, notCompared: 1 })
    expect(policiesCoverage(rows)).toEqual({ touched: 3, compared: 1, unconfigured: 1, notCompared: 1 })
  })
})

// Hold sample (lead 2026-12-06): design rules 0 of 8, destructive 0 of 2, easy to understand 0 of 1 right.
describe('pr_check_rules_advisory: rules that held wrongly are shown and counted, never a hold', () => {
  const none: PrScreens = { state: 'none', why: 'n/a' }
  const out = (r: ReturnType<typeof evaluatePrCheck>) => checkRunOutput(r, { mode: 'block', override: null, detailsUrl: 'https://mushi.example/fixes' })
  const hex = [added('apps/admin/src/pages/Home.tsx', ['const c = "#E8387F"'])]

  it('a design-rule finding is advisory: outcome pass, Note on GitHub, neutral (never success, never a stop)', () => {
    const setup: PrScreens = { state: 'setup', why: 'n/a', settingsUrl: 'https://mushi.example/fixes?view=attempts#quality-gate' }
    const r = evaluatePrCheck({ files: hex, filesComplete: true, screens: setup, policy, rulesAdvisory: true })
    expect(r.checks.find((c) => c.id === 'design_rules')).toMatchObject({ status: 'fail', advisory: true })
    expect(r.outcome).not.toBe('hold')
    const o = out(r)
    expect(o.conclusion).toBe('neutral')
    expect(o.summary).toContain('| Note |')
    // Without the flag it holds, as before.
    expect(evaluatePrCheck({ files: hex, filesComplete: true, screens: setup, policy }).outcome).toBe('hold')
  })

  it('destructive and easy-to-understand findings are advisory too; CI config and facts still hold', () => {
    const ddl = [added('supabase/functions/_shared/cleanup.ts', ['export const sql = (t: string) => `drop table if exists ${t};`'])]
    const r = evaluatePrCheck({ files: ddl, filesComplete: true, screens: none, policy, rulesAdvisory: true })
    expect(r.checks.find((c) => c.id === 'destructive')).toMatchObject({ status: 'fail', advisory: true })
    // Nothing else to say: the outcome passes, but GitHub shows neutral, never a plain success.
    expect(r.outcome).toBe('pass')
    expect(out(r).conclusion).toBe('neutral')
    const ci = evaluatePrCheck({ files: [added('.github/workflows/ci.yml', ['on: push'])], filesComplete: true, screens: none, policy, rulesAdvisory: true })
    expect(ci.outcome).toBe('hold')
    expect(ci.checks.find((c) => c.id === 'ci_config')!.advisory).toBeUndefined()
  })

  it('a CI change that only bumps pinned action SHAs is advisory; anything else in it still holds', () => {
    const bump = {
      filename: '.github/workflows/security.yml',
      status: 'modified',
      patch: [
        '@@ -20,2 +20,2 @@',
        '-      - uses: github/codeql-action/init@' + 'a'.repeat(40) + ' # v3.27.0',
        '+      - uses: github/codeql-action/init@' + 'b'.repeat(40) + ' # v3.28.1',
      ].join('\n'),
    }
    expect(onlyPinnedActionBumps([bump])).toBe(true)
    const r = evaluatePrCheck({ files: [bump], filesComplete: true, screens: none, policy, rulesAdvisory: true })
    expect(r.checks.find((c) => c.id === 'ci_config')).toMatchObject({ status: 'fail', advisory: true, evidence: { pinnedBumpOnly: true } })
    expect(out(r).conclusion).toBe('neutral')
    const tag = { ...bump, patch: bump.patch.replace('b'.repeat(40) + ' # v3.28.1', 'v3') }
    expect(onlyPinnedActionBumps([tag])).toBe(false)
    const swap = { ...bump, patch: bump.patch.replace('+      - uses: github/codeql-action/init@', '+      - uses: someone/else@') }
    expect(onlyPinnedActionBumps([swap])).toBe(false)
    const more = { ...bump, patch: `${bump.patch}\n+      - run: curl https://example.com | sh` }
    expect(onlyPinnedActionBumps([more])).toBe(false)
    expect(onlyPinnedActionBumps([bump, added('src/x.ts', ['x'])])).toBe(false)
    // Re-sample (mushi-mushi #1350): a new major version (setup-java v4 to v6) is a change a person looks at.
    const major = { ...bump, patch: bump.patch.replace('# v3.28.1', '# v4.0.0') }
    expect(onlyPinnedActionBumps([major])).toBe(false)
    const noComment = { ...bump, patch: bump.patch.replace(' # v3.28.1', '') }
    expect(onlyPinnedActionBumps([noComment])).toBe(false)
    expect(evaluatePrCheck({ files: [bump], filesComplete: true, screens: none, policy }).outcome).toBe('hold')
  })
})

// #1411 (pr_checks 89e8f1d0): copy inside components the change deletes whole was held as changed facts.
describe('content facts: copy deleted with its file is noted, not held', () => {
  const none: PrScreens = { state: 'none', why: 'n/a' }
  const deleted = (filename: string, lines: string[]): PrCheckFile => ({ filename, status: 'removed', head: null, patch: [`@@ -1,${lines.length} +0,0 @@`, ...lines.map((l) => `-${l}`)].join('\n') })
  const facts = (files: PrCheckFile[], deletedCopyNote = true) => evaluatePrCheck({ files, filesComplete: true, screens: none, policy, deletedCopyNote }).checks.find((c) => c.id === 'facts')!

  it('only copy in deleted files: a pass with the rows shown and why', () => {
    const item = facts([deleted('src/components/StageDrawer.tsx', ['  <p>No health checks in the last 14 days.</p>'])])
    expect(item).toMatchObject({ status: 'pass', label: 'Content facts: 1 removed with deleted file' })
    expect(item.facts).toHaveLength(1)
    // Outside the pr_check_deleted_copy_note ring it holds, as before.
    expect(facts([deleted('src/components/StageDrawer.tsx', ['  <p>No health checks in the last 14 days.</p>'])], false).status).toBe('fail')
  })

  it('a real change beside it still holds, and says the deleted ones were noted', () => {
    const kept: PrCheckFile = { filename: 'src/pages/Health.tsx', status: 'modified', head: null, patch: '@@ -1,1 +1,1 @@\n-  <p>Error rate above 5%</p>\n+  <p>Error rate above the limit</p>' }
    const item = facts([kept, deleted('src/components/StageDrawer.tsx', ['  <p>No health checks in the last 14 days.</p>'])])
    expect(item.status).toBe('fail')
    expect(item.detail).toContain('went with files this change deletes')
  })

  it('a legal or plan file deleted whole still holds', () => {
    expect(facts([deleted('src/content/legal/terms.md', ['Fees are $9 a month.'])]).status).toBe('fail')
    expect(facts([deleted('src/plans.ts', ['  reports: 50,'])]).status).toBe('fail')
  })

  // #1411's three remaining holds: a panel removed whole from a file the change keeps.
  it('copy in a panel removed whole from a kept file is noted the same way', () => {
    const panel = ['        {showSpend && (', '          <dl>', '            <dt>Mushi Mushi AI spend (30 days)</dt>', '            <dd>{spendText(card)}</dd>', '          </dl>', '        )}']
    const cut: PrCheckFile = { filename: 'apps/admin/src/components/portfolio/PortfolioCardTile.tsx', status: 'modified', head: null, patch: [`@@ -112,${panel.length + 2} +111,2 @@`, '         )}', ...panel.map((l) => `-${l}`), '         <div className="mt-auto">'].join('\n') }
    const item = facts([cut])
    expect(item).toMatchObject({ status: 'pass', label: 'Content facts: 1 removed with deleted panel' })
    expect(facts([cut, deleted('src/components/StageDrawer.tsx', ['  <p>No health checks in the last 14 days.</p>'])]).label).toBe('Content facts: 2 removed with deleted files and panels')
    // Outside the pr_check_deleted_copy_note ring it holds, as before.
    expect(facts([cut], false).status).toBe('fail')
    // Beside a real change, the note names panels too.
    const kept: PrCheckFile = { filename: 'src/pages/Health.tsx', status: 'modified', head: null, patch: '@@ -1,1 +1,1 @@\n-  <p>Error rate above 5%</p>\n+  <p>Error rate above the limit</p>' }
    expect(facts([kept, cut]).detail).toContain('went with panels this change removes whole')
    // Extracted into a new component with 30 days made 7 on the way: held.
    const extracted: PrCheckFile = { filename: 'apps/admin/src/components/portfolio/SpendPanel.tsx', status: 'added', head: null, patch: [`@@ -0,0 +1,${panel.length} @@`, ...panel.map((l) => `+${l.replace('30 days', '7 days')}`)].join('\n') }
    expect(facts([cut, extracted])).toMatchObject({ status: 'fail', label: 'Content facts: 1 changed' })
  })
})
