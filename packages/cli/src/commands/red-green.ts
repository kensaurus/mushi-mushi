// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 Kenji Sakuramoto (kensaurus) — Mushi Mushi
/**
 * The local red-green check (ADR 0083): before `mushi work` pushes a fix, it
 * runs the tests the agent added or changed twice, once with the fix and once
 * with the source files put back as they were on the base branch. A test that
 * fails without the fix and passes with it shows the fix does what it says.
 *
 * Advisory: the result goes into the commit and the PR ("how it was checked")
 * and flags the PR for a careful review when the test does not show the bug;
 * it never stops the push. "No test" stays a valid, visible state. The fix is
 * always put back in `finally`.
 *
 * The tests are the agent's code and may change the worktree while they run,
 * so nothing here reads or writes a changed file from outside the sandbox
 * (ADR 0087). The staged fix is kept as a git tree, and git in the sandbox
 * (`deps.git`) swaps the base in and the fix back.
 */
import { existsSync } from 'node:fs'
import { dirname, join, posix, relative } from 'node:path'
import { MushiCliError } from '../errors.js'
import { readTextInside } from '../worker/worktree-files.js'

/** @internal Exported for tests only: what the check saw. */
export type RedGreen =
  | { state: 'proven'; command: string }
  | { state: 'passes_without_fix'; command: string }
  | { state: 'fails_with_fix'; command: string; detail: string }
  | { state: 'skipped'; reason: string }

interface Proc {
  code: number | null
  stdout: string
  stderr: string
  timedOut?: boolean
}

/** @internal Exported for tests only. */
export interface RedGreenDeps {
  /**
   * `git <args>` in the worktree, in the sandbox: the agent's tests may have
   * changed any path in it. Resolves stdout, rejects on failure.
   */
  git: (args: string[]) => Promise<string>
  /**
   * Runs one test command; never rejects. The tests were written by an agent
   * fed a public report: run them with the agent's scrubbed environment
   * (`agentEnv`), never the worker's keys.
   */
  run: (cmd: string, args: string[], cwd: string) => Promise<Proc>
  /** The node binary for JS runners (process.execPath). */
  node?: string
}

const TEST_FILE = /(^|\/)(__tests__\/.+\.[cm]?[jt]sx?|[^/]+\.(test|spec)\.[cm]?[jt]sx?|test_[^/]+\.py|[^/]+_test\.py|[^/]+_test\.go)$/

/** @internal Exported for tests only. */
export function isTestFile(path: string): boolean {
  return TEST_FILE.test(path.replace(/\\/g, '/'))
}

interface Group {
  cmd: string
  args: string[]
  cwd: string
  label: string
}

type JsKind = 'vitest' | 'jest'
/**
 * `pre`: the script's own arguments before its file list (`--import tsx --test`, `--tsconfig x
 * --test`), kept so a TypeScript test runs under the loader its script names. `tsx`: the tsx
 * CLI, when the script runs `tsx … --test`.
 */
type Runner = { kind: JsKind; bin: string; cwd: string } | { kind: 'node-test'; cwd: string; pre?: string[]; tsx?: string }

/** The tsx CLI under node_modules from `dir` up to the worktree. */
function tsxCli(wt: string, dir: string): string | null {
  for (let d = dir; ; d = dirname(d)) {
    const cli = join(d, 'node_modules/tsx/dist/cli.mjs')
    if (existsSync(cli)) return cli
    if (relative(wt, d) === '' || dirname(d) === d) return null
  }
}

/** A TypeScript or JSX file plain `node --test` cannot load (it strips types from .ts only). */
const NEEDS_LOADER = /\.[cm]?tsx$|\.jsx$/

const RUNNER_BINS = [['vitest', 'node_modules/vitest/vitest.mjs'], ['jest', 'node_modules/jest/bin/jest.js']] as const

/** The runner binary a package uses, found under node_modules from `dir` up to the worktree. */
function jsRunner(wt: string, dir: string, only?: JsKind): { kind: JsKind; bin: string } | null {
  for (let d = dir; ; d = dirname(d)) {
    for (const [kind, rel] of RUNNER_BINS) {
      if (only && kind !== only) continue
      if (existsSync(join(d, rel)) && (only !== undefined || usesRunner(dir, wt, kind))) return { kind, bin: join(d, rel) }
    }
    if (relative(wt, d) === '' || dirname(d) === d) return null
  }
}

