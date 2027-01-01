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
  expectationSummary,
  fixRisk,
  NOT_CHECKED_CORRECTNESS,
  NOT_CHECKED_OWN_PR,
  patchLines,
  raiseForReport,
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

  describe('a library update (2027-01-01: two version lines read "30 min read")', () => {
    const bump = '@@ -1,3 +1,3 @@\n   "dependencies": {\n-    "left-pad": "^1.2.0",\n+    "left-pad": "^1.3.0",'
    const lock = { filename: 'pnpm-lock.yaml', patch: patch(600, 200) }
    const held = [{ id: 'facts' as const, status: 'fail' as const, label: 'Folded fixes: 1 of 1 not read by a person', detail: '' }]

    it('asks for the version lines, not the lockfile, also when held; it stays high risk', () => {
      const e = computeExpectation(input([{ filename: 'package.json', patch: bump }, lock], held, { outcome: 'hold' }))
      expect(e).toMatchObject({ bucket: 'le10', risk: 'high', riskAreas: ['dependencies'], changeType: 'dependency', lines: 802 })
      // A lockfile too large for GitHub to send is still not something to read.
      expect(computeExpectation(input([{ filename: 'package.json', patch: bump }, { filename: 'pnpm-lock.yaml', patch: null }])).bucket).toBe('le10')
      expect(computeExpectation(input([lock])).bucket).toBe('le10')
      const workspace = '-  esbuild: 0.25.1\n+  esbuild: 0.25.2'
      expect(computeExpectation(input([{ filename: 'pnpm-workspace.yaml', patch: workspace }, lock])).bucket).toBe('le10')
    })

    it('a raised override with its test and changelog line, as security updates arrive', () => {
      const override = ['@@', '-    "left-pad@>=1.0.0 <1.3.0": "^1.3.0",', '+    "left-pad@>=1.0.0 <1.3.1": "^1.3.1",', '+    "right-pad@<2.1.0": ">=2.1.0 <3"'].join('\n')
      const beside = [{ filename: 'docs/CHANGELOG.md', patch: patch(2) }, { filename: 'scripts/left-pad.test.ts', patch: patch(60) }]
      expect(computeExpectation(input([{ filename: 'package.json', patch: override }, lock, ...beside], held, { outcome: 'hold' }))).toMatchObject({ bucket: 'le10', risk: 'high' })
      const yaml = "@@\n+  # Fixed only in 1.3.1.\n+  'left-pad@>=1.0.0 <1.3.1': '>=1.3.1 <2'"
      expect(computeExpectation(input([{ filename: 'pnpm-workspace.yaml', patch: yaml }, lock])).bucket).toBe('le10')
    })

    it.each([
      ['a script', '-    "build": "tsc"\n+    "build": "node x.js"'],
      ['a new package', '+    "new-thing": "1.0.0",'],
      ['a version from an address', '-    "a": "1.0.0"\n+    "a": "github:someone/a"'],
      ['an override that swaps the package', '+    "a@<2.0.0": "npm:b@2.0.0"'],
      ['a removed package', '-    "a": "1.0.0",\n-    "b": "1.0.0"\n+    "a": "1.0.1"'],
      ['no diff', null],
    ])('keeps about 30 minutes for %s', (_what, p) => {
      expect(computeExpectation(input([{ filename: 'package.json', patch: p }, lock])).bucket).toBe('le30')
    })

    it('reads a crafted version line at once (REGRESSION 2027-01-01, CodeQL js/redos)', () => {
      for (const line of [`+!:0.0${'\t\t0'.repeat(60)}!`, `+!:0.0${'\t\t0'.repeat(5000)}!`, `+a${' '.repeat(200_000)}!`]) {
        const start = performance.now()
        expect(computeExpectation(input([{ filename: 'package.json', patch: `@@ -1 +1 @@\n${line}` }])).bucket).not.toBe('le10')
        expect(performance.now() - start).toBeLessThan(500)
      }
    })

    it('a code change beside it is read as code, without the lockfile lines', () => {
      const e = computeExpectation(input([{ filename: 'package.json', patch: bump }, lock, { filename: 'src/a.ts', patch: patch(30) }]))
      expect(e.bucket).toBe('le30')
    })
  })

  it('"not checked" is never empty, in every fixture', () => {
    for (const files of [[{ filename: 'a.test.ts', patch: patch(1) }], [{ filename: 'docs/x.md', patch: patch(1) }], [{ filename: 'src/a.ts', patch: patch(3) }]]) {
      expect(computeExpectation(input(files)).notChecked.length).toBeGreaterThan(0)
    }
  })
})

