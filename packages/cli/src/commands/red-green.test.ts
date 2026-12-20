/**
 * ADR 0083: `mushi work` runs the agent's test with and without the fix before
 * it pushes, and says what it saw. Before, a local fix opened its PR on the
 * agent's word alone. A real git repo in a temp folder; the "runner" passes
 * when src/sum.js holds the fixed line.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isTestFile, localRedGreen, redGreenConcern, redGreenLine, testCommands, type RedGreen, type RedGreenDeps } from './red-green.js'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function repo(): string {
  const wt = mkdtempSync(join(tmpdir(), 'mushi-red-green-'))
  dirs.push(wt)
  const g = (...a: string[]) => execFileSync('git', a, { cwd: wt, stdio: 'pipe' })
  g('init', '-q')
  g('config', 'user.email', 'test@example.invalid')
  g('config', 'user.name', 'test')
  g('config', 'commit.gpgsign', 'false')
  g('config', 'core.autocrlf', 'false')
  writeFileSync(join(wt, 'package.json'), JSON.stringify({ devDependencies: { vitest: '^3' } }))
  mkdirSync(join(wt, 'node_modules/vitest'), { recursive: true })
  writeFileSync(join(wt, 'node_modules/vitest/vitest.mjs'), '')
  mkdirSync(join(wt, 'src'))
  writeFileSync(join(wt, 'src/sum.js'), 'export const sum = (a, b) => a + "" + b\n')
  writeFileSync(join(wt, '.gitignore'), 'node_modules\n')
  g('add', '-A')
  g('commit', '-q', '--no-verify', '-m', 'base')
  return wt
}

function stage(wt: string) {
  execFileSync('git', ['add', '-A'], { cwd: wt, stdio: 'pipe' })
}

function deps(wt: string, calls: string[][] = []): RedGreenDeps {
  return {
    git: async (args) => execFileSync('git', args, { cwd: wt, encoding: 'utf8' }).trim(),
    run: async (_cmd, args) => {
      calls.push(args)
      const fixed = existsSync(join(wt, 'src/sum.js')) && readFileSync(join(wt, 'src/sum.js'), 'utf8').includes('a + b')
      return { code: fixed ? 0 : 1, stdout: fixed ? 'ok' : 'expected 3, got "12"', stderr: '' }
    },
    node: 'node',
  }
}

describe('localRedGreen', () => {
  it('proves a fix whose test fails without it, and puts the fix back', async () => {
    const wt = repo()
    writeFileSync(join(wt, 'src/sum.js'), 'export const sum = (a, b) => a + b\n')
    writeFileSync(join(wt, 'src/sum.test.js'), 'test')
    stage(wt)
    const calls: string[][] = []
    const r = await localRedGreen(wt, deps(wt, calls))
    expect(r).toEqual({ state: 'proven', command: 'vitest run src/sum.test.js' })
    expect(calls).toHaveLength(2)
    expect(calls[0]!.slice(-2)).toEqual(['run', 'src/sum.test.js'])
    expect(readFileSync(join(wt, 'src/sum.js'), 'utf8')).toBe('export const sum = (a, b) => a + b\n')
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: wt, encoding: 'utf8' })).not.toMatch(/^.M/m)
  })

  it('puts back the base file byte for byte, indentation and final newline included', async () => {
    const wt = repo()
    const base = '\n  export const sum = (a, b) => a + "" + b\n\n'
    writeFileSync(join(wt, 'src/sum.js'), base)
    execFileSync('git', ['commit', '-qam', 'indent', '--no-verify'], { cwd: wt, stdio: 'pipe' })
    writeFileSync(join(wt, 'src/sum.js'), 'export const sum = (a, b) => a + b\n')
    writeFileSync(join(wt, 'src/sum.test.js'), 'test')
    stage(wt)
    const seen: string[] = []
    const d = deps(wt)
    const run = d.run
    d.run = async (cmd, args, cwd) => {
      seen.push(readFileSync(join(wt, 'src/sum.js'), 'utf8'))
      return run(cmd, args, cwd)
    }
    expect((await localRedGreen(wt, d)).state).toBe('proven')
    expect(seen[1]).toBe(base)
    // The fix stays staged, and is back in the work tree.
    expect(execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: wt, encoding: 'utf8' })).toContain('src/sum.js')
    expect(readFileSync(join(wt, 'src/sum.js'), 'utf8')).toBe('export const sum = (a, b) => a + b\n')
  })

  it('says so when the test passes without the fix too', async () => {
    const wt = repo()
    writeFileSync(join(wt, 'src/sum.js'), 'export const sum = (a, b) => a + b\n')
    writeFileSync(join(wt, 'src/sum.test.js'), 'test')
    stage(wt)
    const d = deps(wt)
    d.run = async () => ({ code: 0, stdout: 'ok', stderr: '' })
    const r = await localRedGreen(wt, d)
    expect(r.state).toBe('passes_without_fix')
    expect(redGreenConcern(r)).toContain('does not show the bug')
  })

  it('says so when the test fails with the fix, and runs it once', async () => {
    const wt = repo()
    writeFileSync(join(wt, 'src/sum.js'), 'export const sum = (a, b) => a - b\n')
    writeFileSync(join(wt, 'src/sum.test.js'), 'test')
    stage(wt)
    const calls: string[][] = []
    const r = await localRedGreen(wt, deps(wt, calls))
    expect(r).toMatchObject({ state: 'fails_with_fix', detail: 'expected 3, got "12"' })
    expect(calls).toHaveLength(1)
  })

  it('never says "fails with the fix" when the runner did not pick the test up', async () => {
    const wt = repo()
    writeFileSync(join(wt, 'src/sum.js'), 'export const sum = (a, b) => a + b\n')
    writeFileSync(join(wt, 'src/sum.test.js'), 'test')
    stage(wt)
    const calls: string[][] = []
    const d = deps(wt, calls)
    d.run = async (_cmd, args) => {
      calls.push(args)
      return { code: 1, stdout: 'filter: src/sum.test.js\ninclude: tests/**/*.test.ts\nNo test files found, exiting with code 1', stderr: '' }
    }
    const r = await localRedGreen(wt, d)
    expect(r).toMatchObject({ state: 'skipped', reason: expect.stringContaining('did not pick up') })
    expect(redGreenConcern(r)).toBeNull()
    expect(redGreenLine(r)).not.toContain('fails with the fix')
    expect(calls).toHaveLength(1)
  })

  it('removes a file the fix added for the red run, then brings it back', async () => {
    const wt = repo()
    writeFileSync(join(wt, 'src/sum.js'), 'export { sum } from "./fixed.js"\n')
    writeFileSync(join(wt, 'src/fixed.js'), 'export const sum = (a, b) => a + b\n')
    writeFileSync(join(wt, 'src/sum.test.js'), 'test')
    stage(wt)
    const seen: boolean[] = []
    const d = deps(wt)
    d.run = async () => {
      seen.push(existsSync(join(wt, 'src/fixed.js')))
      return { code: seen.length === 1 ? 0 : 1, stdout: '', stderr: '' }
    }
    expect((await localRedGreen(wt, d)).state).toBe('proven')
    expect(seen).toEqual([true, false])
    expect(existsSync(join(wt, 'src/fixed.js'))).toBe(true)
  })

  it('is a visible "no test" state, never a failure', async () => {
    const wt = repo()
    writeFileSync(join(wt, 'src/sum.js'), 'export const sum = (a, b) => a + b\n')
    stage(wt)
    const r: RedGreen = await localRedGreen(wt, deps(wt))
    expect(r).toEqual({ state: 'skipped', reason: 'the agent added or changed no test' })
    expect(redGreenLine(r)).toBe('Mushi ran no red-green check before pushing: the agent added or changed no test.')
    expect(redGreenConcern(r)).toBeNull()
  })

  it('skips a repo with no runner it knows', async () => {
    const wt = repo()
    rmSync(join(wt, 'node_modules'), { recursive: true })
    writeFileSync(join(wt, 'src/sum.js'), 'export const sum = (a, b) => a + b\n')
    writeFileSync(join(wt, 'src/sum.test.js'), 'test')
    stage(wt)
    expect(await localRedGreen(wt, deps(wt))).toMatchObject({ state: 'skipped', reason: expect.stringContaining('no test runner') })
  })
})

