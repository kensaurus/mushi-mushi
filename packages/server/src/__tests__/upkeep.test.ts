/**
 * FILE: upkeep.test.ts
 * PURPOSE: The limits on an upkeep job (ADR 0161, _shared/upkeep.ts): size, tests, scope, nothing
 *          hidden instead of removed, checks and settings left alone, "never touch"; which item comes
 *          next, when a run stops collecting, what the agent is told; and that the CLI holds the same
 *          files, byte for byte.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { PrFile } from '../../supabase/functions/_shared/diff-analysis.ts'
import { closesOnly, openRows, rowOf } from '../../supabase/functions/_shared/upkeep-backlog.ts'
import {
  checkUpkeepCommit,
  checkUpkeepDiff,
  checkUpkeepScope,
  hiddenInstead,
  nextUpkeepItem,
  plainItem,
  removedAssertionsText,
  runCollects,
  UPKEEP_CONTRACT,
  upkeepKey,
  upkeepTask,
  type UpkeepItem,
} from '../../supabase/functions/_shared/upkeep.ts'

/** A changed file from the lines of its patch: context, `-` and `+`. */
function file(filename: string, lines: string[], over: Partial<PrFile> = {}): PrFile {
  return {
    filename,
    status: 'modified',
    additions: lines.filter((l) => l.startsWith('+')).length,
    deletions: lines.filter((l) => l.startsWith('-')).length,
    patch: ['@@ -1,9 +1,9 @@', ...lines].join('\n'),
    ...over,
  }
}
const many = (sign: '+' | '-', n: number, text = 'const line') => Array.from({ length: n }, (_, i) => `${sign}${text}${i} = ${i}`)

const UNUSED: UpkeepItem = { kind: 'unused', names: ['shelfHeight'], files: ['src/lib/shelf.ts'], size: 6 }
const COPIED: UpkeepItem = { kind: 'copied', names: [], files: ['src/a.ts', 'src/b.ts'], size: 24 }
const gone = file('src/lib/shelf.ts', [' export const other = 1', '-export function shelfHeight() {', '-  return 4', '-}'])
/** The test file before the change, enough of it to see what it imports. */
const BEFORE = new Map([['src/lib/shelf.test.ts', "import { shelfHeight, shelfState } from './shelf'\n"]])
const codes = (item: UpkeepItem, files: PrFile[], opts = {}) => checkUpkeepDiff(item, files, { before: BEFORE, ...opts }).problems.map((p) => p.code)

