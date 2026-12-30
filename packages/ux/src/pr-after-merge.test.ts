// SPDX-License-Identifier: MIT
/**
 * Changes a run keeps after its pull request was merged, with real git: GitHub's squash merge makes one
 * new commit of the run's, so the run branch itself would bring them all again. Only `gh` is played.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openRunPullRequest, type RunPullRequest } from './pr.js'
import type { IterationRecord, RunState } from './state.js'
import { commitFiles, createWorktree } from './worktree.js'

const RUN = '20261230-011207-qafu'
const BRANCH = `mushi-ux/${RUN}`
const PAGE = ['<h1>Hello</h1>', '<p>one</p>', '<p>two</p>', '<p>three</p>', '<p>four</p>', '<footer>Old</footer>', ''].join('\n')

let root: string
let mine: string
let wt: string
let state: RunState
/** What GitHub says of the run's newest pull request. */
let github: 'OPEN' | 'MERGED' | 'CLOSED'
let created: Array<{ head: string; body: string; title: string }>

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const exec = async (cmd: string, args: readonly string[]) => {
  if (cmd === 'git') return git(wt, ...args)
  if (args[0] === 'repo') return 'main\n'
  if (args[1] === 'view') return `${github}\n`
  if (args[1] === 'list') return '[]'
  const arg = (name: string) => args[args.indexOf(name) + 1]!
  created.push({ head: arg('--head'), body: arg('--body'), title: arg('--title') })
  return `https://github.com/a/b/pull/${created.length}\n`
}

/** One kept change of the run: a commit on its branch and the record of it. */
async function keep(file: string, from: string, to: string, label = 'Home') {
  writeFileSync(join(wt, file), readFileSync(join(wt, file), 'utf8').replace(from, to))
  const n = state.surfaces.flatMap((s) => s.iterations).length + 1
  const commitSha = await commitFiles(wt, [file], `fix(ux): ${to}`)
  const it = { n, outcome: 'accepted', reason: 'Kept.', step: `Step ${n} makes ${to}`, commitSha, startedAt: new Date(Date.UTC(2026, 11, 30, n)).toISOString() } as IterationRecord
  const s = state.surfaces.find((x) => x.surface.label === label)
  if (s) s.iterations.push(it)
  else state.surfaces.push({ surface: { key: label, label, path: `/${label}`, kind: 'page' }, status: 'accepted', note: null, baseline: {}, iterations: [it] } as unknown as RunState['surfaces'][number])
  return commitSha
}
const send = async (): Promise<RunPullRequest> => (state.pr = await openRunPullRequest(state, exec))
/** GitHub's "Squash and merge" of a pull request's branch. */
function squashMerge(head: string) {
  git(mine, 'fetch', '-q', 'origin')
  git(mine, 'merge', '--squash', `origin/${head}`)
  git(mine, 'commit', '-q', '-m', 'fix(ux): polish (#1)')
  git(mine, 'push', '-q', 'origin', 'main')
  github = 'MERGED'
}
const onGitHub = () => git(mine, 'ls-remote', '--heads', 'origin').split('\n').map((l) => l.split('refs/heads/')[1]).sort()
const commitsOf = (head: string) => {
  git(mine, 'fetch', '-q', 'origin')
  return git(mine, 'log', '--format=%s', `origin/main..origin/${head}`).split('\n')
}
const mergesCleanly = (head: string) => git(mine, 'merge-tree', '--write-tree', 'origin/main', `origin/${head}`)

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'mushi-ux-pr-'))
  mine = join(root, 'mine')
  git(root, 'init', '-q', '--bare', '-b', 'main', 'github.git')
  git(root, 'init', '-q', '-b', 'main', 'mine')
  git(mine, 'config', 'core.autocrlf', 'false')
  // A setting some people have: it moves every branch a rebase passes, the run's own too.
  git(mine, 'config', 'rebase.updateRefs', 'true')
  git(mine, 'remote', 'add', 'origin', join(root, 'github.git'))
  writeFileSync(join(mine, 'page.html'), PAGE)
  writeFileSync(join(mine, 'about.html'), '<h1>About</h1>\n')
  writeFileSync(join(mine, 'next-env.d.ts'), 'first\n')
  git(mine, 'add', '-A')
  git(mine, 'commit', '-q', '-m', 'init')
  git(mine, 'push', '-q', '-u', 'origin', 'main')
  const made = await createWorktree(mine, RUN)
  wt = made.path
  github = 'OPEN'
  created = []
  state = { version: 1, runId: RUN, agent: 'codex', model: null, branch: BRANCH, worktree: wt, baseSha: made.baseSha, surfaces: [] } as unknown as RunState
  await keep('page.html', 'Hello', 'Welcome')
  await send()
}, 60_000)
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))