// The tests are the agent's code (ADR 0087): whatever they do to the worktree while they run, Mushi neither
// reads nor writes outside it, and the staged fix is what it was. The marker files sit in a temp folder.
describe('localRedGreen when the tests change the worktree', () => {
  const git = (wt: string, ...a: string[]) => execFileSync('git', a, { cwd: wt, encoding: 'utf8' }).trim()
  /** A fix that changes, adds and deletes files, one of them binary, with names a pathspec or a quoted listing would trip on. */
  function fixed(): { wt: string; outside: string; want: Map<string, Buffer | null>; tree: string } {
    const wt = repo()
    mkdirSync(join(wt, 'app/[id]'), { recursive: true })
    for (const [f, v] of [['app/[id]/page.js', 'base'], ['app/i/page.js', 'untouched'], ['old/gone.js', 'old'], ['logo.bin', 'b\0ase']] as const) {
      mkdirSync(join(wt, f, '..'), { recursive: true })
      writeFileSync(join(wt, f), v)
    }
    stage(wt)
    git(wt, 'commit', '-q', '--no-verify', '-m', 'more')
    const want = new Map<string, Buffer | null>([
      ['src/sum.js', Buffer.from('export const sum = (a, b) => a + b\n')],
      ['src/new/added é.js', Buffer.from('new\r\n')],
      ['app/[id]/page.js', Buffer.from('  fixed, no newline')],
      ['logo.bin', Buffer.from([0, 255, 13, 10, 0, 128])],
      ['old/gone.js', null],
    ])
    for (const [f, v] of want) {
      mkdirSync(join(wt, f, '..'), { recursive: true })
      if (v) writeFileSync(join(wt, f), v)
      else rmSync(join(wt, f))
    }
    writeFileSync(join(wt, 'src/sum.test.js'), 'test')
    stage(wt)
    const outside = mkdtempSync(join(tmpdir(), 'mushi-red-green-outside-'))
    dirs.push(outside)
    writeFileSync(join(outside, 'sum.js'), 'marker')
    return { wt, outside, want, tree: git(wt, 'write-tree') }
  }
  function expectFixBack(f: ReturnType<typeof fixed>) {
    expect(git(f.wt, 'write-tree')).toBe(f.tree)
    for (const [p, v] of f.want) {
      if (v === null) expect(existsSync(join(f.wt, p)), p).toBe(false)
      else {
        expect(lstatSync(join(f.wt, p)).isFile(), p).toBe(true)
        expect(readFileSync(join(f.wt, p)), p).toEqual(v)
      }
    }
    expect(readFileSync(join(f.wt, 'app/i/page.js'), 'utf8')).toBe('untouched')
  }
  function expectOutsideUntouched(outside: string) {
    expect(readdirSync(outside)).toEqual(['sum.js'])
    expect(readFileSync(join(outside, 'sum.js'), 'utf8')).toBe('marker')
  }
  /** Green, then red; `during` runs inside the numbered run. */
  function running(f: ReturnType<typeof fixed>, at: number, during: () => void, seen: string[] = []): RedGreenDeps {
    let n = 0
    return {
      ...deps(f.wt),
      run: async () => {
        n++
        seen.push(['src/sum.js', 'src/new/added é.js', 'old/gone.js', 'app/[id]/page.js'].filter((p) => existsSync(join(f.wt, p))).join(' '))
        if (n === at) during()
        return { code: n === 1 ? 0 : 1, stdout: '', stderr: '' }
      },
    }
  }

  it('puts changed, added, deleted and binary files back as they were staged', async () => {
    const f = fixed()
    const seen: string[] = []
    expect((await localRedGreen(f.wt, running(f, 0, () => {}, seen))).state).toBe('proven')
    expect(seen).toEqual(['src/sum.js src/new/added é.js app/[id]/page.js', 'src/sum.js old/gone.js app/[id]/page.js'])
    expectFixBack(f)
  })

  it.skipIf(process.platform === 'win32').each([1, 2])('writes nothing through a link left in place of a changed file (run %i)', async (at) => {
    const f = fixed()
    await localRedGreen(f.wt, running(f, at, () => {
      rmSync(join(f.wt, 'src/sum.js'))
      symlinkSync(join(f.outside, 'sum.js'), join(f.wt, 'src/sum.js'))
    }))
    expectOutsideUntouched(f.outside)
    expectFixBack(f)
  })

  it.skipIf(process.platform === 'win32').each([1, 2])('writes and removes nothing through a link left in place of a folder (run %i)', async (at) => {
    const f = fixed()
    await localRedGreen(f.wt, running(f, at, () => {
      renameSync(join(f.wt, 'src'), join(f.wt, 'moved'))
      symlinkSync(f.outside, join(f.wt, 'src'))
    }))
    expectOutsideUntouched(f.outside)
    expectFixBack(f)
  })

  it('commits the fix that was checked, not what the tests staged', async () => {
    const f = fixed()
    await localRedGreen(f.wt, running(f, 2, () => {
      writeFileSync(join(f.wt, 'extra.js'), 'from the test')
      rmSync(join(f.wt, 'src/sum.js'))
      stage(f.wt)
    }))
    expectFixBack(f)
  })

  it('stops the run when the fix cannot be put back', async () => {
    const f = fixed()
    const d = running(f, 0, () => {})
    const real = d.git
    await expect(
      localRedGreen(f.wt, { ...d, git: (args) => (args.includes(`--source=${f.tree}`) ? Promise.reject(new Error('disk full')) : real(args)) }),
    ).rejects.toThrow(/could not be put back after the red-green check: disk full/)
  })

  it.skipIf(process.platform === 'win32')('reads no package.json or test header through a link, and waits on no pipe', () => {
    const wt = repo()
    const outside = mkdtempSync(join(tmpdir(), 'mushi-red-green-outside-'))
    dirs.push(outside)
    writeFileSync(join(outside, 'package.json'), JSON.stringify({ scripts: { t: 'node --test src/a.test.js' } }))
    rmSync(join(wt, 'package.json'))
    symlinkSync(join(outside, 'package.json'), join(wt, 'package.json'))
    execFileSync('mkfifo', [join(wt, 'src/a.test.js')])
    expect(testCommands(wt, ['src/a.test.js'], 'node')).toBeNull()
  })
})