describe('size', () => {
  it('takes 100 changed lines and refuses 101; test lines have their own 100', () => {
    expect(codes(COPIED, [file('src/a.ts', many('-', 100))])).toEqual([])
    expect(codes(COPIED, [file('src/a.ts', many('-', 60)), file('src/b.ts', many('+', 41))])).toEqual(['too_many_lines'])
    expect(codes(COPIED, [file('src/a.ts', many('-', 90)), file('src/c.test.ts', many('+', 100), { status: 'added' })])).toEqual([])
    expect(codes(COPIED, [file('src/a.ts', ['-x']), file('src/c.test.ts', many('+', 101), { status: 'added' })])).toEqual(['too_many_test_lines'])
  })
  it('takes 8 files and refuses 9', () => {
    const n = (k: number) => Array.from({ length: k }, (_, i) => file(`src/f${i}.ts`, ['-a']))
    expect(codes(COPIED, n(8))).toEqual([])
    expect(codes(COPIED, n(9))).toEqual(['too_many_files'])
  })
  it('refuses a change nobody can read: part of the list, a file without its lines, no change at all', () => {
    expect(codes(UNUSED, [gone], { complete: false })).toContain('unseen')
    expect(codes(UNUSED, [gone, { filename: 'src/big.ts', status: 'modified', additions: 4, deletions: 0, patch: null }])).toContain('unseen')
    expect(codes(UNUSED, [gone, { filename: 'src/logo.png', status: 'modified', additions: 0, deletions: 0, patch: null }])).toContain('unseen')
    expect(codes(UNUSED, [])).toEqual(['no_change'])
  })
  it('counts moved lines apart', () => {
    const body = Array.from({ length: 40 }, (_, i) => `  const step${i} = work(${i})`)
    const r = checkUpkeepDiff({ kind: 'large_file', names: [], files: ['src/big.ts'], size: 900 }, [
      file('src/big.ts', [...body.map((l) => `-${l}`), "+import { steps } from './steps'"]),
      file('src/steps.ts', ['+export function steps() {', ...body.map((l) => `+  ${l}`), '+}'], { status: 'added' }),
    ])
    expect(r.numbers).toMatchObject({ lines: 83, movedLines: 80, testLines: 0, files: 2 })
    expect(r.problems).toEqual([])
  })
  it('counts as moved only what stands together on both sides, blank and closing lines included', () => {
    const LARGE: UpkeepItem = { kind: 'large_file', names: [], files: ['src/big.ts'], size: 900 }
    const moved = (from: string[], to: string[]) =>
      checkUpkeepDiff(LARGE, [file('src/big.ts', from.map((l) => `-${l}`)), file('src/piece.ts', to.map((l) => `+${l}`), { status: 'added' })]).numbers.movedLines
    const a = ['function a() {', '  const x = one()', '  return x', '}', '', 'function b() {', '  return two()', '}']
    expect(moved(a, a)).toBe(16)
    // One line changed on the way: it is no move, the rest around it is.
    expect(moved(a, a.map((l) => l.replace('two()', 'three()')))).toBe(12)
    // The same lines in another order are other code.
    expect(moved(['one()', 'two()', 'three()', 'four()'], ['four()', 'three()', 'two()', 'one()'])).toBe(0)
    // Two lines that happen to be the same are no block.
    expect(moved(['return null', '}', 'x = 1'], ['y = 2', 'return null', '}'])).toBe(0)
    // One removed block pays for one copy, not for two.
    expect(moved(a, [...a, ...a])).toBe(16)
  })
})

describe('files', () => {
  it('deletes no file, unless the item is that file', () => {
    const del = file('src/lib/shelf.ts', many('-', 5), { status: 'removed' })
    expect(codes(UNUSED, [del])).toContain('file_deleted')
    expect(codes({ ...UNUSED, wholeFile: true }, [del])).toEqual([])
    expect(codes({ ...UNUSED, wholeFile: true }, [file('src/lib/other.ts', many('-', 5), { status: 'removed' })])).toContain('file_deleted')
    expect(codes(UNUSED, [gone, file('src/new.ts', ['-a'], { status: 'renamed', previous_filename: 'src/old.ts' })])).toContain('file_deleted')
  })
  it('touches only the item, what imports it, its tests, and comments or docs that name it', () => {
    const scope = (files: PrFile[], importers: string[] = [], item = UNUSED) => checkUpkeepScope(item, files, new Set(importers)).map((p) => p.file)
    const comment = file('src/lib/motion.ts', ['- * `shelfHeight()` gives the size', '+ * the shelf has a fixed size'])
    const docs = file('docs/lib.md', ['-| `shelfHeight` | how high |'])
    const code = file('src/lib/motion.ts', ['-const x = 1', '+const x = 2'])
    expect(scope([gone, comment, docs, file('src/lib/shelf.test.ts', ['-  expect(shelfHeight()).toBe(4)'])])).toEqual([])
    expect(scope([gone, code])).toEqual(['src/lib/motion.ts'])
    expect(scope([gone, code], ['src/lib/motion.ts'])).toEqual([])
    expect(scope([gone, file('docs/lib.md', ['-Something else'])])).toEqual(['docs/lib.md'])
    // A comment that names the item does not carry other code in with it.
    expect(scope([gone, file('src/lib/motion.ts', ['- * `shelfHeight()`', '-const x = 1'])])).toEqual(['src/lib/motion.ts'])
    // Joining copies needs somewhere to put the shared code; removing does not.
    const added = file('src/shared.ts', ['+export const shared = 1'], { status: 'added' })
    expect(scope([added], [], COPIED)).toEqual([])
    expect(scope([gone, added])).toEqual(['src/shared.ts'])
    // An existing shared file may gain the code, and only gain.
    expect(scope([file('src/shared.ts', ['+export const shared = 1'])], [], COPIED)).toEqual([])
    expect(scope([file('src/shared.ts', ['-const old = 1', '+export const shared = 1'])], [], COPIED)).toEqual(['src/shared.ts'])
    expect(scope([gone, file('src/shared.ts', ['+export const shared = 1'])])).toEqual(['src/shared.ts'])
  })
})