describe('changes kept after a squash merge', { timeout: 60_000 }, () => {
  it('sends only those, on a branch from the newest main, and leaves the run and the person’s files as they were', async () => {
    squashMerge(BRANCH)
    const tip = await keep('about.html', 'About', 'Who we are', 'About')
    // The dev server rewrote a tracked file, and the person is in the middle of something.
    writeFileSync(join(wt, 'next-env.d.ts'), 'generated\n')
    writeFileSync(join(mine, 'page.html'), 'half done')
    const myHead = git(mine, 'rev-parse', 'HEAD')
    const pr = await send()
    expect(pr).toMatchObject({ number: 2, added: false, sha: tip })
    const { head, body, title } = created[1]!
    expect(head).not.toBe(BRANCH)
    expect(commitsOf(head)).toEqual(['fix(ux): Who we are'])
    expect(git(mine, 'diff', '--name-only', 'origin/main', `origin/${head}`)).toBe('about.html')
    mergesCleanly(head)
    expect(title).toContain('About')
    expect(title).not.toContain('Home')
    expect(body).toContain('Carries on after https://github.com/a/b/pull/1.')
    expect(body).toContain('Step 2')
    expect(body).not.toContain('Step 1')
    // The commit it names is the one in the pull request.
    expect(body).toContain(git(mine, 'rev-parse', `origin/${head}`).slice(0, 9))
    expect(git(wt, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(BRANCH)
    expect(git(wt, 'rev-parse', BRANCH)).toBe(tip)
    expect(readFileSync(join(wt, 'next-env.d.ts'), 'utf8')).toBe('generated\n')
    expect(git(mine, 'rev-parse', 'HEAD')).toBe(myHead)
    expect(readFileSync(join(mine, 'page.html'), 'utf8')).toBe('half done')
    expect(git(mine, 'stash', 'list')).toBe('')
  })

  it('takes a later change of the line that was merged', async () => {
    squashMerge(BRANCH)
    await keep('page.html', 'Welcome', 'Good morning')
    await send()
    const { head } = created[1]!
    expect(commitsOf(head)).toEqual(['fix(ux): Good morning'])
    mergesCleanly(head)
  })

  it('says it in plain words when main changed the same line since, and sends nothing', async () => {
    squashMerge(BRANCH)
    writeFileSync(join(mine, 'page.html'), readFileSync(join(mine, 'page.html'), 'utf8').replace('Welcome', 'Hi there'))
    git(mine, 'commit', '-q', '-am', 'mine')
    git(mine, 'push', '-q', 'origin', 'main')
    const tip = await keep('page.html', 'Welcome', 'Good morning')
    writeFileSync(join(wt, 'next-env.d.ts'), 'generated\n')
    await expect(send()).rejects.toThrow(/page\.html.*Nothing was sent.*still on the branch mushi-ux\//s)
    expect(created).toHaveLength(1)
    expect(onGitHub()).toEqual(['main', BRANCH])
    expect(git(wt, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(BRANCH)
    expect(git(wt, 'rev-parse', BRANCH)).toBe(tip)
    expect(git(wt, 'status', '--porcelain')).toBe('M next-env.d.ts')
  })

  it('goes on with the second one: adds to it while it is open, and never brings merged commits back', async () => {
    squashMerge(BRANCH)
    await keep('about.html', 'About', 'Who we are')
    await send()
    const second = created[1]!.head
    github = 'OPEN'
    await keep('page.html', 'Old', 'New')
    expect(await send()).toMatchObject({ number: 2 })
    expect(created).toHaveLength(2)
    expect(commitsOf(second)).toEqual(['fix(ux): New', 'fix(ux): Who we are'])
    // Closed without a merge: a new one with what is not in main yet.
    github = 'CLOSED'
    await keep('page.html', 'three', '3')
    expect(await send()).toMatchObject({ number: 3 })
    expect(commitsOf(created[2]!.head)).toEqual(['fix(ux): 3', 'fix(ux): New', 'fix(ux): Who we are'])
    squashMerge(created[2]!.head)
    await keep('page.html', '3', 'III')
    await send()
    expect(commitsOf(created[3]!.head)).toEqual(['fix(ux): III'])
  })

  it('asks for no pull request when main has the same change already', async () => {
    squashMerge(BRANCH)
    writeFileSync(join(mine, 'about.html'), '<h1>Who we are</h1>\n')
    git(mine, 'commit', '-q', '-am', 'mine')
    git(mine, 'push', '-q', 'origin', 'main')
    const tip = await keep('about.html', 'About', 'Who we are')
    expect(await send()).toMatchObject({ number: 1, sha: tip })
    expect(created).toHaveLength(1)
  })

  it('never works in the person’s checkout when the run’s folder is only a leftover', async () => {
    squashMerge(BRANCH)
    await keep('about.html', 'About', 'Who we are')
    git(mine, 'worktree', 'remove', '--force', wt)
    mkdirSync(wt, { recursive: true })
    git(mine, 'checkout', '-q', BRANCH)
    const before = git(mine, 'rev-parse', 'HEAD')
    await expect(send()).rejects.toThrow(/folder of this run.*still on the branch/s)
    expect(git(mine, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(BRANCH)
    expect(git(mine, 'rev-parse', 'HEAD')).toBe(before)
    expect(created).toHaveLength(1)
  })
})
