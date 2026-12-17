/**
 * FILE: risk-words.test.ts
 * PURPOSE: The sensitive areas a fix touches that its file names do not show (risk-words.ts), and that
 *          every gate reads them through the one rule, quality-gate.ts changeRisk: tax and accounting,
 *          money, and who may see or change whose data. Ordinary reports that share a word stay as they
 *          were. A report Mushi cannot read is never "nothing sensitive".
 */
import { describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { changedAreas, saidAreas } from '../../supabase/functions/_shared/risk-words.ts'
import { changeRisk, pathRisk, riskCheck, riskSeverity } from '../../supabase/functions/_shared/quality-gate.ts'
import { reportTier } from '../../supabase/functions/_shared/report-risk.ts'
import { diffReadNeed } from '../../supabase/functions/_shared/diff-read-gate.ts'
import { fixAboutAreas, REPORT_UNREAD } from '../../supabase/functions/_shared/fix-about-db.ts'
import { computeExpectation, raiseForReport, RISK_RULES, type Expectation } from '../../supabase/functions/_shared/expectation-contract.ts'
import { fillMissingExpectations } from '../../supabase/functions/_shared/expectation-fill.ts'

describe('what a report is about', () => {
  it.each([
    ['The consumption tax on the receipt is wrong', 'tax and accounting'],
    ['法定調書の一覧に去年の分がない', 'tax and accounting'],
    ['減価償却の金額が合わない', 'tax and accounting'],
    ['The payroll list skips people who left', 'tax and accounting'],
    ['The form still uses the yearly limit of last year', 'tax and accounting'],
    ['A refund is counted twice', 'payments'],
    ["One person can open another customer's document", 'permissions'],
    ["The list shows other accounts' background jobs", 'permissions'],
    ['A read-only member can save changes', 'permissions'],
    ['The table has no row-level security', 'permissions'],
  ])('%s', (text, area) => {
    expect(saidAreas(text)).toContain(area)
  })

  it.each([
    'Opening my account page shows a blank screen',
    'The keyboard covers the field because the layout is not accounting for its height',
    'Switching to another account signs me out',
    'The button has the wrong role for screen readers',
    'Uploads fail above the size limit',
    'The taxi icon is blurry',
    'A different person should be easy to pick in the menu',
    '',
  ])('leaves an ordinary report alone: %s', (text) => {
    expect(saidAreas(text)).toEqual([])
  })
})

describe('what a diff says', () => {
  const f = (lines: string, filename = 'src/services/reminder.ts') => ({ filename, patch: `@@ -1,2 +1,2 @@\n${lines}` })
  it('reads added and removed code', () => {
    expect(changedAreas(f('+const limit = withholdingLimit(year)'))).toEqual(['tax and accounting'])
    expect(changedAreas(f('-  return consumptionTaxRate * amount'))).toEqual(['tax and accounting'])
    expect(changedAreas(f("+  .eq('user_id', caller.id)"))).toEqual(['permissions'])
    expect(changedAreas(f('-  if (row.ownerId !== caller.id) return null'))).toEqual(['permissions'])
    expect(changedAreas(f("+  if (role === 'viewer') return deny()"))).toEqual(['permissions'])
  })
  it('ignores unchanged lines, comments, docs, data and screen-reader roles', () => {
    expect(changedAreas(f(' const payroll = 1'))).toEqual([])
    expect(changedAreas(f('+// payroll is handled elsewhere'))).toEqual([])
    expect(changedAreas(f('+payroll', 'docs/guide.md'))).toEqual([])
    expect(changedAreas(f('+"payroll": 1', 'fixtures/a.json'))).toEqual([])
    expect(changedAreas(f('+<div role="button">'))).toEqual([])
    expect(changedAreas({ filename: 'src/a.ts', patch: null })).toEqual([])
  })
})

describe('the one risk rule', () => {
  const plain = [{ filename: 'src/services/reminder.ts', patch: '@@ -1 +1 @@\n-a\n+b' }]
  it('a path in tax, payroll or roles is high; look-alikes are not', () => {
    expect(pathRisk('src/services/payroll-guidance.ts')).toEqual({ tier: 'high', what: 'tax and accounting' })
    expect(pathRisk('src/lib/hotei-chosho-rules.ts').what).toBe('tax and accounting')
    expect(pathRisk('src/lib/useTenant.ts').what).toBe('permissions')
    expect(pathRisk('src/components/TaxiMap.tsx').tier).toBe('medium')
    expect(riskSeverity(['tax and accounting'])).toBe(1)
  })
  it("the report's areas and the changed lines raise an ordinary path, and never lower a high one", () => {
    expect(changeRisk(plain, true).tier).toBe('medium')
    expect(changeRisk(plain, true, ['tax and accounting'])).toEqual({ tier: 'high', high: [{ file: 'the report', what: 'tax and accounting' }] })
    expect(changeRisk([{ filename: 'src/a.ts', patch: '+const x = payrollTotal' }], true).high).toEqual([{ file: 'src/a.ts', what: 'tax and accounting' }])
    expect(changeRisk([{ filename: 'src/a.test.ts', patch: '+const x = payrollTotal' }], true).tier).toBe('low')
    expect(changeRisk([{ filename: 'db/migrations/1.sql', patch: null }], true, []).tier).toBe('high')
  })
  it('the gate says why a person looks first', () => {
    expect(riskCheck(plain, true, ['tax and accounting'])).toMatchObject({ status: 'needs_person', detail: 'Its report is about tax and accounting, so a person looks first, whichever model wrote it.' })
    expect(riskCheck([{ filename: 'src/payroll.ts', patch: null }], true, ['permissions']).detail).toBe('It changes tax and accounting (src/payroll.ts), and its report is about permissions, so a person looks first, whichever model wrote it.')
  })
  it('the read every high-risk fix needs follows it', () => {
    expect(diffReadNeed(plain, true)).toEqual({ required: false, areas: [] })
    expect(diffReadNeed(plain, true, ['tax and accounting'])).toEqual({ required: true, areas: ['tax and accounting'] })
  })
  it('a report is high before any fix exists, even when it names an ordinary file', () => {
    expect(reportTier({ title: 'The payroll total is wrong', component: 'src/services/reminder.ts' })).toBe('high')
    expect(reportTier({ title: 'The list jumps', component: 'src/components/List.tsx' })).toBe('low')
  })
})

describe('fixAboutAreas', () => {
  const attempts = [
    { id: 'a1', report_id: 'r1' },
    { id: 'a2', report_id: 'r2', combined_into: 'a1' },
    { id: 'a3', report_id: null },
  ]
  it("reads every report of a combined fix, and the diagnosis", async () => {
    const db = makeFakeDb({ fix_attempts: attempts, reports: [{ id: 'r1', title: 'The list jumps' }, { id: 'r2', title: 'Totals differ', description: 'The depreciation is off' }] })
    expect(await fixAboutAreas(db as never, ['a1'])).toEqual(['tax and accounting'])
  })
  it('a fix with no report has none; a report it cannot read waits for a person', async () => {
    expect(await fixAboutAreas(makeFakeDb({ fix_attempts: attempts, reports: [] }) as never, ['a3'])).toEqual([])
    expect(await fixAboutAreas(makeFakeDb({ fix_attempts: attempts, reports: [] }) as never, ['a1'])).toEqual([REPORT_UNREAD])
    const down = makeFakeDb({ fix_attempts: attempts }, { failRead: (t) => (t === 'fix_attempts' ? { code: 'XX000', message: 'down' } : null) })
    expect(await fixAboutAreas(down as never, ['a1'])).toEqual([REPORT_UNREAD])
  })
})

describe('the stored contract', () => {
  const contract = computeExpectation({ files: [{ filename: 'src/a.ts', patch: '+a' }], filesComplete: true, checks: [], outcome: 'ok' as never })
  it('is judged by the same rule and says by which version', () => {
    expect(contract).toMatchObject({ risk: 'medium', riskRules: RISK_RULES })
    expect(computeExpectation({ files: [{ filename: 'src/a.ts', patch: '+a' }], filesComplete: true, checks: [], outcome: 'ok' as never, about: ['tax and accounting'] })).toMatchObject({ risk: 'high', riskAreas: ['tax and accounting'], bucket: 'gt30' })
  })
  it('an older one only ever goes up', () => {
    const old = { ...contract, riskRules: undefined } as Expectation
    expect(raiseForReport(old, [])).toMatchObject({ risk: 'medium', riskRules: RISK_RULES })
    expect(raiseForReport(old, ['payments'])).toMatchObject({ risk: 'high', riskAreas: ['payments'], bucket: 'gt30' })
    expect(raiseForReport({ ...old, risk: 'high', riskAreas: ['the database'] }, [])).toMatchObject({ risk: 'high', riskAreas: ['the database'] })
  })
  it("ci-sync judges an open fix's older contract again, once, and leaves a merged one", async () => {
    const { riskRules: _, ...old } = contract
    const db = makeFakeDb({
      fix_attempts: [
        { id: 'a1', report_id: 'r1', pr_state: 'open', merged_at: null, expectation: old },
        { id: 'a2', report_id: 'r1', pr_state: 'merged', merged_at: '2026-12-01T00:00:00Z', expectation: old },
      ],
      reports: [{ id: 'r1', title: 'The payroll total is wrong' }],
    })
    await fillMissingExpectations(db as never, { now: new Date('2026-12-17T00:00:00Z') })
    expect(db.table('fix_attempts')[0]!.expectation).toMatchObject({ risk: 'high', riskRules: RISK_RULES })
    expect(db.table('fix_attempts')[1]!.expectation).toEqual(old)
  })
})