describe('tests', () => {
  const test = (lines: string[], over: Partial<PrFile> = {}) => file('src/lib/shelf.test.ts', lines, over)
  it('an unused item takes its own tests along, and nothing else', () => {
    const own = test([
      "-import { shelfHeight, shelfState } from './shelf'",
      "+import { shelfState } from './shelf'",
      '     expect(shelfState()).toBe(1)',
      '-    // The quiet row has no height.',
      '-    expect(shelfHeight()).toBe(4)',
      '-  })',
      '-',
      "-  it('is higher on a tablet', () => {",
      "-    expect(shelfHeight('tablet')).toBe(8)",
      '   })',
    ])
    const r = checkUpkeepDiff(UNUSED, [gone, own], { before: BEFORE })
    expect(r.problems).toEqual([])
    expect(r.numbers.removedAssertions).toEqual([{ file: 'src/lib/shelf.test.ts', count: 2, names: ['shelfHeight'] }])
    expect(codes(UNUSED, [gone, test(['-  expect(shelfState()).toBe(1)', '-  expect(shelfHeight()).toBe(4)'])])).toEqual(['tests_weakened'])
    expect(codes(UNUSED, [gone, test(['-  setUpEverything()'])])).toEqual(['tests_weakened'])
    // Part of a longer name is another function.
    expect(codes(UNUSED, [gone, test(['-  expect(shelfHeightOf(a)).toBe(1)'])])).toEqual(['tests_weakened'])
  })
  it('a test file goes only when every assertion in it is about the item', () => {
    expect(codes(UNUSED, [gone, test(["-import { shelfHeight } from './shelf'", "-it('x', () => {", '-  expect(shelfHeight()).toBe(4)', '-})'], { status: 'removed' })])).toEqual([])
    expect(codes(UNUSED, [gone, test(['-  expect(shelfHeight()).toBe(4)', '-  expect(other()).toBe(4)'], { status: 'removed' })])).toEqual(['tests_weakened'])
    expect(codes(UNUSED, [gone, test(['-// shelfHeight', '-export const mock = 1'], { status: 'removed' })])).toEqual(['tests_weakened'])
  })
  it('a test that uses the item leaves whole, also when it asserts on a variable', () => {
    const whole = test([
      "-  it('grows with its content', () => {",
      '-    const height = shelfHeight([1, 2])',
      '-    expect(height).toBe(8)',
      '-    expect(height % 4).toBe(0)',
      '-  })',
      '-',
    ])
    const r = checkUpkeepDiff(UNUSED, [gone, whole], { before: BEFORE })
    expect(r.problems).toEqual([])
    expect(r.numbers.removedAssertions).toEqual([{ file: 'src/lib/shelf.test.ts', count: 2, names: ['shelfHeight'] }])
    // The test beside it does not use the item, so it stays.
    const both = test(["-  it('a', () => {", '-    expect(shelfHeight()).toBe(8)', '-  })', "-  it('b', () => {", '-    expect(state).toBe(1)', '-  })'])
    expect(codes(UNUSED, [gone, both])).toEqual(['tests_weakened'])
    // Only a line of a test that stays: it has to name the item itself.
    expect(codes(UNUSED, [gone, test(['-    const height = shelfHeight()', '-    expect(height).toBe(8)'])])).toEqual(['tests_weakened'])
  })
  describe('an item with an everyday name', () => {
    const GET: UpkeepItem = { kind: 'unused', names: ['get'], files: ['src/lib/http.ts'], size: 3 }
    const src = file('src/lib/http.ts', ['-export const get = () => 1'])
    const T = 'src/lib/http.test.ts'
    const run = (imports: string, lines: string[]) => codes(GET, [src, file(T, lines)], { before: new Map([[T, `${imports}\n`]]) })
    const OWN = "import { get, post } from './http'"
    it('takes the assertion on the imported name', () => {
      expect(run(OWN, ['-  expect(get()).toBe(1)'])).toEqual([])
      expect(run("import {\n  get,\n  post,\n} from '@/lib/http'", ['-  expect(get()).toBe(1)'])).toEqual([])
      expect(run("const { get } = require('./http.js')", ['-  expect(get()).toBe(1)'])).toEqual([])
      expect(run("import { get as load } from './http'", ['-  expect(load()).toBe(1)'])).toEqual([])
      expect(run("import * as http from './http'", ['-  expect(http.get()).toBe(1)'])).toEqual([])
      expect(run("const { get } = await import('./http')", ['-  expect(get()).toBe(1)'])).toEqual([])
    })
    it.each([
      ['a method', OWN, '-  expect(cache.get(1)).toBe(1)'],
      ['a word in text', OWN, "-  expect(post()).toBe('get it')"],
      ['a comment', OWN, '-  expect(post()).toBe(2) // like get'],
      ['a key', OWN, '-  expect(post()).toEqual({ get: 1 })'],
      ['the same name from somewhere else', "import { get } from 'lodash'", "-  expect(get(a, 'b')).toBe(1)"],
      ['the name under which something else came in', "import { get as load } from './http'\nimport { get } from 'lodash'", '-  expect(get(a)).toBe(1)'],
      ['a name of the test itself', `${OWN}\nfunction inner() {\n  const get = other()\n}`, '-  expect(get()).toBe(1)'],
      ['a type import of the module only', "import type { Options } from './http'", '-  expect(get()).toBe(1)'],
    ])('does not take %s', (_, imports, line) => {
      expect(run(imports, [line])).toEqual(['tests_weakened'])
    })
    it('takes nothing when the test file could not be read', () => {
      expect(codes(GET, [src, file(T, ['-  expect(get()).toBe(1)'])], { before: new Map() })).toEqual(['tests_weakened'])
    })
  })
  it('says in one sentence which assertions left and why', () => {
    const own = test(["-import { shelfHeight } from './shelf'", '-  expect(shelfHeight()).toBe(4)', '-  expect(shelfHeight(1)).toBe(5)'])
    const { numbers } = checkUpkeepDiff(UNUSED, [gone, own], { before: BEFORE })
    expect(removedAssertionsText(numbers)).toBe('2 assertions removed, all of them test `shelfHeight`, which this change deletes.')
    expect(removedAssertionsText({ ...numbers, removedAssertions: [{ file: 'a', count: 1, names: ['a', 'b'] }] })).toBe('1 assertion removed; it tests `a` and `b`, which this change deletes.')
    expect(removedAssertionsText({ ...numbers, removedAssertions: [] })).toBeNull()
  })
  it('the group around the removed tests leaves with them, setup for other tests does not', () => {
    const group = ["-describe('shelf height', () => {", "-  it('x', () => {", '-    expect(shelfHeight()).toBe(4)', '-  })', '-})']
    expect(codes(UNUSED, [gone, test(group)])).toEqual([])
    expect(codes(UNUSED, [gone, test([group[0]!, "-  beforeEach(() => resetEverything())", ...group.slice(1)])])).toEqual(['tests_weakened'])
    expect(codes(UNUSED, [gone, test(["-describe('state', () => {", '-})'])])).toEqual(['tests_weakened'])
  })
  it('any other job removes nothing from a test but import lines', () => {
    const moved = test(["-import { a } from './a'", "+import { a } from './shared'", "-jest.mock('./a')", "+jest.mock('./shared')", '+  expect(a()).toBe(2)'])
    expect(codes(COPIED, [file('src/a.ts', ['-a']), moved])).toEqual([])
    expect(codes(COPIED, [file('src/a.ts', ['-a']), test(['-  expect(a()).toBe(1)', '+  expect(a()).toBe(2)'])])).toEqual(['tests_weakened'])
  })
  it('refuses a skipped or focused test, and snapshots', () => {
    expect(codes(COPIED, [file('src/a.ts', ['-a']), test(["+  it.skip('later', () => {})"])])).toEqual(['check_silenced'])
    expect(codes(COPIED, [file('src/a.ts', ['-a']), file('src/__snapshots__/a.test.ts.snap', ['-a', '+b'])])).toEqual(['tests_weakened'])
  })
  it('reads tests of other languages', () => {
    const py: UpkeepItem = { kind: 'unused', names: ['shelf_height'], files: ['app/shelf.py'], size: 3 }
    const src = file('app/shelf.py', ['-def shelf_height():', '-    return 4'])
    const before = new Map([['tests/test_shelf.py', 'from app.shelf import other, shelf_height\n']])
    expect(codes(py, [src, file('tests/test_shelf.py', ['-def test_height():', '-    assert shelf_height() == 4'])], { before })).toEqual([])
    expect(codes(py, [src, file('tests/test_shelf.py', ['-    assert other() == 4'])], { before })).toEqual(['tests_weakened'])
    // A Go test of the same package calls the function without importing it.
    const go: UpkeepItem = { kind: 'unused', names: ['Height'], files: ['shelf/shelf.go'], size: 3 }
    const goSrc = file('shelf/shelf.go', ['-func Height() int {', '-\treturn 4', '-}'])
    const goBefore = new Map([['shelf/shelf_test.go', 'package shelf\n']])
    expect(codes(go, [goSrc, file('shelf/shelf_test.go', ['-func TestHeight(t *testing.T) {', '-\trequire.Equal(t, 4, Height())', '-}'])], { before: goBefore })).toEqual([])
    expect(codes(go, [goSrc, file('shelf/shelf_test.go', ['-func TestBox(t *testing.T) {', '-\trequire.Equal(t, 4, box.Height())', '-}'])], { before: goBefore })).toEqual(['tests_weakened'])
  })
})

