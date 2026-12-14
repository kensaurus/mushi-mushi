/**
 * FILE: packages/server/src/__tests__/fix-retry-keeps-pr-work.test.ts
 * PURPOSE: A retry by the built-in fixer on a bug whose pull request is still
 *          open keeps what that pull request already holds (MB-007). Its
 *          commit's tree came from the base branch, so a file only the earlier
 *          attempt (or a person) had changed went back to the base.
 */
import { readFileSync } from 'node:fs'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/github.ts', () => ({ markPullRequestReady: vi.fn() }))

type GithubPr = typeof import('../../supabase/functions/_shared/github-pr.ts')
let gh: GithubPr

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  gh = await import('../../supabase/functions/_shared/github-pr.ts')
})
afterEach(() => vi.unstubAllGlobals())

type Files = Record<string, string>
const BRANCH = 'mushi/fix-0123ab'

/** A small git behind GitHub's API: `main` at base, and the bug's branch with an earlier attempt on it. */
function fakeGithub(opts: { branchHead?: string | null; prOpen?: boolean; fork?: boolean; pullsStatus?: number } = {}) {
  const commits = new Map<string, { files: Files; parents: string[] }>([
    ['base', { files: { 'a.ts': 'a0', 'b.ts': 'b0' }, parents: [] }],
    ['pr1', { files: { 'a.ts': 'a1', 'b.ts': 'b1', 'new.ts': 'n1' }, parents: ['base'] }],
    ['pr2', { files: { 'a.ts': 'a1', 'b.ts': 'person', 'new.ts': 'n1' }, parents: ['pr1'] }],
  ])
  const trees = new Map<string, Files>()
  let branch: string | null = opts.branchHead === undefined ? 'pr1' : opts.branchHead
  let pr = { state: opts.prOpen === false ? 'closed' : 'open', title: 'first title', body: 'Mushi report: r1\n\nFirst attempt.' }
  let n = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    const body = init.body ? JSON.parse(String(init.body)) : {}
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } })
    const pull = () => ({ number: 7, html_url: 'https://github.com/o/r/pull/7', ...pr, head: { ref: BRANCH, sha: branch, repo: { full_name: opts.fork ? 'x/r' : 'o/r' } } })
    if (url.includes('/pulls?')) return opts.pullsStatus ? json({ message: 'no' }, opts.pullsStatus) : json(pr.state === 'open' ? [pull()] : [])
    if (url.endsWith('/pulls/7')) {
      if (opts.pullsStatus) return json({ message: 'no' }, opts.pullsStatus)
      if (method === 'PATCH') pr = { ...pr, ...body }
      return json(pull())
    }
    if (url.includes('/git/ref/heads/')) return branch ? json({ object: { sha: branch } }) : json({ message: 'Not Found' }, 404)
    if (url.includes('/git/commits/')) return json({ tree: { sha: `tree:${url.split('/').pop()}` } })
    if (url.endsWith('/git/trees')) {
      const from = commits.get(String(body.base_tree).replace('tree:', ''))!
      const sha = `t${++n}`
      trees.set(sha, { ...from.files, ...Object.fromEntries(body.tree.map((f: { path: string; content: string }) => [f.path, f.content])) })
      return json({ sha })
    }
    if (url.endsWith('/git/commits')) {
      const sha = `c${++n}`
      commits.set(sha, { files: trees.get(body.tree)!, parents: body.parents })
      return json({ sha })
    }
    if (url.includes('/git/refs')) { branch = body.sha; return json({}) }
    return json({}, 200)
  }))
  return { tip: () => (branch ? commits.get(branch)! : null), branch: () => branch, pr: () => pr }
}

const commit = (over: Partial<Parameters<GithubPr['commitFixToBranch']>[0]> = {}) =>
  gh.commitFixToBranch({ token: 't', owner: 'o', repo: 'r', branch: BRANCH, baseSha: 'base', message: 'fix', files: [{ path: 'a.ts', contents: 'a2', reason: 'fix a' }], ...over })

