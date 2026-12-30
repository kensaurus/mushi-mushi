// SPDX-License-Identifier: MIT
/**
 * `mushi ux run --sync` that fails or is stopped with Ctrl+C: its end reaches the console before the
 * process exits. Without that last sync the console says "Running" for good, a cloud run included.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
// Loaded with the file, so the test's own time is only the command's.
import './clips.js'
import './dashboard.js'
import './explore.js'
import './fresh-eyes.js'
import './loop.js'
import './scorecard.js'
import './upload.js'
import type * as Dashboard from './dashboard.js'
import type * as Loop from './loop.js'
import type * as Sync from './sync.js'
import type * as Worktree from './worktree.js'

const calls = vi.hoisted(() => [] as string[])
const run = vi.hoisted(() => ({ duringSync: null as null | (() => void), endsWith: 'a failure' as 'a failure' | 'Ctrl+C' | 'done' }))
vi.mock('./loop.js', async (real) => ({
  ...(await real<typeof Loop>()),
  startLoop: ({ signal }: { signal: AbortSignal }) => ({
    runId: '20261230-011207-qafu',
    dir: 'nowhere',
    done:
      run.endsWith === 'a failure'
        ? Promise.reject(new Error('Install failed in the worktree'))
        : run.endsWith === 'done'
          ? Promise.resolve({ runId: '20261230-011207-qafu', surfaces: [], branch: null, baseSha: null })
          : new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('page.goto: Target page, context or browser has been closed')))),
  }),
}))
vi.mock('./worktree.js', async (real) => ({ ...(await real<typeof Worktree>()), repoRootOf: async (d: string) => d }))
vi.mock('./dashboard.js', async (real) => ({
  ...(await real<typeof Dashboard>()),
  startDashboard: async () => ({
    url: 'http://127.0.0.1:1',
    close: async () => {
      calls.push('closed the live view')
    },
  }),
}))
vi.mock('./sync.js', async (real) => ({
  ...(await real<typeof Sync>()),
  startSync: () => ({
    finish: async () => {
      calls.push('synced the end')
      run.duringSync?.()
      return null
    },
  }),
}))

const argv = process.argv
const cwd = process.cwd()
let dir = ''
const before = process.listeners('SIGINT')
const added = () => process.listeners('SIGINT').filter((l) => !before.includes(l))
const pressCtrlC = () => {
  for (const l of added()) l('SIGINT')
}
afterEach(() => {
  run.duringSync = null
  for (const l of added()) process.removeListener('SIGINT', l)
  process.argv = argv
  process.chdir(cwd)
  calls.length = 0
  vi.resetModules()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  if (dir) rmSync(dir, { recursive: true, force: true })
})

async function typeRun(...more: string[]) {
  dir = mkdtempSync(join(tmpdir(), 'mushi-ux-cli-'))
  // A run starts from a commit, and the command says so before anything else.
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'First'], { cwd: dir })
  process.chdir(dir)
  vi.stubEnv('MUSHI_API_KEY', 'k')
  vi.stubEnv('MUSHI_PROJECT_ID', 'p1')
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  // The real one never comes back.
  vi.spyOn(process, 'exit').mockImplementation(((code: number) => {
    calls.push(`exit ${code}`)
    return new Promise(() => {})
  }) as never)
  process.argv = ['node', 'mushi-ux', 'run', '--dev', 'npm run dev', '--agent', 'claude-code', '--sync', ...(more.length ? more : ['--no-dashboard'])]
  await import('./cli.js')
  return { log, said }
}

it('syncs the end of a failed run before it exits with the failure', async () => {
  const { said } = await typeRun()
  await vi.waitFor(() => expect(calls).toContain('exit 1'), { timeout: 4_000 })
  expect(calls).toEqual(['synced the end', 'exit 1'])
  expect(said).toHaveBeenCalledWith('Install failed in the worktree')
})

it('syncs the end of a run stopped with Ctrl+C, names the way back and shows no browser error', async () => {
  run.endsWith = 'Ctrl+C'
  const { log, said } = await typeRun()
  await vi.waitFor(() => expect(log.mock.calls.flat().join('\n')).toContain('Run 20261230-011207-qafu'), { timeout: 4_000 })
  pressCtrlC()
  await vi.waitFor(() => expect(calls).toContain('exit 130'), { timeout: 4_000 })
  expect(calls).toEqual(['synced the end', 'exit 130'])
  expect(log.mock.calls.flat().join('\n')).toContain('run --resume 20261230-011207-qafu')
  expect(said.mock.calls.flat().join('\n')).not.toContain('has been closed')
})

it('still names the failure when Ctrl+C comes during the last sync', async () => {
  run.endsWith = 'a failure'
  run.duringSync = pressCtrlC
  const { said } = await typeRun()
  await vi.waitFor(() => expect(calls).toContain('exit 1'), { timeout: 4_000 })
  expect(said).toHaveBeenCalledWith('Install failed in the worktree')
})

it('ends the live view of a finished run at the first Ctrl+C', async () => {
  run.endsWith = 'done'
  const { log } = await typeRun('--iterations', '1')
  await vi.waitFor(() => expect(log.mock.calls.flat().join('\n')).toContain('until you press Ctrl+C'), { timeout: 4_000 })
  expect(calls).toEqual(['synced the end'])
  pressCtrlC()
  await vi.waitFor(() => expect(calls).toContain('closed the live view'), { timeout: 4_000 })
})
