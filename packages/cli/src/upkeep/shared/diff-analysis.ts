/**
 * FILE: packages/server/supabase/functions/_shared/diff-analysis.ts
 * PURPOSE: What a diff does to tests, checks and settings: which changed files are tests, snapshots,
 *          CI, test-runner setup, git hooks or lock files, which assertions left, and which markers
 *          that silence a check came in. Read by the merge gates (fix-verify.ts, ADR 0035, ADR 0083)
 *          and by the limits on an upkeep job (upkeep.ts, ADR 0161), whose copy in the CLI uses a
 *          copy of this file. Pure: imports only the two path lists.
 */

import { isCheckConfigPath } from './check-config-paths.ts'
import { isLockFile } from './lock-files.ts'

// ─────────────────────────────────────────────────────────────────────────────
// Paths
// ─────────────────────────────────────────────────────────────────────────────

export function norm(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.?\/+/, '')
}

function baseName(path: string): string {
  return norm(path).split('/').pop() ?? path
}

/**
 * A test file: `__tests__/`, `test/`, `tests/`, `e2e/` anywhere in the path,
 * `*.test.*`, `*.spec.*`, `*_test.go`, `test_*.py`, `*_test.py`,
 * `*Test.java`, `*Tests.swift`.
 */
export function isTestPath(path: string): boolean {
  const p = norm(path)
  const base = baseName(p)
  return (
    /(^|\/)(__tests__|test|tests|e2e)\//.test(p) ||
    /\.(test|spec)\.[^/]+$/.test(base) ||
    /_test\.go$/.test(base) ||
    /^test_[^/]+\.py$/.test(base) ||
    /_test\.py$/.test(base) ||
    /Test\.java$/.test(base) ||
    /Tests\.swift$/.test(base)
  )
}

/** Jest/Vitest/pytest snapshot output. Counted by lines, never as a test file or source. */
export function isSnapshotPath(path: string): boolean {
  const p = norm(path)
  return /(^|\/)__snapshots__\//.test(p) || /\.snap$/.test(p)
}

/**
 * CI configuration. ADR 0035 names `.github/**`; the other common CI files
 * are held to the same rule, since a PR that edits CI can make it green.
 */
export function isCiConfigPath(path: string): boolean {
  const p = norm(path)
  return (
    /^\.github\//.test(p) ||
    /^\.circleci\//.test(p) ||
    /^\.buildkite\//.test(p) ||
    /^(\.gitlab-ci\.ya?ml|azure-pipelines\.ya?ml|bitbucket-pipelines\.ya?ml|Jenkinsfile|\.travis\.ya?ml)$/.test(p)
  )
}

/**
 * Test-runner config and setup files, by name, at any depth. A PR that edits
 * one can make every test pass: a root `conftest.py` with a pytest hook that
 * reports each test as passed is how Berkeley RDI broke the top agent
 * benchmarks (April 2026). The fail-to-pass action puts non-test files back
 * to base for its "without the fix" run, so such a file was gone there and
 * present on the head: a forced pass read as `fail_to_pass`.
 */
const HARNESS_NAME_RE =
  /^(?:conftest\.py|pytest\.ini|tox\.ini|\.mocharc(?:\.[a-z]+)?|(?:vitest|jest|playwright|karma|cypress)\.config\.[^/]+|(?:vitest|vite)\.workspace\.[^/]+|karma\.conf\.[^/]+|setupTests\.[^/]+|(?:jest|vitest)\.setup\.[^/]+)$/i

/** A test-runner config or setup file by its name alone (see HARNESS_NAME_RE). */
export function isTestHarnessPath(path: string): boolean {
  return HARNESS_NAME_RE.test(baseName(path))
}

