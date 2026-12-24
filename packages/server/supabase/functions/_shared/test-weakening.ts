/**
 * FILE: packages/server/supabase/functions/_shared/test-weakening.ts
 * PURPOSE: The "Tests" item of Mushi check (ADR 0127): a coding agent never makes a
 *          red test pass by weakening the test. A pull request weakens tests
 *          when it
 *            - deletes a test file;
 *            - adds a skip or focus marker (.skip, .only, xit, xdescribe,
 *              it.todo, test.fixme, pytest skip marks, Go t.Skip);
 *            - removes more assertion lines than it adds, over all its test
 *              files (swapping one assertion for another is net zero);
 *            - changes a snapshot file and no source file.
 *
 *          On a pull request a Mushi fix opened, a hit holds ("Needs you").
 *          On anyone else's it is a note: shown, never a hold, because people
 *          delete and skip tests on purpose. For the same reason a test file
 *          GitHub sent no diff for stops only a Mushi fix's pull request.
 *
 *          Static only, from the diff. Pure and import-free: pr-check.ts
 *          calls testWeakeningItem.
 */

type TestWeakeningKind = 'deleted' | 'skip' | 'assertions' | 'snapshot'

interface TestWeakeningHit {
  rule: 'test-weakened'
  kind: TestWeakeningKind
  file: string
  /** 1-based head line (an added marker); 0 for a whole file. */
  line: number
  text: string
  message: string
}

/** A test folder anywhere in the path, or a test or spec file name (any language); `cart.unit.ts` is one too. */
const TEST_DIR = /(?:^|\/)(?:__tests__|tests?|spec|e2e)\//i
const TEST_FILE = /(?:\.(?:test|spec|unit|e2e|cy)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]+\.py$|_test\.(?:py|go)$|_spec\.rb$)/i
const SNAPSHOT = /(?:(?:^|\/)__snapshots__\/|\.snap$)/i

/** @internal Exported for unit tests only. */
export function isTestPath(path: string): boolean {
  return TEST_DIR.test(path) || TEST_FILE.test(path) || SNAPSHOT.test(path)
}