describe('a retry on an open pull request', () => {
  it('keeps a file only the earlier attempt changed, and one it added', async () => {
    const g = fakeGithub()
    const head = await gh.readOpenPullHead('t', { owner: 'o', repo: 'r' }, 7)
    expect(head).toEqual({ open: true, headSha: 'pr1', headRef: BRANCH })
    await commit({ baseSha: 'pr1', continues: true })
    expect(g.tip()).toEqual({ files: { 'a.ts': 'a2', 'b.ts': 'b1', 'new.ts': 'n1' }, parents: ['pr1'] })
  })

  it('refuses, and pushes nothing, when the branch moved or went while the fix was written', async () => {
    const moved = fakeGithub({ branchHead: 'pr2' })
    await expect(commit({ baseSha: 'pr1', continues: true })).rejects.toThrow(/moved while Mushi Mushi was writing/)
    expect(moved.branch()).toBe('pr2')
    const gone = fakeGithub({ branchHead: null })
    await expect(commit({ baseSha: 'pr1', continues: true })).rejects.toThrow(/is gone/)
    expect(gone.branch()).toBeNull()
  })

  it('never resets a branch to the base while a pull request is open on it, whoever calls', async () => {
    const g = fakeGithub()
    await expect(commit()).rejects.toThrow(/open pull request #7/)
    expect(g.branch()).toBe('pr1')
    // Not readable is not "no pull request".
    const dark = fakeGithub({ pullsStatus: 403 })
    await expect(commit()).rejects.toThrow()
    expect(dark.branch()).toBe('pr1')
  })

  it('a branch left from a closed pull request starts again from the base, as before', async () => {
    const g = fakeGithub({ prOpen: false })
    expect(await gh.readOpenPullHead('t', { owner: 'o', repo: 'r' }, 7)).toEqual({ open: false })
    await commit()
    expect(g.tip()).toEqual({ files: { 'a.ts': 'a2', 'b.ts': 'b0' }, parents: ['pr1', 'base'] })
  })

  it('a pull request from a fork, or one GitHub will not show, stops the fix', async () => {
    fakeGithub({ fork: true })
    await expect(gh.readOpenPullHead('t', { owner: 'o', repo: 'r' }, 7)).rejects.toThrow(/fork/)
    fakeGithub({ pullsStatus: 403 })
    await expect(gh.readOpenPullHead('t', { owner: 'o', repo: 'r' }, 7)).rejects.toThrow()
  })

  it('adds to the description instead of replacing it', async () => {
    const g = fakeGithub()
    await gh.refreshOpenPullRequest('t', { owner: 'o', repo: 'r' }, 7, { append: '### Added by a Mushi Mushi retry\n\nSecond attempt.' })
    expect(g.pr()).toMatchObject({ title: 'first title', body: 'Mushi report: r1\n\nFirst attempt.\n\n### Added by a Mushi Mushi retry\n\nSecond attempt.' })
  })
})

describe('fix-worker', () => {
  const src = readFileSync(new URL('../../supabase/functions/fix-worker/index.ts', import.meta.url), 'utf8')
  it("reads the open pull request's head before any file is read, and commits as a continuation", () => {
    const head = src.indexOf('await readOpenPullHead(')
    expect(head).toBeGreaterThan(0)
    expect(head).toBeLessThan(src.indexOf('await assembleFullFileContext(db'))
    expect(src).toMatch(/continues: reuse !== null/)
  })

  it('shows the model the files the pull request already changes, read at its head', () => {
    expect(src).toContain("candidates = pinContextCandidate(candidates, path, 'the open pull request already changes it')")
    expect(src).toMatch(/const codeContext = reuse\s*\? `Pull request #\$\{reuse\.prNumber\} is open with an earlier try at this fix/)
  })
})