describe('test files and commands', () => {
  it('knows the usual test file names and nothing else', () => {
    for (const t of ['src/a.test.ts', 'src/__tests__/b.tsx', 'web/c.spec.js', 'tests/test_cart.py', 'cart_test.py', 'pkg/cart_test.go']) expect(isTestFile(t), t).toBe(true)
    for (const t of ['src/test-utils.ts', 'src/contest.ts', 'testing.md', 'src/latest.py']) expect(isTestFile(t), t).toBe(false)
  })

  it('runs a test with the runner the package.json script that names it uses, not the repo default', () => {
    const wt = repo()
    writeFileSync(
      join(wt, 'package.json'),
      JSON.stringify({ devDependencies: { vitest: '^3' }, scripts: { test: 'vitest run', 'test:guardrails': 'node --test scripts/tests/a.test.mjs scripts/tests/guard.test.mjs' } }),
    )
    const groups = testCommands(wt, ['scripts/tests/guard.test.mjs', 'src/sum.test.js'], 'node')!
    expect(groups.map((g) => g.label)).toEqual(['node --test scripts/tests/guard.test.mjs', 'vitest run src/sum.test.js'])
    expect(groups[0]).toMatchObject({ cmd: 'node', args: ['--test', 'scripts/tests/guard.test.mjs'], cwd: wt })
  })

  it('runs a file written for node:test with node --test when no script names it', () => {
    const wt = repo()
    mkdirSync(join(wt, 'scripts'))
    writeFileSync(join(wt, 'scripts/guard.test.mjs'), "import { test } from 'node:test'\ntest('x', () => {})\n")
    expect(testCommands(wt, ['scripts/guard.test.mjs'], 'node')!.map((g) => g.label)).toEqual(['node --test scripts/guard.test.mjs'])
  })

  // A TypeScript node:test file run by `tsx … --test` (or `node --import tsx --test`) failed under
  // plain `node --test`, so the check said "the test fails with the fix" for a loader problem.
  it("keeps the script's tsx runner and its flags for a TypeScript node:test file", () => {
    const wt = repo()
    mkdirSync(join(wt, 'components'))
    mkdirSync(join(wt, 'node_modules/tsx/dist'), { recursive: true })
    writeFileSync(join(wt, 'node_modules/tsx/dist/cli.mjs'), '')
    writeFileSync(join(wt, 'components/badge.test.tsx'), "import { test } from 'node:test'\ntest('x', () => {})\n")
    writeFileSync(
      join(wt, 'package.json'),
      JSON.stringify({ scripts: { test: 'node --test "app/demo.test.mjs" && tsx --tsconfig tsconfig.test.json --test components/menu.test.tsx components/badge.test.tsx' } }),
    )
    const [g] = testCommands(wt, ['components/badge.test.tsx'], 'node')!
    expect(g).toMatchObject({ cmd: 'node', args: [join(wt, 'node_modules/tsx/dist/cli.mjs'), '--tsconfig', 'tsconfig.test.json', '--test', 'components/badge.test.tsx'], cwd: wt })
    expect(g.label).toBe('tsx --tsconfig tsconfig.test.json --test components/badge.test.tsx')
  })

  it('keeps a node loader flag, and says "no runner" rather than run a tsx script without tsx', () => {
    const wt = repo()
    writeFileSync(join(wt, 'package.json'), JSON.stringify({ scripts: { 'test:unit': 'node --import tsx --test src/cart.test.ts', 'test:ui': 'tsx --test src/menu.test.tsx' } }))
    expect(testCommands(wt, ['src/cart.test.ts'], 'node')![0]).toMatchObject({ args: ['--import', 'tsx', '--test', 'src/cart.test.ts'], label: 'node --import tsx --test src/cart.test.ts' })
    expect(testCommands(wt, ['src/menu.test.tsx'], 'node')).toBeNull()
  })

  it('runs pytest and go test from the repo root', () => {
    const wt = mkdtempSync(join(tmpdir(), 'mushi-red-green-'))
    dirs.push(wt)
    expect(testCommands(wt, ['tests/test_cart.py', 'pkg/cart/cart_test.go'])!.map((g) => g.label)).toEqual(['python -m pytest tests/test_cart.py', 'go test ./pkg/cart'])
  })
})
