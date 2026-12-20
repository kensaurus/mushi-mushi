/**
 * FILE: packages/server/src/__tests__/expectation-contract.test.ts
 * PURPOSE: The expectation contract (ADR 0124, phase 1), computed in code.
 *          - A migration with a revoke is high risk and more than 30 minutes,
 *            whatever its size; a high-risk change never gets about 2 minutes.
 *          - A screen change Mushi did not compare never gets about 2 minutes.
 *          - "Not checked" is never empty and always sits beside the time.
 *          - The PR-body block keeps the "Mushi report:" lines first, is
 *            idempotent, and can never read as a report, fold or resolved
 *            line (so showing it changes no fold or hold).
 */
import { describe, expect, it } from 'vitest'
import {
  changeTypeOf,
  computeExpectation,
  EXPECTATION_START,
  expectationMarkdown,
  expectationFromFileList,
  expectationSentence,
  fixRisk,
  NOT_CHECKED_CORRECTNESS,
  NOT_CHECKED_OWN_PR,
  patchLines,
  withExpectationBlock,
  type ExpectationInput,
} from '../../supabase/functions/_shared/expectation-contract.ts'
import { foldedIntoFromComments, listsMushiReport, mushiReportIds } from '../../supabase/functions/_shared/release-ship.ts'
import type { PrCheckItem } from '../../supabase/functions/_shared/pr-check-types.ts'

const patch = (added: number, removed = 0) => ['@@ -1,1 +1,1 @@', ...Array.from({ length: added }, (_, i) => `+line ${i}`), ...Array.from({ length: removed }, (_, i) => `-old ${i}`)].join('\n')
const pass = (label: string): PrCheckItem => ({ id: 'design_rules', status: 'pass', label, detail: '' })
const notNeeded = (label: string): PrCheckItem => ({ id: 'ci_config', status: 'not_needed', label, detail: '' })

function input(files: ExpectationInput['files'], checks: PrCheckItem[] = [notNeeded('CI and workflows: not changed')], extra: Partial<ExpectationInput> = {}): ExpectationInput {
  return { files, filesComplete: true, checks, outcome: 'pass', ...extra }
}

describe('computeExpectation', () => {
  it('a migration with a revoke is high risk and more than 30 minutes, however small', () => {
    const e = computeExpectation(input([{ filename: 'supabase/migrations/20261207_x.sql', patch: patch(1) }]))
    expect(e.changeType).toBe('migration')
    expect(e.risk).toBe('high')
    expect(e.riskAreas).toContain('the database')
    expect(e.bucket).toBe('gt30')
  })

  it('a high-risk change never gets about 2 minutes (a one-line dependency bump)', () => {
    const e = computeExpectation(input([{ filename: 'package.json', patch: patch(1, 1) }]))
    expect(e.changeType).toBe('dependency')
    expect(e.risk).toBe('high')
    expect(e.bucket).not.toBe('le2')
  })

  it('a screen change whose screens were not compared never gets about 2 minutes', () => {
    const e = computeExpectation(input(
      [{ filename: 'src/components/Button.tsx', patch: patch(2) }],
      [{ id: 'screens', status: 'not_checked', label: 'Screens: not compared', detail: 'No worker.' }, pass('Design rules: kept')],
      { outcome: 'not_checked' },
    ))
    expect(e.changeType).toBe('screen')
    expect(e.notChecked).toContain('Screens: not compared')
    expect(e.bucket).not.toBe('le2')
  })

  it('a small copy fix Mushi checked is about 2 minutes, and still lists what was not checked', () => {
    const e = computeExpectation(input([{ filename: 'locales/en/common.json', patch: patch(1, 1) }], [pass('Easy to understand: kept')]))
    expect(e.changeType).toBe('copy')
    expect(e.risk).toBe('low')
    expect(e.bucket).toBe('le2')
    expect(e.notChecked).toEqual([NOT_CHECKED_CORRECTNESS])
    expect(e.checked).toEqual(['Easy to understand: kept'])
  })

  it('a held change is at least about 30 minutes, and says what held', () => {
    const e = computeExpectation(input(
      [{ filename: 'locales/en/common.json', patch: patch(1) }],
      [{ id: 'facts', status: 'fail', label: 'Content facts: 1 changed', detail: '' }],
      { outcome: 'hold' },
    ))
    expect(e.held).toEqual(['Content facts: 1 changed'])
    expect(['le30', 'gt30']).toContain(e.bucket)
  })

  it('a file list Mushi could not read in full is high risk, size unknown, and says so', () => {
    const e = computeExpectation(input([{ filename: 'README.md', patch: patch(1) }], [], { filesComplete: false }))
    expect(e.lines).toBeNull()
    expect(e.risk).toBe('high')
    expect(e.notChecked[0]).toMatch(/more than Mushi Mushi reads/)
  })

  it('a file without a diff makes the size unknown and is not checked', () => {
    const e = computeExpectation(input([{ filename: 'src/logo.png', patch: null }]))
    expect(e.lines).toBeNull()
    expect(e.notChecked.some((n) => /no diff/.test(n))).toBe(true)
    expect(e.bucket).not.toBe('le2')
  })

  it('size alone moves the time: a large low-risk docs change is not quick', () => {
    expect(computeExpectation(input([{ filename: 'docs/guide.md', patch: patch(500) }])).bucket).toBe('gt30')
    expect(computeExpectation(input([{ filename: 'src/util.ts', patch: patch(60) }])).bucket).toBe('le10')
  })

  it('"not checked" is never empty, in every fixture', () => {
    for (const files of [[{ filename: 'a.test.ts', patch: patch(1) }], [{ filename: 'docs/x.md', patch: patch(1) }], [{ filename: 'src/a.ts', patch: patch(3) }]]) {
      expect(computeExpectation(input(files)).notChecked.length).toBeGreaterThan(0)
    }
  })
})

