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
import type * as Loop from './loop.js'
import type * as Sync from './sync.js'
import type * as Worktree from './worktree.js'

const calls = vi.hoisted(() => [] as string[])
vi.mock('./loop.js', async (real) => ({
  ...(await real<typeof Loop>()),
  startLoop: () => ({ runId: '20261230-011207-qafu', dir: 'nowhere', done: Promise.reject(new Error('Install failed in the worktree')) }),
}))
vi.mock('./worktree.js', async (real) => ({ ...(await real<typeof Worktree>()), repoRootOf: async (d: string) => d }))
vi.mock('./sync.js', async (real) => ({
  ...(await real<typeof Sync>()),
  startSync: () => ({
    finish: async () => {
      calls.push('synced the end')
      return null
    },
  }),
}))

const argv = process.argv
const cwd = process.cwd()
let dir = ''
afterEach(() => {
  process.argv = argv
  process.chdir(cwd)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  if (dir) rmSync(dir, { recursive: true, force: true })
})

it('syncs the end of a failed run before it exits with the failure', async () => {
  dir = mkdtempSync(join(tmpdir(), 'mushi-ux-cli-'))
  // A run starts from a commit, and the command says so before anything else.
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'First'], { cwd: dir })
  process.chdir(dir)
  vi.stubEnv('MUSHI_API_KEY', 'k')
  vi.stubEnv('MUSHI_PROJECT_ID', 'p1')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(process, 'exit').mockImplementation(((code: number) => void calls.push(`exit ${code}`)) as never)
  process.argv = ['node', 'mushi-ux', 'run', '--dev', 'npm run dev', '--agent', 'claude-code', '--sync', '--no-dashboard']
  await import('./cli.js')
  await vi.waitFor(() => expect(calls).toContain('exit 1'), { timeout: 10_000 })
  expect(calls).toEqual(['synced the end', 'exit 1'])
  expect(said).toHaveBeenCalledWith('Install failed in the worktree')
})