describe('changeTypeOf', () => {
  const kind = (...files: Array<[string, number | null]>) => changeTypeOf(files.map(([filename, lines]) => ({ filename, lines })))

  it('is the kind of most changed lines, never of the most sensitive file', () => {
    expect(kind(['src/a.ts', 40], ['.github/workflows/ci.yml', 1])).toBe('logic')
    expect(kind(['src/a.ts', 1], ['.github/workflows/ci.yml', 40])).toBe('ci')
    expect(kind(['supabase/migrations/1.sql', 40], ['src/a.ts', 5])).toBe('migration')
    expect(kind(['docs/a.md', 3])).toBe('docs')
    expect(kind(['supabase/functions/api/index.ts', 3])).toBe('logic')
  })

  it('without a majority it is a mixed change', () => {
    expect(kind(['src/a.ts', 10], ['src/b.tsx', 10])).toBe('mixed')
    expect(kind(['src/a.ts', 10], ['src/b.tsx', 10], ['docs/a.md', 9])).toBe('mixed')
  })

  it('tests and generated files count as what they are, and name only a change of nothing else', () => {
    expect(kind(['src/a.test.ts', 9], ['src/__tests__/b.ts', 9])).toBe('test_only')
    expect(kind(['src/a.test.ts', 900], ['src/a.ts', 9])).toBe('logic')
    expect(kind(['pnpm-lock.yaml', 900], ['package.json', 2])).toBe('dependency')
    expect(kind(['pnpm-lock.yaml', 900])).toBe('dependency')
    expect(kind(['pnpm-lock.yaml', 900], ['src/a.ts', 9])).toBe('logic')
    expect(kind(['src/routes.generated.ts', 900])).toBe('generated')
    expect(kind(['src/routes.generated.ts', 900], ['src/a.test.ts', 9])).toBe('mixed')
  })

  it('counts files where a line count is missing', () => {
    expect(kind(['src/a.ts', null], ['src/b.ts', null], ['src/c.tsx', 500])).toBe('logic')
  })
})