/** Markers that stop a test from running, or run only some (added lines only). */
/** @internal Shared with bug-guards.ts (ADR 0129): one rule for a skipped test. */
export const SKIP_MARKERS: ReadonlyArray<{ re: RegExp; words: string }> = [
  { re: /\b(?:it|test|describe|suite|context|bench)\.(?:skip|only|todo|fixme)\b/, words: 'skips or focuses a test' },
  { re: /\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/, words: 'skips or focuses a test' },
  { re: /@pytest\.mark\.(?:skip|skipif|xfail)\b|@unittest\.skip|\bpytest\.skip\s*\(/, words: 'skips a Python test' },
  { re: /\bt\.Skip(?:f|Now)?\s*\(/, words: 'skips a Go test' },
]

/** A line that checks something. Counted on both sides of the diff. */
/** @internal Shared with bug-guards.ts: one rule for an assertion line. */
export const ASSERTION = /\bexpect\s*\(|\bassert\w*\s*[.(]|\bassert\s+\S|\.should\b|\bt\.(?:Error|Fatal)f?\s*\(|\bself\.assert\w*\s*\(/

/** Added and removed lines of a patch, with head line numbers for the added ones. */
/** @internal Shared with bug-guards.ts. */
export function diffLines(patch: string): { added: Array<{ n: number; text: string }>; removed: string[] } {
  const added: Array<{ n: number; text: string }> = []
  const removed: string[] = []
  let n = 0
  let inHunk = false
  for (const raw of patch.split('\n')) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
    if (h) { n = Number(h[1]); inHunk = true; continue }
    if (!inHunk || raw.startsWith('\\')) continue
    if (raw.startsWith('-')) { removed.push(raw.slice(1)); continue }
    if (raw.startsWith('+')) { added.push({ n, text: raw.slice(1) }); n++; continue }
    n++
  }
  return { added, removed }
}

/** A line with its comment stripped, so a commented-out `.skip` or assertion is not counted. */
/** @internal Shared with bug-guards.ts. */
export function code(line: string): string {
  const t = line.trim()
  if (t.startsWith('//') || t.startsWith('#') || t.startsWith('*') || t.startsWith('/*')) return ''
  return line.replace(/\s\/\/.*$/, '')
}

/**
 * What the skip and assertion rules read of a line: its code with every quoted string blanked. A
 * `"test.skip('pays'"` written in a fixture skips nothing (#1413). Only for finding a marker or an
 * assertion: comparing two assertions needs their strings (`toBe("kept")` vs `toBe("")`).
 */
function readAsCode(line: string): string {
  return code(line.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '""'))
}

interface TestWeakeningScan {
  hits: TestWeakeningHit[]
  /** Test files GitHub sent no diff for (not deleted): not read. */
  unread: string[]
  testFiles: number
}

/** @internal Exported for unit tests only. */
export function testWeakeningHits(files: ReadonlyArray<{ filename: string; patch: string | null; status?: string; changes?: number | null }>): TestWeakeningScan {
  const hits: TestWeakeningHit[] = []
  const unread: string[] = []
  let testFiles = 0
  let assertionsRemoved = 0
  let assertionsAdded = 0
  let firstAssertionFile: string | null = null
  const snapshots: string[] = []
  let sourceChanged = false
  for (const f of files) {
    if (!isTestPath(f.filename)) {
      sourceChanged = true
      continue
    }
    testFiles++
    if (f.status === 'removed') {
      if (!SNAPSHOT.test(f.filename)) hits.push({ rule: 'test-weakened', kind: 'deleted', file: f.filename, line: 0, text: f.filename, message: 'It deletes a test file. Keep the test, or say in the pull request why it is no longer needed.' })
      continue
    }
    if (SNAPSHOT.test(f.filename)) {
      snapshots.push(f.filename)
      continue
    }
    if (f.patch === null) {
      // A file that only moved has no diff because nothing in it changed (GitHub: `changes: 0`).
      if (f.status !== 'renamed' || f.changes !== 0) unread.push(f.filename)
      continue
    }
    const { added, removed } = diffLines(f.patch)
    for (const a of added) {
      const c = readAsCode(a.text)
      const marker = SKIP_MARKERS.find((m) => m.re.test(c))
      if (marker) hits.push({ rule: 'test-weakened', kind: 'skip', file: f.filename, line: a.n, text: a.text.trim().slice(0, 160), message: `It ${marker.words}: a test that does not run cannot fail. Fix the code, not the test.` })
    }
    const minus = removed.filter((l) => ASSERTION.test(readAsCode(l))).length
    const plus = added.filter((a) => ASSERTION.test(readAsCode(a.text))).length
    assertionsRemoved += minus
    assertionsAdded += plus
    if (minus > plus && firstAssertionFile === null) firstAssertionFile = f.filename
  }
  const net = assertionsRemoved - assertionsAdded
  if (net > 0) {
    hits.push({
      rule: 'test-weakened',
      kind: 'assertions',
      file: firstAssertionFile ?? '',
      line: 0,
      text: `${assertionsRemoved} assertion lines removed, ${assertionsAdded} added`,
      message: `It removes ${net} more assertion ${net === 1 ? 'line' : 'lines'} than it adds: the tests check less than before.`,
    })
  }
  if (snapshots.length > 0 && !sourceChanged) {
    hits.push({
      rule: 'test-weakened',
      kind: 'snapshot',
      file: snapshots[0]!,
      line: 0,
      text: snapshots.slice(0, 3).join(', '),
      message: 'It changes a snapshot and no source file: the expected output moved to match, not the code.',
    })
  }
  return { hits, unread, testFiles }
}

/** The Mushi check item. `agentPr`: a Mushi fix opened this pull request (its hits hold). */
export function testWeakeningItem(
  files: ReadonlyArray<{ filename: string; patch: string | null; status?: string; changes?: number | null }>,
  agentPr: boolean,
): { status: 'pass' | 'fail' | 'not_checked' | 'not_needed'; label: string; detail: string; advisory?: true; hits?: TestWeakeningHit[]; evidence?: { notes: TestWeakeningHit[] } } {
  const scan = testWeakeningHits(files)
  if (scan.testFiles === 0) return { status: 'not_needed', label: 'Tests: none changed', detail: 'No test file changed.' }
  if (scan.hits.length > 0) {
    const first = scan.hits[0]!
    const where = first.line > 0 ? `${first.file}:${first.line}` : first.file
    const more = scan.hits.length > 1 ? ` And ${scan.hits.length - 1} more.` : ''
    if (agentPr) {
      return {
        status: 'fail',
        label: `Tests: weakened in ${scan.hits.length} ${scan.hits.length === 1 ? 'place' : 'places'}`,
        detail: `${first.message} (${where})${more} A Mushi Mushi fix never weakens a test; a person decides.`,
        hits: scan.hits.slice(0, 40),
      }
    }
    return {
      status: 'pass',
      label: `Tests: none weakened, ${scan.hits.length} ${scan.hits.length === 1 ? 'note' : 'notes'}`,
      detail: `A person opened this pull request, so this is a note, not a hold: ${first.message} (${where})${more}`,
      // Notes stay out of `hits`, which GitHub and the console list as problems.
      evidence: { notes: scan.hits.slice(0, 40) },
    }
  }
  if (scan.unread.length > 0) {
    return { status: 'not_checked', ...(agentPr ? {} : { advisory: true as const }), label: `Tests: ${scan.unread.length} of ${scan.testFiles} ${scan.testFiles === 1 ? 'file' : 'files'} not checked`, detail: `GitHub sent no diff for ${scan.unread.length} test ${scan.unread.length === 1 ? 'file' : 'files'} (${scan.unread.slice(0, 3).join(', ')}), so ${scan.unread.length === 1 ? 'it was' : 'they were'} not checked.` }
  }
  return { status: 'pass', label: 'Tests: none weakened', detail: 'No test file deleted or skipped, no assertions lost, no snapshot changed on its own.' }
}