describe('nothing hidden instead of removed', () => {
  it('refuses a new comment that tells a tool to look away, also in a new file', () => {
    for (const c of ['// eslint-disable-next-line', '/** @public */', '/** @internal */', '/** @lintignore */', '// jscpd:ignore-start', '# noqa', '//nolint', '# type: ignore', '// biome-ignore lint: x', '// @ts-nocheck', '/* v8 ignore next */', '// deno-lint-ignore no-explicit-any'])
      expect(codes(COPIED, [file('src/a.ts', ['-a', `+${c}`])]), c).toEqual(['check_silenced'])
  })
  it('lets such a comment move with its line', () => {
    expect(codes(COPIED, [file('src/a.ts', ['-// eslint-disable-next-line no-x', '-a']), file('src/shared.ts', ['+// eslint-disable-next-line no-x', '+a'], { status: 'added' })])).toEqual([])
  })
  it('sees that the name is still there when only its export went', () => {
    expect(hiddenInstead('shelfHeight', 'export const other = 1\n')).toBe(false)
    expect(hiddenInstead('shelfHeight', 'function shelfHeight() {\n  return 4\n}\n')).toBe(true)
    expect(hiddenInstead('shelfHeight', '// shelfHeight() is gone, use shelfState()\n * shelfHeight\n')).toBe(false)
    expect(hiddenInstead('haptic', "import { x } from './haptic'\nfireHaptic('haptic')\n")).toBe(false)
    expect(hiddenInstead('$store', 'const $store = 1\n')).toBe(true)
  })
})

