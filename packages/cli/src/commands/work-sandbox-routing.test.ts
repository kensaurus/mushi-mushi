/**
 * ADR 0087: once the agent has run, every command that reads the worktree or
 * runs the repo's code (install, git status/add/commit, the commit and
 * pre-push hooks, the tests) goes through the sandbox, and the push itself
 * runs no repo hook. A recording sandbox shows which way each call went.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { followUpOne, runProc, workOne } from './work.js'
import { resolveConflict } from '../worker/conflicts.js'
import type { RunFn, Sandbox } from '../worker/sandbox.js'

const R1 = '11111111-1111-4111-8111-111111111111'

function recordingSandbox(calls: string[][]): Sandbox {
  const via =
    (lane: string): RunFn =>
    (cmd, args, opts = {}) => {
      calls.push([lane, cmd, ...args])
      return runProc(cmd, args, opts)
    }
  return {
    state: 'bwrap',
    summary: 'recording sandbox (test)',
    repo: () => via('box'),
    agent: () => via('agent'),
    agentTool: () => via('tool'),
    agentSpawn: (_a, cmd, args) => ({ file: cmd, args: [...args], env: {} }),
    refused: () => [],
    refusedCount: () => 0,
    close: async () => undefined,
  }
}

describe('workOne in the sandbox', () => {
  it.skipIf(process.platform === 'win32')('runs the agent, the commit, its hooks and the pre-push hook in the sandbox, then pushes with no hook on the host', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mushi-work-box-'))
    const bin = join(root, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    writeFileSync(join(bin, 'cursor-agent'), '#!/bin/sh\necho "fixed it" > fix.txt\necho done\n', { mode: 0o755 })
    const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString()
    const origin = join(root, 'origin.git')
    sh(root, 'init', '-q', '--bare', '-b', 'main', origin)
    const clone = join(root, 'clone')
    sh(root, 'clone', '-q', origin, clone)
    sh(clone, 'config', 'user.email', 'w@example.com')
    sh(clone, 'config', 'user.name', 'worker')
    sh(clone, 'commit', '-q', '--allow-empty', '-m', 'first')
    sh(clone, 'push', '-q', 'origin', 'HEAD:main')
    sh(clone, 'remote', 'set-head', 'origin', 'main')
    // The repo's hooks write down each time they run.
    const hookLog = join(root, 'hooks.log')
    for (const h of ['pre-commit', 'pre-push']) writeFileSync(join(clone, '.git', 'hooks', h), `#!/bin/sh\necho ${h} >> '${hookLog}'\ncat > /dev/null\nexit 0\n`, { mode: 0o755 })
    const saved = { PATH: process.env['PATH'], HOME: process.env['HOME'] }
    process.env['PATH'] = `${bin}:${saved.PATH}`
    process.env['HOME'] = root
    const calls: string[][] = []
    const api = (async (path: string, init?: RequestInit) => (init?.method === 'POST' && path === '/v1/admin/fixes' ? { fixId: 'f1' } : {})) as never
    try {
      await workOne(api, { id: R1, summary: 'Total is wrong', category: 'bug' } as never, { repoDir: clone, agent: 'cursor', log: () => {}, earlier: [], sandbox: recordingSandbox(calls) })
      const line = (c: string[]) => c.join(' ')
      expect(calls.some((c) => line(c).startsWith('agent cursor-agent '))).toBe(true)
      expect(calls.some((c) => line(c).startsWith('box git add'))).toBe(true)
      expect(calls.some((c) => line(c).startsWith('box git commit'))).toBe(true)
      expect(calls.some((c) => line(c).startsWith('box git hook run --ignore-missing') && c.includes('pre-push'))).toBe(true)
      // The agent ran before anything else touched the worktree through the sandbox's git.
      expect(calls.findIndex((c) => c[0] === 'agent')).toBeLessThan(calls.findIndex((c) => line(c).startsWith('box git commit')))
      // Each hook ran once, inside the sandbox; the push from the mirror ran none.
      expect(readFileSync(hookLog, 'utf8').trim().split('\n')).toEqual(['pre-commit', 'pre-push'])
      expect(sh(clone, 'ls-remote', '--heads', 'origin')).toMatch(new RegExp(`refs/heads/bugfix/MUSHI-${R1}-local-cursor`))
      // The pushed commit holds the agent's file.
      expect(sh(origin, 'show', `bugfix/MUSHI-${R1}-local-cursor:fix.txt`).trim()).toBe('fixed it')
      expect(existsSync(join(root, '.cache', 'mushi', 'push'))).toBe(true)
    } finally {
      process.env['PATH'] = saved.PATH
      process.env['HOME'] = saved.HOME
      rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)
})

describe('followUpOne in the sandbox', () => {
  it.skipIf(process.platform === 'win32')('runs the agent, the commit and the pre-push hook in the sandbox, then pushes the PR branch with no hook on the host', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mushi-followup-box-'))
    const bin = join(root, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'cursor-agent'), '#!/bin/sh\necho "reviewed" > review.txt\necho done\n', { mode: 0o755 })
    const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim()
    const origin = join(root, 'origin.git')
    sh(root, 'init', '-q', '--bare', '-b', 'main', origin)
    const clone = join(root, 'clone')
    sh(root, 'clone', '-q', origin, clone)
    sh(clone, 'config', 'user.email', 'w@example.com')
    sh(clone, 'config', 'user.name', 'worker')
    sh(clone, 'commit', '-q', '--allow-empty', '-m', 'first')
    sh(clone, 'push', '-q', 'origin', 'HEAD:main')
    sh(clone, 'commit', '-q', '--allow-empty', '-m', 'the fix')
    sh(clone, 'push', '-q', 'origin', 'HEAD:refs/heads/bugfix/MUSHI-x')
    const head = sh(clone, 'rev-parse', 'HEAD')
    const hookLog = join(root, 'hooks.log')
    for (const h of ['pre-commit', 'pre-push']) writeFileSync(join(clone, '.git', 'hooks', h), `#!/bin/sh\necho ${h} >> '${hookLog}'\ncat > /dev/null\nexit 0\n`, { mode: 0o755 })
    const saved = { PATH: process.env['PATH'], HOME: process.env['HOME'] }
    process.env['PATH'] = `${bin}:${saved.PATH}`
    process.env['HOME'] = root
    const calls: string[][] = []
    const claim = { branch: 'bugfix/MUSHI-x', headSha: head, round: 1, prompt: 'Fix what the review found.', findingsSent: 1, findingsDropped: 0 }
    const api = (async (path: string) => (path.endsWith('/local-followup') ? claim : {})) as never
    try {
      const out = await followUpOne(api, { fixId: 'f1f1f1f1-0000-4000-8000-000000000000', prUrl: null } as never, { repoDir: clone, agent: 'cursor', log: () => {}, earlier: [], sandbox: recordingSandbox(calls) } as never)
      expect(out.outcome).toMatch(/^pushed [0-9a-f]{7} \(round 1\)/)
      const line = (c: string[]) => c.join(' ')
      expect(calls.some((c) => line(c).startsWith('agent cursor-agent '))).toBe(true)
      expect(calls.some((c) => line(c).startsWith('box git commit'))).toBe(true)
      expect(calls.some((c) => line(c).startsWith('box git hook run --ignore-missing') && c.includes('pre-push'))).toBe(true)
      // Each hook ran once, inside the sandbox; the push from the mirror ran none.
      expect(readFileSync(hookLog, 'utf8').trim().split('\n')).toEqual(['pre-commit', 'pre-push'])
      expect(sh(origin, 'show', 'bugfix/MUSHI-x:review.txt')).toBe('reviewed')
    } finally {
      process.env['PATH'] = saved.PATH
      process.env['HOME'] = saved.HOME
      rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)
})

describe('resolveConflict in the sandbox', () => {
  it.skipIf(process.platform === 'win32')('merges, runs the agent, the commit and the pre-push hook in the sandbox; gh, fetch, ls-remote and the push stay on the host with no hook', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mushi-conflict-box-'))
    const bin = join(root, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'cursor-agent'), '#!/bin/sh\necho "both kept" > a.txt\necho "kept both lines"\n', { mode: 0o755 })
    const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim()
    // A local bare repo whose path reads as a GitHub remote (owner o, name r).
    const origin = join(root, 'github.com', 'o', 'r.git')
    mkdirSync(origin, { recursive: true })
    sh(root, 'init', '-q', '--bare', '-b', 'main', origin)
    const clone = join(root, 'clone')
    sh(root, 'clone', '-q', origin, clone)
    sh(clone, 'config', 'user.email', 'w@example.com')
    sh(clone, 'config', 'user.name', 'worker')
    writeFileSync(join(clone, 'a.txt'), 'base\n')
    sh(clone, 'add', 'a.txt')
    sh(clone, 'commit', '-q', '-m', 'first')
    sh(clone, 'push', '-q', 'origin', 'HEAD:main')
    sh(clone, 'checkout', '-q', '-b', 'fix')
    writeFileSync(join(clone, 'a.txt'), 'from the PR\n')
    sh(clone, 'commit', '-q', '-am', 'the fix')
    sh(clone, 'push', '-q', 'origin', 'HEAD:refs/heads/fix')
    const head = sh(clone, 'rev-parse', 'HEAD')
    sh(clone, 'checkout', '-q', 'main')
    writeFileSync(join(clone, 'a.txt'), 'from main\n')
    sh(clone, 'commit', '-q', '-am', 'main moved')
    sh(clone, 'push', '-q', 'origin', 'HEAD:main')
    const pr = JSON.stringify({ state: 'OPEN', headRefName: 'fix', headRefOid: head, baseRefName: 'main', isCrossRepository: false })
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\n[ "$1 $2" = "pr view" ] && { echo '${pr}'; exit 0; }\nexit 1\n`, { mode: 0o755 })
    const hookLog = join(root, 'hooks.log')
    for (const h of ['pre-commit', 'pre-push']) writeFileSync(join(clone, '.git', 'hooks', h), `#!/bin/sh\necho ${h} >> '${hookLog}'\ncat > /dev/null\nexit 0\n`, { mode: 0o755 })
    const saved = { PATH: process.env['PATH'], HOME: process.env['HOME'] }
    process.env['PATH'] = `${bin}:${saved.PATH}`
    process.env['HOME'] = root
    const calls: string[][] = []
    try {
      const out = await resolveConflict(
        { queueId: 'q1', repo: 'o/r', prNumber: 7, headRef: 'fix', headSha: head, prUrl: null },
        { repoDir: clone, agent: 'cursor', log: () => {}, sandbox: recordingSandbox(calls) },
      )
      expect(out).toMatchObject({ result: 'pushed' })
      const line = (c: string[]) => c.join(' ')
      expect(calls.some((c) => line(c).startsWith('box git merge --no-ff --no-commit refs/remotes/origin/main'))).toBe(true)
      expect(calls.some((c) => line(c).startsWith('agent cursor-agent '))).toBe(true)
      expect(calls.some((c) => line(c).startsWith('box git commit'))).toBe(true)
      expect(calls.some((c) => line(c).startsWith('box git hook run --ignore-missing') && c.includes('pre-push'))).toBe(true)
      // Host-only steps never go through the sandbox: gh, the fetch, ls-remote and the push.
      expect(calls.filter((c) => c[1] === 'gh' || c.includes('fetch') || c.includes('ls-remote') || c.includes('push'))).toEqual([])
      // Each hook ran once, inside the sandbox; the push from the mirror ran none.
      expect(readFileSync(hookLog, 'utf8').trim().split('\n')).toEqual(['pre-commit', 'pre-push'])
      expect(sh(origin, 'show', 'fix:a.txt')).toBe('both kept')
      expect(sh(origin, 'rev-list', '--parents', '-n', '1', 'fix').split(' ')).toHaveLength(3)
    } finally {
      process.env['PATH'] = saved.PATH
      process.env['HOME'] = saved.HOME
      rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)
})