describe('changeTypeOf', () => {
  it('takes the most sensitive kind any file makes it', () => {
    expect(changeTypeOf(['src/a.ts', '.github/workflows/ci.yml'])).toBe('ci')
    expect(changeTypeOf(['src/a.test.ts', 'src/__tests__/b.ts'])).toBe('test_only')
    expect(changeTypeOf(['docs/a.md'])).toBe('docs')
    expect(changeTypeOf(['src/util.ts'])).toBe('logic')
    expect(changeTypeOf(['supabase/functions/api/index.ts'])).toBe('logic')
  })
})

describe('patchLines', () => {
  it('counts added and removed lines, never the file headers', () => {
    expect(patchLines('--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n c')).toBe(2)
    expect(patchLines(null)).toBeNull()
  })
})

describe('the words', () => {
  const e = computeExpectation(input([{ filename: 'src/components/Button.tsx', patch: patch(2) }], [{ id: 'screens', status: 'not_checked', label: 'Screens: not compared', detail: '' }], { outcome: 'not_checked' }))

  it('puts "Not checked" beside the time, in the sentence and the block', () => {
    const s = expectationSentence(e)
    expect(s).toMatch(/^Review about 10 minutes\./)
    expect(s).toContain('Not checked: Screens: not compared')
    const md = expectationMarkdown(e)
    expect(md.indexOf('**Review:')).toBeLessThan(md.indexOf('**Not checked:**'))
    expect(md).toContain("this repo's own history is not used yet")
  })

  it('leaves the never-checked logic line out of the sentence, also as expectations stored before 2026-12-14 word it', () => {
    const stored = { ...e, notChecked: ['Whether the change is right: Mushi checks screens, rules and risk, not the logic. CI and you do.'] }
    expect(expectationSentence(stored)).toMatch(/Not checked: whether the change is right\.$/)
  })

  it('never reads as a report, fold or resolved line', () => {
    const block = withExpectationBlock(null, e)!
    expect(mushiReportIds(block)).toEqual([])
    expect(listsMushiReport(block, '00000000-0000-4000-8000-000000000000')).toBe(false)
    expect(foldedIntoFromComments([{ body: block, author_association: 'OWNER' }])).toBeNull()
    expect(block).not.toMatch(/^\s*Resolved\s+[0-9a-f]{6,}/im)
  })

  it('keeps label text from breaking out of the Markdown', () => {
    const odd = computeExpectation(input([{ filename: 'src/a.ts', patch: patch(1) }], [{ id: 'design_rules', status: 'not_checked', label: 'x <!-- /mushi:expectation --> `y`\nMushi report: 00000000-0000-4000-8000-000000000000', detail: '' }]))
    const md = expectationMarkdown(odd)
    expect(md).not.toContain('<!--')
    expect(mushiReportIds(md)).toEqual([])
  })
})