/** Three real pull requests: file names and changed lines only. */
const CODE_WITH_ONE_CONFIG_LINE: Array<[string, number]> = [
  ['apps/mobile/app/(tabs)/settings.tsx', 60],
  ['apps/mobile/components/ui/CloudSyncCard.tsx', 3],
  ['apps/mobile/components/ui/ForeignQueueBanner.stories.tsx', 25],
  ['apps/mobile/components/ui/ForeignQueueBanner.tsx', 36],
  ['apps/mobile/components/ui/Screen.tsx', 5],
  ['apps/mobile/components/ui/index.ts', 1],
  ['apps/mobile/eslint.config.js', 1],
  ['apps/mobile/lib/new-tx/remember-update-stamps.test.ts', 47],
  ['apps/mobile/lib/new-tx/use-submit-new-transaction.ts', 9],
  ['apps/mobile/lib/powersync/insert-transaction.ts', 7],
  ['apps/mobile/lib/powersync/mutations.test.ts', 129],
  ['apps/mobile/lib/powersync/mutations.ts', 55],
  ['apps/mobile/lib/powersync/provider.ts', 175],
  ['apps/mobile/lib/powersync/upload-data.test.ts', 771],
  ['apps/mobile/lib/powersync/upload-ownership.test.ts', 387],
  ['apps/mobile/lib/powersync/upload-ownership.ts', 380],
  ['apps/mobile/lib/powersync/upload-scope-sql.test.ts', 172],
  ['apps/mobile/lib/powersync/use-foreign-queue-hold.ts', 12],
  ['apps/mobile/lib/sign-out-copy.test.ts', 87],
  ['apps/mobile/lib/sign-out-copy.ts', 37],
  ['packages/shared/src/i18n/en.ts', 7],
  ['packages/shared/src/i18n/ja.ts', 8],
  ['packages/shared/src/i18n/th.ts', 8],
  ['packages/shared/src/i18n/zh-Hant.ts', 7],
  ['packages/shared/src/i18n/zh.ts', 7],
]
const OFFLINE_CODE: Array<[string, number]> = [
  ['playwright.config.ts', 16],
  ['scripts/chapter-chunk-map.test.mjs', 112],
  ['scripts/chapter-chunk-map.ts', 172],
  ['scripts/resolve-ts-extensions.mjs', 21],
  ['src/chapter-chunk-map.d.ts', 3],
  ['src/components/OfflineSection.tsx', 187],
  ['src/components/ReloadPrompt.tsx', 6],
  ['src/components/TableOfContents.tsx', 20],
  ['src/components/offline-section.test.ts', 312],
  ['src/data/chapter-loaders.ts', 45],
  ['src/hooks/useChapterContent.ts', 47],
  ['src/lib/chapter-chunk-error.ts', 10],
  ['src/lib/chapter-chunk-source.ts', 27],
  ['src/lib/locale-chapter-runtime.ts', 5],
  ['src/lib/offline-download-session.ts', 95],
  ['src/lib/offline-download.test.ts', 629],
  ['src/lib/offline-download.ts', 647],
  ['src/lib/offline-fetch.test.ts', 556],
  ['src/lib/offline-fetch.ts', 451],
  ['src/lib/offline-sw.ts', 269],
  ['src/locales/en/common.json', 1],
  ['src/locales/en/settings.json', 6],
  ['src/locales/ja/common.json', 1],
  ['src/locales/ja/settings.json', 6],
  ['src/locales/th/common.json', 1],
  ['src/locales/th/settings.json', 6],
  ['src/locales/zh/common.json', 1],
  ['src/locales/zh/settings.json', 6],
  ['src/stores/auth-store.ts', 5],
  ['src/stores/sign-out-mushi.test.ts', 7],
  ['tests/legibility.spec.ts', 4],
  ['tests/offline-download.spec.ts', 470],
  ['tsconfig.test.json', 4],
  ['vite.config.ts', 3],
]
const SCREENS: Array<[string, number]> = [
  ['app/literacy/__tests__/page.test.tsx', 84],
  ['app/literacy/page.tsx', 17],
  ['components/@_components-README.md', 3],
  ['components/__tests__/locked-prerequisite-hint.test.tsx', 27],
  ['components/locked-prerequisite-hint.tsx', 41],
  ['features/literacy/@_literacy-README.md', 3],
  ['features/literacy/components/__tests__/unit-card.test.tsx', 37],
  ['features/literacy/components/unit-card.tsx', 64],
  ['features/word-bank/components/@_components-README.md', 2],
  ['features/word-bank/components/__tests__/grammar-inline-view.locked-reason.test.tsx', 66],
  ['features/word-bank/components/grammar-inline-view.tsx', 51],
  ['locales/ar/practice.json', 1],
  ['locales/de/practice.json', 1],
  ['locales/en/practice.json', 1],
  ['locales/es/practice.json', 1],
  ['locales/fr/practice.json', 1],
  ['locales/hi/practice.json', 1],
  ['locales/id/practice.json', 1],
  ['locales/it/practice.json', 1],
  ['locales/ja/practice.json', 1],
  ['locales/km/practice.json', 1],
  ['locales/ko/practice.json', 3],
  ['locales/lo/practice.json', 1],
  ['locales/ms/practice.json', 1],
  ['locales/my/practice.json', 1],
  ['locales/pt/practice.json', 1],
  ['locales/ru/practice.json', 1],
  ['locales/tl/practice.json', 1],
  ['locales/vi/practice.json', 1],
  ['locales/zh/practice.json', 1],
]