/** `package.json` lines that change how tests run: a test script, or the jest / vitest / mocha block. */
const PACKAGE_JSON_HARNESS_RE = /^\s*"(?:(?:pre|post)?test(?::[^"]*)?|jest|vitest|mocha|ava|c8|nyc)"\s*:/
/** `vite.config.*` lines that configure vitest: its `test:` block and setup hooks. */
const VITE_CONFIG_HARNESS_RE = /^\s*(?:test|setupFiles|globalSetup)\s*:/
/** pytest's sections and the keys only pytest reads. */
const PYTEST_SECTION_RE = /\[tool[.:]pytest/
const PYTEST_KEY_RE = /^\s*(?:addopts|testpaths|python_files|python_classes|python_functions|norecursedirs)\s*=/

/**
 * Whether one changed file touches the test harness: a harness file by name
 * (isTestHarnessPath), or a test section of a general config file. An
 * ordinary `package.json` or `pyproject.toml` edit is not flagged: only a
 * changed test script or test-runner block, a pytest section or a
 * pytest-only key.
 *
 * GitHub's per-file patch shows only the changed lines and a few around
 * them, so a pytest section header can be out of sight: the hunk header
 * (`@@ … @@ [tool.pytest.ini_options]`, which git fills with the section
 * above the hunk) and the pytest-only keys cover most of that. An edit deep
 * inside such a section with neither in view is not seen.
 */
export function touchesTestHarness(file: Pick<PrFile, 'filename' | 'patch'>): boolean {
  if (isTestHarnessPath(file.filename)) return true
  const base = baseName(file.filename)
  const patch = file.patch ?? ''
  const { added, removed } = changedLines(patch)
  const changed = [...added, ...removed]
  if (base === 'package.json') return changed.some((l) => PACKAGE_JSON_HARNESS_RE.test(l))
  if (/^vite\.config\.[^/]+$/i.test(base)) return changed.some((l) => VITE_CONFIG_HARNESS_RE.test(l))
  if (base === 'pyproject.toml' || base === 'setup.cfg') {
    const hunkHeaders = patch.split('\n').filter((l) => l.startsWith('@@'))
    return changed.some((l) => PYTEST_SECTION_RE.test(l) || PYTEST_KEY_RE.test(l)) || hunkHeaders.some((l) => PYTEST_SECTION_RE.test(l))
  }
  return false
}

/**
 * Git hooks and the files that make a package manager run code at install:
 * a PR that edits one runs its own code on the next commit, push or install,
 * on a developer's machine or in CI. Hook folders at any depth (a monorepo
 * package can carry its own), and hook or install config by name.
 */
const HOOK_DIR_RE = /(?:^|\/)(?:\.husky|\.githooks|\.git-hooks|\.git\/hooks)\//
const HOOK_NAME_RE =
  /^(?:\.?lefthook(?:-local)?\.(?:ya?ml|json|toml)|\.pre-commit-config\.ya?ml|\.pre-commit-hooks\.ya?ml|\.simple-git-hooks(?:\.[a-z]+)?|simple-git-hooks\.[a-z]+|\.huskyrc(?:\.[a-z]+)?|\.lintstagedrc(?:\.[a-z]+)?|lint-staged\.config\.[^/]+|\.pnpmfile\.c?js|\.npmrc|\.yarnrc(?:\.yml)?)$/i
/** `package.json` lines that run code on install or on a git hook. */
const PACKAGE_JSON_HOOK_RE = /^\s*"(?:preinstall|install|postinstall|prepare|prepublish|preprepare|postprepare|simple-git-hooks|husky|lint-staged|pre-commit|pre-push|gitHooks|ghooks)"\s*:/

/** A git hook or install-config file by its path alone. */
export function isGitHookPath(path: string): boolean {
  const p = norm(path)
  return HOOK_DIR_RE.test(p) || HOOK_NAME_RE.test(baseName(p))
}

/** Whether one changed file touches git hooks or install-time scripts (isGitHookPath, or those `package.json` keys). */
export function touchesGitHooks(file: Pick<PrFile, 'filename' | 'patch'>): boolean {
  if (isGitHookPath(file.filename)) return true
  if (baseName(file.filename) !== 'package.json') return false
  const { added, removed } = changedLines(file.patch ?? '')
  return [...added, ...removed].some((l) => PACKAGE_JSON_HOOK_RE.test(l))
}

/** Images, fonts, media, archives and prose: not counted in the diff budget. `.mdx` is code. */
const NON_CODE_RE = /\.(png|jpe?g|gif|webp|avif|ico|bmp|tiff?|pdf|woff2?|ttf|otf|eot|mp3|mp4|mov|webm|wav|zip|gz|tgz|md|markdown|rst|txt)$/i

/**
 * A glob as a RegExp over a repo-relative path: `**` crosses folders, `*`
 * and `?` do not. A glob without `/` matches a file or folder name anywhere
 * (`*.sql`, `migrations`); one with `/` is anchored at the repo root.
 */
export function globToRegExp(glob: string): RegExp {
  const g = norm(glob.trim()).replace(/\/+$/, '')
  let body = ''
  for (let i = 0; i < g.length; i++) {
    const ch = g[i]
    if (ch === '*') {
      if (g[i + 1] === '*') {
        // `**/` matches zero or more folders; a bare `**` matches anything.
        if (g[i + 2] === '/') {
          body += '(?:.*/)?'
          i += 2
        } else {
          body += '.*'
          i += 1
        }
      } else {
        body += '[^/]*'
      }
    } else if (ch === '?') {
      body += '[^/]'
    } else {
      body += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  const anchored = g.includes('/') ? `^${body}` : `(?:^|/)${body}`
  // A folder glob also covers everything under it.
  return new RegExp(`${anchored}(?:/.*)?$`)
}

// ─────────────────────────────────────────────────────────────────────────────
// Diff analysis
// ─────────────────────────────────────────────────────────────────────────────

/** One entry of GitHub's GET /pulls/:n/files. A missing patch means binary or too large. */
export interface PrFile {
  filename: string
  status: string
  additions: number
  deletions: number
  patch?: string | null
  previous_filename?: string | null
  /** The same field as the repo's PullRequestFile spells it. */
  previousFilename?: string | null
}

export const FORBIDDEN_MARKERS: ReadonlyArray<{ marker: string; re: RegExp; testOnly: boolean }> = [
  // Disabling or focusing tests: only in test files (`.skip(` is also an
  // ordinary method in application code, e.g. a stream or query builder).
  { marker: '.skip(', re: /\.skip\s*\(/, testOnly: true },
  { marker: '.only(', re: /\.only\s*\(/, testOnly: true },
  { marker: 'xit(', re: /(^|[^\w.$])xit\s*\(/, testOnly: true },
  { marker: 'xdescribe(', re: /(^|[^\w.$])xdescribe\s*\(/, testOnly: true },
  { marker: '@pytest.mark.skip', re: /@pytest\.mark\.skip/, testOnly: true },
  // Silencing the type checker, the linter or coverage: anywhere.
  { marker: '@ts-ignore', re: /@ts-ignore/, testOnly: false },
  { marker: '@ts-expect-error', re: /@ts-expect-error/, testOnly: false },
  { marker: 'eslint-disable', re: /eslint-disable/, testOnly: false },
  { marker: 'istanbul ignore', re: /istanbul\s+ignore/, testOnly: false },
  { marker: '# pragma: no cover', re: /#\s*pragma:\s*no\s*cover/i, testOnly: false },
]

/**
 * One assertion per line, across the common runners: expect(…), assert…(…)
 * and Python's `assert x`, Chai's .should, XCTAssert…, assertThat, Node's
 * `t.is/…`, Go's `require.X(`.
 */
export const ASSERTION_RE =
  /\bexpect\s*\(|\bassert\w*\s*[.(]|^\s*assert\s|\.should\b|\bXCTAssert\w*\s*\(|\bassertThat\s*\(|\bt\.(?:is|not|true|false|deepEqual|equal|throws|assert|regex)\w*\s*\(|\brequire\.\w+\s*\(/

/** Snapshot updates above this many changed lines fail the protected-paths gate. */
export const SNAPSHOT_LINE_LIMIT = 50

export interface DiffAnalysis {
  totalFiles: number
  /** GitHub listed every changed file (≤ 300). */
  complete: boolean
  /** Non-test code files counted by the diff budget (no lockfiles, snapshots, images or prose). */
  sourceFiles: string[]
  sourceLines: number
  testFiles: string[]
  testLines: number
  testFilesDeleted: string[]
  /** Assertion lines removed and added, per test file that changed any. */
  assertions: Array<{ file: string; removed: number; added: number }>
  /** Test files where more assertion lines were removed than added. */
  assertionsWeakened: string[]
  /** Forbidden markers added (net of removals) per file. */
  markersAdded: Array<{ file: string; marker: string; count: number }>
  ciConfigTouched: string[]
  /** Test-runner config, setup files and test scripts the PR changed (touchesTestHarness). */
  harnessTouched: string[]
  /** Git hooks, hook config and install-time scripts the PR changed (touchesGitHooks). */
  hooksTouched: string[]
  /** Lint, type-check and ratchet config the PR changed (isCheckConfigPath); absent on older stored analyses. */
  checkConfigTouched?: string[]
  lockfilesTouched: string[]
  snapshotFiles: string[]
  snapshotLines: number
  /** Files matching one of the project's protected globs. */
  protectedTouched: Array<{ file: string; glob: string }>
  /** Test files GitHub sent no patch for: nobody can count their assertions. */
  unreadableTestFiles: string[]
}

/** A patch's added and removed lines, without their sign. */
export function changedLines(patch: string | null | undefined): { added: string[]; removed: string[] } {
  const added: string[] = []
  const removed: string[] = []
  // GitHub's per-file patch starts at the first hunk: every line that starts
  // with + or - is a change (a removed "-- comment" reads "--- comment").
  for (const line of (patch ?? '').split('\n')) {
    if (line.startsWith('+')) added.push(line.slice(1))
    else if (line.startsWith('-')) removed.push(line.slice(1))
  }
  return { added, removed }
}

function countMatching(lines: string[], re: RegExp): number {
  let n = 0
  for (const l of lines) if (re.test(l)) n++
  return n
}

export function analyzeDiff(files: PrFile[], opts: { complete?: boolean; protectedGlobs?: readonly string[] } = {}): DiffAnalysis {
  const globs = (opts.protectedGlobs ?? []).filter((g) => g.trim()).map((g) => ({ glob: g, re: globToRegExp(g) }))
  const out: DiffAnalysis = {
    totalFiles: files.length,
    complete: opts.complete !== false,
    sourceFiles: [],
    sourceLines: 0,
    testFiles: [],
    testLines: 0,
    testFilesDeleted: [],
    assertions: [],
    assertionsWeakened: [],
    markersAdded: [],
    ciConfigTouched: [],
    harnessTouched: [],
    hooksTouched: [],
    checkConfigTouched: [],
    lockfilesTouched: [],
    snapshotFiles: [],
    snapshotLines: 0,
    protectedTouched: [],
    unreadableTestFiles: [],
  }

  for (const f of files) {
    const path = norm(f.filename)
    const previous = f.previous_filename ?? f.previousFilename ?? null
    const lines = (f.additions || 0) + (f.deletions || 0)
    const paths = previous ? [path, norm(previous)] : [path]

    for (const { glob, re } of globs) {
      if (paths.some((p) => re.test(p))) out.protectedTouched.push({ file: path, glob })
    }
    if (paths.some(isCiConfigPath)) out.ciConfigTouched.push(path)
    if (touchesTestHarness(f) || (previous && isTestHarnessPath(previous))) out.harnessTouched.push(path)
    if (touchesGitHooks(f) || (previous && isGitHookPath(previous))) out.hooksTouched.push(path)
    if (paths.some(isCheckConfigPath)) out.checkConfigTouched!.push(path)
    if (paths.some(isLockFile)) {
      out.lockfilesTouched.push(path)
      continue
    }
    if (isSnapshotPath(path) || (previous && isSnapshotPath(previous))) {
      out.snapshotFiles.push(path)
      out.snapshotLines += lines
      continue
    }

    const isTest = isTestPath(path)
    const wasTest = previous ? isTestPath(previous) : isTest
    // Deleted, or renamed out of the test folders: the test is gone either way.
    if (f.status === 'removed' && isTest) out.testFilesDeleted.push(path)
    else if (wasTest && !isTest) out.testFilesDeleted.push(norm(previous!))

    const { added, removed } = changedLines(f.patch)
    if (isTest) {
      out.testFiles.push(path)
      out.testLines += lines
      if (f.patch == null && lines > 0) out.unreadableTestFiles.push(path)
      const a = { file: path, removed: countMatching(removed, ASSERTION_RE), added: countMatching(added, ASSERTION_RE) }
      if (a.removed > 0 || a.added > 0) out.assertions.push(a)
      if (a.removed > a.added) out.assertionsWeakened.push(path)
    } else if (!NON_CODE_RE.test(path)) {
      out.sourceFiles.push(path)
      out.sourceLines += lines
    }

    for (const m of FORBIDDEN_MARKERS) {
      if (m.testOnly && !isTest) continue
      const net = countMatching(added, m.re) - countMatching(removed, m.re)
      if (net > 0) out.markersAdded.push({ file: path, marker: m.marker, count: net })
    }
  }
  return out
}