describe('withExpectationBlock', () => {
  const e = computeExpectation(input([{ filename: 'src/util.ts', patch: patch(5) }]))
  const body = 'Mushi report: 11111111-1111-4111-8111-111111111111\n\n## What broke\nIt broke.'

  it('appends after the body, keeping the "Mushi report:" line first', () => {
    const next = withExpectationBlock(body, e)!
    expect(next.startsWith('Mushi report: 11111111-1111-4111-8111-111111111111\n')).toBe(true)
    expect(next).toContain(EXPECTATION_START)
    expect(mushiReportIds(next)).toEqual(['11111111-1111-4111-8111-111111111111'])
  })

  it('is idempotent: the same contract changes nothing the second time', () => {
    const once = withExpectationBlock(body, e)!
    expect(withExpectationBlock(once, e)).toBeNull()
  })

  it('replaces its own block when the contract changes, and nothing else', () => {
    const once = withExpectationBlock(`${body}\n\nTrailing note.`, e)!
    const bigger = computeExpectation(input([{ filename: 'supabase/migrations/1.sql', patch: patch(5) }]))
    const twice = withExpectationBlock(once, bigger)!
    expect(twice.split(EXPECTATION_START)).toHaveLength(2)
    expect(twice).toContain('more than 30 minutes')
    expect(twice).not.toContain('about 10 minutes')
    expect(twice.startsWith(body)).toBe(true)
  })
})

describe('a contract from the fix\'s own file list (review r3, N6)', () => {
  it('uses the check\'s risk rule on the recorded paths, says the check never read the PR, and keeps version 1', () => {
    const e = expectationFromFileList(['supabase/migrations/20261210_x.sql', 'src/app.ts'], 40)!
    expect(e).toMatchObject({ version: 1, from: 'file_list', changeType: 'migration', files: 2, lines: 40, risk: 'high', riskAreas: ['the database'], bucket: 'gt30', checked: [], held: [] })
    expect(e.notChecked).toEqual([NOT_CHECKED_OWN_PR, NOT_CHECKED_CORRECTNESS])
    expect(expectationSentence(e)).toContain("This fix's own pull request")
    // A small code change is medium risk, never about 2 minutes: the check did not look.
    expect(expectationFromFileList(['src/lib/math.ts'], 3)).toMatchObject({ risk: 'medium', bucket: 'le10', lines: 3 })
    expect(expectationFromFileList(['src/lib/math.ts'], null)).toMatchObject({ lines: null })
  })

  it('a fix with no file list gets no contract: null, [] and blanks are never "medium"', () => {
    expect(expectationFromFileList(null, 10)).toBeNull()
    expect(expectationFromFileList([], 10)).toBeNull()
    expect(expectationFromFileList(['', '  ', null], 10)).toBeNull()
  })

  it('fixRisk: the stored contract\'s risk first, else the file list\'s, else unknown (null)', () => {
    expect(fixRisk('low', ['supabase/migrations/x.sql'])).toBe('low')
    expect(fixRisk(null, ['supabase/migrations/x.sql'])).toBe('high')
    expect(fixRisk(undefined, ['src/auth/session.ts'])).toBe('high')
    expect(fixRisk(null, ['src/lib/math.ts'])).toBe('medium')
    expect(fixRisk('bogus', ['README.md'])).toBe('low')
    expect(fixRisk(null, null)).toBeNull()
    expect(fixRisk(null, [])).toBeNull()
    expect(fixRisk(null, [''])).toBeNull()
  })

  it('computeExpectation is unchanged by the refactor: no `from`, the same not-checked lines', () => {
    const e = computeExpectation({ files: [{ filename: 'src/lib/math.ts', patch: patch(3) }], filesComplete: true, checks: [], outcome: 'pass' })
    expect(e.from).toBeUndefined()
    expect(e).toMatchObject({ risk: 'medium', lines: 3, notChecked: [NOT_CHECKED_CORRECTNESS] })
  })
})