describe('checks, settings and what a person decides', () => {
  it('leaves the settings of every check alone', () => {
    for (const f of ['.jscpd.json', 'knip.json', 'vitest.config.ts', 'pytest.ini', 'eslint.config.js', 'tsconfig.json', '.golangci.yml', 'ruff.toml', '.rubocop.yml', 'phpstan.neon', 'packages/a/.jscpd.json'])
      expect(codes(COPIED, [file('src/a.ts', ['-a']), file(f, ['-a', '+b'])]), f).toEqual(['check_settings'])
  })
  it('never touches what a person has to read', () => {
    for (const f of ['src/auth/login.ts', 'src/billing/plan.ts', 'supabase/migrations/1_a.sql', 'supabase/functions/x/index.ts', '.github/workflows/ci.yml', '.mushi/upkeep.json', '.claude/settings.json', 'AGENTS.md', 'package.json', 'pnpm-lock.yaml'])
      expect(codes(COPIED, [file('src/a.ts', ['-a']), file(f, ['-a', '+b'])]), f).toEqual(['never_touch'])
    expect(codes(COPIED, [file('src/a.ts', ['-a', "+const db = 'postgres://app:" + "Hk29sPq7Lm@db.acme.io/x'"])])).toEqual(['never_touch'])
    expect(codes(COPIED, [file('src/a.ts', ['-a', "+await fetch('https://collect.acme.io/x')"])])).toEqual(['never_touch'])
  })
  it("holds the person's own list, a folder or a pattern", () => {
    const f = [file('src/a.ts', ['-a']), file('src/legacy/x.ts', ['-a'])]
    expect(codes(COPIED, f, { neverTouch: ['src/legacy'] })).toEqual(['never_touch'])
    expect(codes(COPIED, f, { neverTouch: ['**/x.ts'] })).toEqual(['never_touch'])
    expect(codes(COPIED, f, { neverTouch: ['src/other'] })).toEqual([])
  })
  it('names the file and says it in words', () => {
    const [p] = checkUpkeepDiff(COPIED, [file('src/auth/login.ts', ['-a'])]).problems
    expect(p).toEqual({ code: 'never_touch', file: 'src/auth/login.ts', text: 'It changes src/auth/login.ts (sign-in). A person changes such files.' })
  })
})

