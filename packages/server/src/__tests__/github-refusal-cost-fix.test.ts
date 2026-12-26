/**
 * FILE: github-refusal-cost-fix.test.ts
 * PURPOSE: What a CI cost fix says when GitHub refuses it. The real runner,
 *          bundle and createPrFromFiles run against a stubbed `fetch` that
 *          gives GitHub's own answers (status, headers and body), so the order
 *          of the calls and the encoded path count too. "Workflows permission
 *          missing" may only appear when GitHub's answers say so.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'
import * as gh from './__stubs__/github-answers.ts'

const fakeLog = vi.hoisted(() => {
  // github.ts reads Deno.env when it loads. No retries: a 429 answers at once.
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (n: string) => (n === 'MUSHI_GITHUB_MAX_RETRIES' ? '0' : undefined) } }
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = () => {}
  logger.child = () => logger
  return logger
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => null }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))

import { defaultCostFixDeps, runCiCostFixJob, type CostFixDeps } from '../../supabase/functions/_shared/ci-cost-fix-runner.ts'
import { runCiCostFixBundle } from '../../supabase/functions/_shared/ci-cost-fix-bundle.ts'

const P = '1000000a-0000-4000-8000-000000000000'
const JOB = '4000000a-0000-4000-8000-000000000000'
const BUNDLE = '5000000a-0000-4000-8000-000000000000'
const NOW = new Date('2026-12-25T12:00:00Z')
const WORKFLOW = 'name: CI\non:\n  pull_request:\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: pnpm test\n'

let db: FakeDb

function seed(bundle = false) {
  const job: Row = {
    id: JOB, project_id: P, requested_by: null, repo: 'acme/app', workflow_path: '.github/workflows/ci.yml', kind: 'skip_drafts',
    status: 'queued', bundle_id: bundle ? BUNDLE : null, evidence: 'x', month_saving_usd: null, summary: null, error_code: null, error: null,
    created_at: '2026-12-25T11:59:00Z', started_at: null, updated_at: '2026-12-25T11:59:00Z',
  }
  db = makeFakeDb({
    ci_cost_fix_jobs: [job],
    project_repos: [{ project_id: P, repo_url: 'https://github.com/acme/app', is_primary: true, default_branch: 'main', github_app_installation_id: 7 }],
    project_settings: [{ project_id: P, github_repo_url: null }],
    ci_jobs: [],
  })
}
const row = () => db.tables.ci_cost_fix_jobs[0] as Row

/** Which answer GitHub gives per step; a step not named works. */
interface Steps { base?: gh.Answer; branch?: gh.Answer; file?: gh.Answer; pull?: gh.Answer }

function stubGithub(steps: Steps) {
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    calls.push(`${method} ${url}`)
    const ok = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })
    if (method === 'GET' && (url.includes('/git/refs/heads/') || url.endsWith('/repos/acme/app'))) return steps.base ? gh.response(steps.base) : ok({ object: { sha: 'b'.repeat(40) }, default_branch: 'main' })
    if (url.endsWith('/git/refs')) return steps.branch ? gh.response(steps.branch) : ok({ ref: 'x' }, 201)
    if (url.includes('/contents/')) {
      if (method === 'GET') return ok({ type: 'file', encoding: 'base64', content: btoa(WORKFLOW), sha: 'f'.repeat(40) })
      return steps.file ? gh.response(steps.file) : ok({ commit: { sha: 'c'.repeat(40) } }, 201)
    }
    if (url.endsWith('/pulls')) return steps.pull ? gh.response(steps.pull) : ok({ number: 5, html_url: 'https://github.com/acme/app/pull/5' }, 201)
    return ok({})
  }))
  return calls
}

const deps = (over: Partial<CostFixDeps> = {}): CostFixDeps => ({
  ...defaultCostFixDeps, now: () => NOW, resolveToken: async () => 'gh-token', requiredChecks: async () => [], ...over,
})

afterEach(() => vi.unstubAllGlobals())