/**
 * The runner a package.json script uses for this exact test file (or a folder
 * holding it), from the file's package up to the worktree. A repo that keeps
 * `node --test` guard tests beside a vitest app names them in a script; the
 * package's main runner would not even pick them up.
 */
function scriptRunner(wt: string, file: string): Runner | 'unrunnable' | null {
  const abs = join(wt, file)
  for (let d = dirname(abs); ; d = dirname(d)) {
    const pkg = join(d, 'package.json')
    if (existsSync(pkg)) {
      let scripts: Record<string, unknown> = {}
      try {
        scripts = (JSON.parse(readTextInside(wt, pkg) ?? '{}') as { scripts?: Record<string, unknown> }).scripts ?? {}
      } catch {
        /* unreadable package.json: keep looking up */
      }
      const rel = relative(d, abs).replace(/\\/g, '/')
      for (const script of Object.values(scripts)) {
        if (typeof script !== 'string') continue
        for (const segment of script.split(/&&|\|\||;/)) {
          const tokens = segment.trim().split(/\s+/).map((t) => t.replace(/^['"]|['"]$/g, '').replace(/^\.\//, '').replace(/\/$/, ''))
          if (!tokens.some((t) => t !== '' && (t === rel || rel.startsWith(`${t}/`)))) continue
          // The script's own flags up to its first test path: a loader (--import tsx) or a
          // tsconfig must stay, or a TypeScript test fails for a reason that is not the fix.
          const firstPath = tokens.findIndex((t) => isTestFile(t) || t === rel || rel.startsWith(`${t}/`))
          const flagsAfter = (i: number) => tokens.slice(i + 1, firstPath < 0 ? undefined : firstPath)
          const nodeAt = tokens.findIndex((t) => t === 'node' || t === 'node.exe')
          if (nodeAt >= 0 && /(^|\s)node(\.exe)?\s(.*\s)?--test(\s|=|$)/.test(segment)) {
            const pre = flagsAfter(nodeAt)
            return pre.length === 1 && pre[0] === '--test' ? { kind: 'node-test', cwd: d } : { kind: 'node-test', cwd: d, pre }
          }
          const tsxAt = tokens.findIndex((t) => t === 'tsx')
          if (tsxAt >= 0 && /(^|\s)tsx\s(.*\s)?--test(\s|=|$)/.test(segment)) {
            const cli = tsxCli(wt, d)
            // Running it without tsx would fail for a reason that is not the fix: say no runner.
            return cli ? { kind: 'node-test', cwd: d, pre: flagsAfter(tsxAt), tsx: cli } : 'unrunnable'
          }
          for (const kind of ['vitest', 'jest'] as const) {
            if (!new RegExp(`\\b${kind}\\b`).test(segment)) continue
            const r = jsRunner(wt, d, kind)
            if (r) return { ...r, cwd: d }
          }
        }
      }
    }
    if (relative(wt, d) === '' || dirname(d) === d) return null
  }
}

/**
 * A node:test file no script names: plain `node --test`, or tsx for a .tsx/.jsx file (node
 * cannot load those); null when that needs tsx and the package has none.
 */
function nodeTestFor(wt: string, dir: string, file: string): Runner | null {
  if (!NEEDS_LOADER.test(file)) return { kind: 'node-test', cwd: dir }
  const cli = tsxCli(wt, dir)
  return cli ? { kind: 'node-test', cwd: dir, pre: ['--test'], tsx: cli } : null
}

/** A file written for Node's own runner (`import … from 'node:test'`). */
function importsNodeTest(wt: string, file: string): boolean {
  return /\bfrom\s+['"]node:test['"]|\brequire\(\s*['"]node:test['"]\s*\)/.test(readTextInside(wt, join(wt, file)) ?? '')
}

/** The nearest package.json from `dir` up names the runner (a dependency or a script). */
function usesRunner(dir: string, wt: string, kind: 'vitest' | 'jest'): boolean {
  for (let d = dir; ; d = dirname(d)) {
    const pkg = join(d, 'package.json')
    if (existsSync(pkg)) {
      try {
        const j = JSON.parse(readTextInside(wt, pkg) ?? '{}') as Record<string, Record<string, string> | undefined>
        const deps = { ...j.dependencies, ...j.devDependencies }
        if (kind in deps || Object.values(j.scripts ?? {}).some((s) => new RegExp(`\\b${kind}\\b`).test(s))) return true
      } catch {
        /* unreadable package.json: keep looking up */
      }
    }
    if (relative(wt, d) === '' || dirname(d) === d) return false
  }
}

/** The package directory a JS test belongs to: the nearest package.json up from it. */
function packageDir(wt: string, file: string): string {
  for (let d = dirname(join(wt, file)); ; d = dirname(d)) {
    if (existsSync(join(d, 'package.json')) || relative(wt, d) === '' || dirname(d) === d) return d
  }
}

/** @internal Exported for tests only. The commands that run `tests`, one per package; null when Mushi knows no runner for one of them. */
export function testCommands(wt: string, tests: readonly string[], node = process.execPath): Group[] | null {
  const groups = new Map<string, Group & { files: string[] }>()
  for (const t of tests) {
    if (t.endsWith('.go')) {
      const pkg = `./${posix.dirname(t)}`
      const g = groups.get('go') ?? { cmd: 'go', args: ['test'], cwd: wt, label: 'go test', files: [] }
      if (!g.files.includes(pkg)) g.files.push(pkg)
      groups.set('go', g)
      continue
    }
    if (t.endsWith('.py')) {
      const g = groups.get('py') ?? { cmd: 'python', args: ['-m', 'pytest', '-q'], cwd: wt, label: 'python -m pytest', files: [] }
      g.files.push(t)
      groups.set('py', g)
      continue
    }
    const dir = packageDir(wt, t)
    const found = jsRunner(wt, dir)
    const fromScript = scriptRunner(wt, t)
    if (fromScript === 'unrunnable') return null
    const runner: Runner | null = fromScript ?? (importsNodeTest(wt, t) ? nodeTestFor(wt, dir, t) : found ? { ...found, cwd: dir } : null)
    if (!runner) return null
    const pre = runner.kind === 'node-test' ? runner.pre ?? ['--test'] : []
    const key = `${runner.kind}:${runner.cwd}:${runner.kind === 'node-test' ? `${runner.tsx ?? 'node'} ${pre.join(' ')}` : ''}`
    const g = groups.get(key) ?? {
      cmd: node,
      args: runner.kind === 'node-test' ? (runner.tsx ? [runner.tsx, ...pre] : pre) : runner.kind === 'vitest' ? [runner.bin, 'run'] : [runner.bin],
      cwd: runner.cwd,
      label: runner.kind === 'node-test' ? `${runner.tsx ? 'tsx' : 'node'} ${pre.join(' ')}` : runner.kind === 'vitest' ? 'vitest run' : 'jest',
      files: [],
    }
    g.files.push(relative(runner.cwd, join(wt, t)).replace(/\\/g, '/'))
    groups.set(key, g)
  }
  return [...groups.values()].map(({ files, ...g }) => ({ ...g, args: [...g.args, ...files], label: `${g.label} ${files.join(' ')}` }))
}

function tail(p: Proc): string {
  return `${p.stdout}\n${p.stderr}`.trim().split('\n').filter((l) => l.trim()).slice(-3).join(' ').slice(0, 300)
}

/** vitest and jest say this, and exit 1, when their include globs leave the named file out. */
const NOT_PICKED_UP = /No test files found|No tests found/

async function runAll(groups: readonly Group[], deps: RedGreenDeps): Promise<{ ok: boolean; detail: string; notPickedUp?: string }> {
  for (const g of groups) {
    const p = await deps.run(g.cmd, g.args, g.cwd)
    if (p.code !== 0 && !p.timedOut && NOT_PICKED_UP.test(`${p.stdout}\n${p.stderr}`)) return { ok: false, detail: tail(p), notPickedUp: g.label }
    if (p.code !== 0) return { ok: false, detail: p.timedOut ? 'timed out' : tail(p) }
  }
  return { ok: true, detail: '' }
}

/** A runner that never ran the test proves nothing either way. */
function notPickedUp(label: string): RedGreen {
  return { state: 'skipped', reason: `\`${label}\` did not pick up the agent's test (the runner's include leaves it out), so it proves nothing` }
}

/**
 * Run the red-green check on the staged change of `wt` (call it after
 * `git add -A`, before the commit). HEAD is the base the branch started from.
 */
export async function localRedGreen(wt: string, deps: RedGreenDeps): Promise<RedGreen> {
  let rows: string
  try {
    // -z: a path with a quote, a tab or a letter outside ASCII comes as it is.
    rows = await deps.git(['diff', '--cached', '--no-renames', '--name-status', '-z', 'HEAD'])
  } catch (err) {
    return { state: 'skipped', reason: `git could not list the change (${err instanceof Error ? err.message : String(err)})` }
  }
  const fields = rows.split('\0')
  const changed: Array<{ status: string; path: string }> = []
  for (let i = 0; i + 1 < fields.length; i += 2) changed.push({ status: fields[i]!.trim(), path: fields[i + 1]! })
  const tests = changed.filter((c) => c.status !== 'D' && isTestFile(c.path)).map((c) => c.path)
  const sources = changed.filter((c) => !isTestFile(c.path))
  if (tests.length === 0) return { state: 'skipped', reason: 'the agent added or changed no test' }
  if (sources.length === 0) return { state: 'skipped', reason: 'the change is only tests' }
  const groups = testCommands(wt, tests, deps.node)
  if (!groups) return { state: 'skipped', reason: 'no test runner Mushi can run here (vitest, jest, pytest or go test)' }
  const command = groups.map((g) => g.label).join('; ')

  // Both sides as git trees, read before any test runs: what the tests do to the index, HEAD or a file changes neither.
  let trees: { base: string; fix: string }
  try {
    trees = { base: await deps.git(['rev-parse', '--verify', 'HEAD^{tree}']), fix: await deps.git(['write-tree']) }
  } catch (err) {
    return { state: 'skipped', reason: `git could not keep a copy of the change (${err instanceof Error ? err.message : String(err)})` }
  }
  const paths = sources.map((s) => s.path)

  try {
    const green = await runAll(groups, deps)
    if (green.notPickedUp) return notPickedUp(green.notPickedUp)
    if (!green.ok) return { state: 'fails_with_fix', command, detail: green.detail }
    try {
      await swapFiles(deps, trees.fix, trees.base, paths)
    } catch (err) {
      return { state: 'skipped', reason: `the base files could not be put back for the check (${err instanceof Error ? err.message : String(err)})` }
    }
    const red = await runAll(groups, deps)
    if (red.notPickedUp) return notPickedUp(red.notPickedUp)
    return red.ok ? { state: 'passes_without_fix', command } : { state: 'proven', command }
  } finally {
    // A fix that is not wholly back must not be committed: this ends the run, and the change is kept.
    try {
      await swapFiles(deps, trees.base, trees.fix, paths)
      await deps.git(['read-tree', '--reset', trees.fix])
    } catch (err) {
      throw new MushiCliError('E_INTERNAL', `the fix could not be put back after the red-green check: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}

/**
 * Turn `paths` in the worktree from tree `from` into tree `to`, byte for byte,
 * with git in the sandbox only. With `from` in the index, every path is in one
 * of the two, and `restore` removes the ones `to` does not have. Git never
 * writes through a link: it replaces the link.
 */
async function swapFiles(deps: RedGreenDeps, from: string, to: string, paths: readonly string[]): Promise<void> {
  await deps.git(['read-tree', '--reset', from])
  await deps.git(['--literal-pathspecs', 'restore', `--source=${to}`, '--worktree', '--', ...paths])
}

/** The line the commit and the PR carry for the check. */
export function redGreenLine(r: RedGreen): string {
  switch (r.state) {
    case 'proven':
      return `Mushi ran \`${r.command}\` before pushing: it fails without the fix and passes with it.`
    case 'passes_without_fix':
      return `Mushi ran \`${r.command}\` before pushing: it passes with and without the fix, so this test does not show the bug.`
    case 'fails_with_fix':
      return `Mushi ran \`${r.command}\` before pushing: it fails with the fix (${r.detail || 'no output'}).`
    case 'skipped':
      return `Mushi ran no red-green check before pushing: ${r.reason}.`
  }
}

/** The "needs a careful review" note for a check that did not prove the fix; null when it did or did not run. */
export function redGreenConcern(r: RedGreen): string | null {
  if (r.state === 'passes_without_fix') return 'the test the agent wrote passes without the fix, so it does not show the bug.'
  if (r.state === 'fails_with_fix') return 'the test the agent wrote fails with the fix.'
  return null
}