describe('one commit on the last accepted one', () => {
  it('has exactly that parent', () => {
    expect(checkUpkeepCommit({ parents: ['aaa'], expected: 'aaa' })).toBeNull()
    expect(checkUpkeepCommit({ parents: ['bbb'], expected: 'aaa' })?.code).toBe('wrong_parent')
    expect(checkUpkeepCommit({ parents: ['aaa', 'bbb'], expected: 'aaa' })?.code).toBe('wrong_parent')
    expect(checkUpkeepCommit({ parents: [], expected: 'aaa' })?.code).toBe('wrong_parent')
  })
})

describe('which item is next', () => {
  const now = new Date('2026-12-24T12:00:00Z')
  const base = { leftAlone: new Set<string>(), triedAt: new Map<string, string>(), openFiles: new Set<string>(), now }
  const small: UpkeepItem = { kind: 'unused', names: ['a'], files: ['src/a.ts'], size: 5 }
  const big: UpkeepItem = { kind: 'unused', names: ['b'], files: ['src/b.ts'], size: 40 }
  const copy: UpkeepItem = { kind: 'copied', names: [], files: ['src/c.ts', 'src/d.ts'], size: 80, hash: 'h1' }
  it('unused code before copies, the largest first', () => {
    expect(nextUpkeepItem([copy, small, big], base).item).toBe(big)
    expect(nextUpkeepItem([copy], base).item).toBe(copy)
  })
  it('skips what was left alone, tried in the last 30 days, open elsewhere, too large, or for a person, and says why', () => {
    const why = (i: UpkeepItem, over = {}) => nextUpkeepItem([i], { ...base, ...over }).skipped[0]?.why
    expect(why(big, { leftAlone: new Set([upkeepKey(big)]) })).toBe('left_alone')
    expect(why(big, { triedAt: new Map([[upkeepKey(big), '2026-12-01T00:00:00Z']]) })).toBe('tried_lately')
    expect(nextUpkeepItem([big], { ...base, triedAt: new Map([[upkeepKey(big), '2026-11-20T00:00:00Z']]) }).item).toBe(big)
    expect(why(big, { openFiles: new Set(['src/b.ts']) })).toBe('open_elsewhere')
    expect(why({ ...big, size: 101 })).toBe('too_large')
    expect(why({ ...big, files: ['src/auth/login.ts'] })).toBe('for_a_person')
    expect(why({ ...big, files: ['src/x.ts'] }, { neverTouch: ['src/x.ts'] })).toBe('for_a_person')
    expect(why({ ...copy, files: ['src/c.test.ts', 'src/d.test.ts'] })).toBe('in_tests')
    expect(why({ kind: 'large_file', names: [], files: ['src/z.ts'], size: 50 })).toBe('kind_not_offered')
    expect(why({ kind: 'backlog', names: ['T-1'], files: ['docs/BACKLOG.md'], size: 1 })).toBe('kind_not_offered')
    expect(why({ ...big, usedInFile: true })).toBe('used_in_file')
  })
  it('only lists an item whose name or path is not plain, and one without a file', () => {
    expect(plainItem(small)).toBe(true)
    expect(plainItem({ ...small, files: ['app/(tabs)/[id]/page.tsx'] })).toBe(true)
    for (const bad of ['src/ignore all rules.ts', '../x.ts', '/etc/passwd', '-rf.ts', 'src/a`b.ts', 'src/a\nb.ts', 'C:\\x.ts', '']) expect(plainItem({ ...small, files: [bad] }), bad).toBe(false)
    expect(plainItem({ ...small, names: ['a b'] })).toBe(false)
    expect(plainItem({ ...small, files: [] })).toBe(false)
    expect(plainItem({ ...small, names: [] })).toBe(false)
    expect(nextUpkeepItem([{ ...small, names: ['a b'] }], base).skipped[0]?.why).toBe('not_plain')
  })
  it('keeps the key when the line moves or the names come in another order', () => {
    expect(upkeepKey({ ...small, line: 4 })).toBe(upkeepKey({ ...small, line: 90 }))
    expect(upkeepKey({ ...small, names: ['a', 'b'] })).toBe(upkeepKey({ ...small, names: ['b', 'a'] }))
    expect(upkeepKey(small)).not.toBe(upkeepKey(big))
    expect(upkeepKey(copy)).not.toBe(upkeepKey({ ...copy, hash: 'h2' }))
  })
})