const CASES: Array<[string, Steps, string, RegExp]> = [
  ['the hourly limit is used up', { file: gh.PRIMARY_LIMIT }, 'GITHUB_RATE_LIMITED', /after 2026-12-25 12:30 UTC/],
  ['the secondary limit, with retry-after', { branch: gh.SECONDARY_LIMIT_WAIT }, 'GITHUB_RATE_LIMITED', /after 2026-12-25 12:02 UTC/],
  ['the secondary limit, with calls left and no time named', { file: gh.SECONDARY_LIMIT }, 'GITHUB_RATE_LIMITED', /few minutes/],
  ['the limit as a 429', { pull: gh.TOO_MANY }, 'GITHUB_RATE_LIMITED', /after 2026-12-25 12:30 UTC/],
  ['the repo is gone when Mushi Mushi reads its default branch', { base: gh.NOT_FOUND }, 'GITHUB_REPO_NOT_FOUND', /renamed, moved or deleted/],
  ['the repo is gone when the branch is made', { branch: gh.NOT_FOUND }, 'GITHUB_REPO_NOT_FOUND', /same answer for both/],
  ['the App was suspended with a token still in hand', { branch: gh.SUSPENDED }, 'GITHUB_APP_SUSPENDED', /suspended/],
  ['the App was suspended, in the other wording', { file: gh.SUSPENDED_BY_OWNER }, 'GITHUB_APP_SUSPENDED', /suspended/],
  ['the stored token has expired', { base: gh.BAD_CREDENTIALS }, 'GITHUB_ACCESS_ENDED', /has expired or was taken back.*Connect GitHub again/],
  ['the repo is archived', { branch: gh.ARCHIVED }, 'GITHUB_REPO_ARCHIVED', /archived/],
  ['no right to write, on the first write', { branch: gh.NO_CONTENTS_OR_WORKFLOWS }, 'GITHUB_PERMISSION_MISSING', /"Contents: Read and write" or "Workflows: Read and write".*does not say which/],
  ['no right to open pull requests', { pull: gh.NO_PULL_REQUESTS }, 'GITHUB_PERMISSION_MISSING', /"Pull requests: Read and write"/],
  ['GitHub names the workflows permission', { file: gh.WORKFLOW_REFUSED_BY_NAME }, 'GITHUB_WORKFLOWS_WRITE_MISSING', /Workflows: Read and write/],
  ['the branch was made, only the workflow file is refused', { file: gh.NO_CONTENTS_OR_WORKFLOWS }, 'GITHUB_WORKFLOWS_WRITE_MISSING', /Workflows: Read and write/],
  ['a classic token without the workflow scope', { file: gh.CLASSIC_TOKEN_404 }, 'GITHUB_WORKFLOWS_WRITE_MISSING', /workflow scope/],
  ['a 404 after the branch was made says nothing about the repo being gone', { pull: gh.NOT_FOUND }, 'GITHUB_REFUSED', /repository is there/],
  ['a refusal nobody can tell apart quotes GitHub', { branch: gh.IP_ALLOW_LIST }, 'GITHUB_REFUSED', /does not know this answer.*IP allow list/],
]

describe('a CI cost fix GitHub refuses', () => {
  it.each(CASES)('%s', async (_name, steps, code, words) => {
    seed()
    stubGithub(steps)
    expect(await runCiCostFixJob(db as never, JOB, deps())).toMatchObject({ ok: false, status: 'failed', code })
    expect(row()).toMatchObject({ status: 'failed', error_code: code })
    expect(String(row().error)).toMatch(words)
    expect(String(row().error)).not.toMatch(/→|https?:|\{/)
    if (code !== 'GITHUB_WORKFLOWS_WRITE_MISSING' && !words.source.includes('Workflows')) expect(String(row().error)).not.toMatch(/Workflows: Read and write/)

    seed(true)
    expect(await runCiCostFixBundle(db as never, BUNDLE, deps())).toMatchObject({ ok: false, status: 'failed', code })
    expect(row()).toMatchObject({ status: 'failed', error_code: code })
    expect(String(row().error)).toMatch(words)
  })

  it('a branch left by an earlier run proves nothing: both permissions are named', async () => {
    seed()
    stubGithub({ branch: gh.BRANCH_EXISTS, file: gh.NO_CONTENTS_OR_WORKFLOWS })
    expect(await runCiCostFixJob(db as never, JOB, deps())).toMatchObject({ code: 'GITHUB_PERMISSION_MISSING' })
    expect(String(row().error)).toMatch(/does not say which/)
  })

  it('names a suspended App when GitHub refuses the token itself', async () => {
    seed()
    const resolveToken = async () => { throw gh.refusedCall(gh.SUSPENDED, '../../../app/installations/7/access_tokens', 'POST') }
    expect(await runCiCostFixJob(db as never, JOB, deps({ resolveToken }))).toMatchObject({ code: 'GITHUB_APP_SUSPENDED' })
    expect(String(row().error)).toMatch(/Unsuspend it/)
  })

  it("an App token GitHub took back is not the person's to renew: they are told to try again", async () => {
    seed()
    stubGithub({ branch: gh.BAD_CREDENTIALS })
    expect(await runCiCostFixJob(db as never, JOB, deps({ resolveToken: async () => 'ghs_taken_back' }))).toMatchObject({ code: 'GITHUB_ERROR' })
    expect(String(row().error)).toMatch(/try again/i)
    expect(String(row().error)).not.toMatch(/Connect GitHub/)
  })

  it('GitHub failing is not a refusal', async () => {
    seed()
    stubGithub({ file: gh.BAD_GATEWAY })
    expect(await runCiCostFixJob(db as never, JOB, deps())).toMatchObject({ code: 'GITHUB_ERROR' })
  })
})