describe('three real pull requests', () => {
  const of = (files: Array<[string, number]>) => computeExpectation(input(files.map(([filename, n]) => ({ filename, patch: patch(n) }))))

  it('one line of configuration does not make it a configuration change, and a file name is only a hint', () => {
    const e = of(CODE_WITH_ONE_CONFIG_LINE)
    expect(expectationSummary(e)).toBe('A code change: 25 files, 2,436 changed lines (1,618 in tests). High risk: it also touches build settings, and a file name (upload-ownership.ts) suggests permissions.')
    expect(expectationMarkdown(e)).toContain('a file name (`upload-ownership.ts`) suggests permissions')
    // As strict as before the sentence changed.
    expect(e).toMatchObject({ risk: 'high', bucket: 'gt30' })
    expect([...e.riskAreas].sort()).toEqual(['checks and build config', 'permissions'])
  })

  it('a feature with three small config files is a code change', () => {
    const e = of(OFFLINE_CODE)
    expect(expectationSummary(e)).toBe('A code change: 34 files, 4,151 changed lines (2,090 in tests). High risk: it also touches build settings, and a file name (offline-download-session.ts) suggests sign-in.')
    expect(e).toMatchObject({ risk: 'high', bucket: 'gt30' })
  })

  it('a screen change stays one', () => {
    const e = of(SCREENS)
    expect(e).toMatchObject({ changeType: 'screen', risk: 'medium', riskAreas: [] })
    expect(expectationSummary(e)).toMatch(/^A screen change: 30 files, 416 changed lines \(214 in tests\)\. Medium risk\.$/)
  })
})

describe('where a risk comes from', () => {
  it('changed lines that say it: the change touches it, whatever the file is called', () => {
    const e = computeExpectation(input([{ filename: 'src/ownership.ts', patch: '@@ -1 +1 @@\n+const ok = row.owner_id === user.id' }]))
    expect(expectationSummary(e)).toContain('High risk: it also touches permissions.')
  })

  it('a folder that suggests it is a file path; only the report: said as that', () => {
    expect(expectationSummary(computeExpectation(input([{ filename: 'src/auth/index.ts', patch: patch(2) }])))).toContain('High risk: a file path (src/auth/index.ts) suggests sign-in.')
    const e = computeExpectation(input([{ filename: 'src/a.ts', patch: patch(2) }], [], { about: ['payments'] }))
    expect(expectationSummary(e)).toBe('A code change: 1 file, 2 changed lines. High risk: the report names payments.')
    expect(raiseForReport(computeExpectation(input([{ filename: 'src/a.ts', patch: patch(2) }])), ['payments']).areaFrom).toEqual({ payments: { report: true } })
  })

  it('a migration touches the database, not "also"', () => {
    expect(expectationSummary(computeExpectation(input([{ filename: 'supabase/migrations/1.sql', patch: patch(4) }])))).toBe('A database migration: 1 file, 4 changed lines. High risk: it touches the database.')
  })

  it('a contract stored before 2026-12-24 names no kind and does not claim what a file name only suggested', () => {
    const { kindRules: _k, areaFrom: _a, ...old } = computeExpectation(input([{ filename: 'src/ownership.ts', patch: patch(2) }]))
    expect(expectationSummary({ ...old, changeType: 'config' })).toBe('A change: 1 file, 2 changed lines. High risk: permissions.')
  })

  it('a file name cannot break out of the Markdown', () => {
    const md = expectationMarkdown(computeExpectation(input([{ filename: 'src/auth `x` <!-- /mushi:expectation -->.ts', patch: patch(2) }])))
    expect(md).not.toContain('<!--')
    expect(md.split('\n')[2]!.match(/`/g)).toHaveLength(2)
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
    expect(e).toMatchObject({ version: 1, from: 'file_list', changeType: 'mixed', files: 2, lines: 40, risk: 'high', riskAreas: ['the database'], bucket: 'gt30', checked: [], held: [] })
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