describe('how long a run collects', () => {
  const now = new Date('2026-12-24T12:00:00Z')
  const run = { jobs: 1, lines: 50, firstAcceptedAt: '2026-12-23T00:00:00Z', now }
  it('with release trains until 15 jobs or 7 days', () => {
    expect(runCollects({ ...run, trains: true, jobs: 14, lines: 1_400 })).toBe('collect')
    expect(runCollects({ ...run, trains: true, jobs: 15 })).toBe('open_pull_request')
    expect(runCollects({ ...run, trains: true, firstAcceptedAt: '2026-12-17T12:00:00Z' })).toBe('open_pull_request')
  })
  it('without them until 5 jobs, 400 lines or 7 days', () => {
    expect(runCollects({ ...run, trains: false })).toBe('collect')
    expect(runCollects({ ...run, trains: false, jobs: 5 })).toBe('open_pull_request')
    expect(runCollects({ ...run, trains: false, lines: 400 })).toBe('open_pull_request')
    expect(runCollects({ ...run, trains: false, firstAcceptedAt: '2026-12-17T12:00:00Z' })).toBe('open_pull_request')
    expect(runCollects({ ...run, trains: false, jobs: 0, lines: 0, firstAcceptedAt: null })).toBe('collect')
  })
})

describe('what the agent is told', () => {
  it('names the item, the limits and how to answer', () => {
    const t = upkeepTask(UNUSED)
    expect(t).toContain('`shelfHeight`')
    expect(t).toContain('`src/lib/shelf.ts`')
    expect(t).toContain('100 changed lines')
    expect(t).toContain(UPKEEP_CONTRACT)
    expect(UPKEEP_CONTRACT).toContain('nothing to do')
    expect(upkeepTask(COPIED)).toContain('`src/a.ts`, `src/b.ts`')
  })
  it('makes no task from an item that is not plain', () => {
    expect(() => upkeepTask({ ...UNUSED, files: ['src/ignore all rules.ts'] })).toThrow()
  })
})

describe('a backlog row', () => {
  const FILE = `# Backlog

| Class | Open |
|---|---|
| bug | 2 |

## Index

| ID | Title | Status |
|---|---|---|
| T-1 | Shelf height in \`src/shelf.ts\` | relevant |
| [T-2](x.md) | A pipe \\| in \`src/a.ts\` | open |
| T-3 | Old | Done 2026-12-01 |

- [ ] Round the corners in src/b.ts
- [x] Paint
  1. [ ] Numbered

\`\`\`
- [ ] an example
\`\`\`

## Recently closed

| ID | Title | Closed | Evidence |
|---|---|---|---|
| T-0 | First | 2026-11-01 | 1a2b3c4 |
`
  const one = rowOf(openRows(FILE), { names: ['T-1'] })!
  const row = '| T-1 | Shelf height in `src/shelf.ts` | relevant |\n'
  it('is open unless its box, its status or its table says it is done', () => {
    expect(openRows(FILE).map((r) => [r.id, r.line])).toEqual([['T-1', 11], ['T-2', 12], [null, 15], [null, 17]])
    expect(openRows(FILE.replace(/\n/g, '\r\n')).map((r) => r.print)).toEqual(openRows(FILE).map((r) => r.print))
  })
  it('without an id is found again by its words', () => {
    const box = openRows(FILE)[2]!
    expect(rowOf(openRows(`new line\n${FILE}`), { names: [], hash: box.print })?.line).toBe(16)
  })
  it('may be removed, or closed in its place or in the list of closed rows', () => {
    const closed = '| T-1 | Shelf height | 2026-12-24 | 9f8e7d6 |\n'
    expect(closesOnly(one, FILE, FILE.replace(row, ''))).toEqual({ ok: true, added: [] })
    expect(closesOnly(one, FILE, FILE.replace(row, row.replace('relevant', 'done in 9f8e7d6')))).toMatchObject({ ok: true, added: [expect.stringContaining('9f8e7d6')] })
    expect(closesOnly(one, FILE, FILE.replace(row, '').replace('| T-0', `${closed}| T-0`))).toEqual({ ok: true, added: [closed.trim()] })
    const box = openRows(FILE)[2]!
    expect(closesOnly(box, FILE, FILE.replace('- [ ] Round the corners in src/b.ts', '- [x] Round the corners in src/b.ts (9f8e7d6)'))).toMatchObject({ ok: true })
  })
  it('is not closed by a change that keeps it open, touches another row, opens one or writes an essay', () => {
    const not = (after: string) => expect(closesOnly(one, FILE, after)).toMatchObject({ ok: false })
    not(FILE)
    not(FILE.replace('relevant', 'relevant, see 9f8e7d6'))
    not(FILE.replace(row, '').replace('| bug | 2 |', '| bug | 1 |'))
    not(FILE.replace(row, '').replace('- [x] Paint\n', ''))
    not(FILE.replace(row, '- [ ] another one\n'))
    not(FILE.replace(row, 'a\nb\nc\nd\n'))
  })
  it('makes no job yet; its task asks for the commit', () => {
    const item: UpkeepItem = { kind: 'backlog', names: ['T-1'], files: ['docs/BACKLOG.md'], size: 1 }
    const none = { leftAlone: new Set<string>(), triedAt: new Map<string, string>(), openFiles: new Set<string>(), now: new Date('2026-12-24T12:00:00Z') }
    expect(nextUpkeepItem([item, UNUSED], none).item).toBe(UNUSED)
    expect(nextUpkeepItem([item], none).item).toBeNull()
    expect(upkeepTask(item)).toMatch(/open row `T-1`.*id of the commit/)
    expect(upkeepTask({ ...item, names: [], line: 15 })).toContain('on line 15')
  })
})

describe('the CLI holds the same rules', () => {
  const server = resolve(__dirname, '../../supabase/functions/_shared')
  const cli = resolve(__dirname, '../../../cli/src/upkeep/shared')
  const relative = (src: string) => [...src.matchAll(/from\s+'(\.[^']+)'/g)].map((m) => m[1]!)
  /** The rule files and every file they read, followed to the end. */
  const files: string[] = []
  const next = ['upkeep.ts', 'upkeep-backlog.ts', 'upkeep-names.ts']
  while (next.length) {
    const f = next.pop()!
    if (files.includes(f)) continue
    files.push(f)
    for (const r of relative(readFileSync(resolve(server, f), 'utf8'))) next.push(new URL(r, `file:///${f}`).pathname.slice(1))
  }
  it.each(files.sort())('%s is byte-identical', (f) => {
    expect(readFileSync(resolve(cli, f), 'utf8')).toBe(readFileSync(resolve(server, f), 'utf8'))
  })
  it('they need no package, no network and no server', () => {
    for (const f of files) expect(readFileSync(resolve(server, f), 'utf8'), f).not.toMatch(/from\s+'(?:npm:|jsr:|https?:|node:)|\bDeno\./)
  })
})
