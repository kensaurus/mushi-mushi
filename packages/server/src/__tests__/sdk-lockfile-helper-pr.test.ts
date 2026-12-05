/**
 * FILE: sdk-lockfile-helper-pr.test.ts
 * PURPOSE: The console's "Add the lockfile workflow" (ADR 0108): one reviewed
 *          PR that adds the ADR 0019 workflow, never a push to the default
 *          branch, never a duplicate PR.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

// github-pr.ts reads Deno.env at load; every call here goes through injected deps.
vi.mock('../../supabase/functions/_shared/github-pr.ts', () => ({
  createPrFromFiles: vi.fn(),
  findOpenPrByHeadPrefix: vi.fn(),
  ghFetchOptional: vi.fn(),
  openPullRequestForBranch: vi.fn(),
}))
import {
  LOCKFILE_HELPER_BRANCH_PREFIX,
  LOCKFILE_HELPER_WORKFLOW_YAML,
  lockfileHelperPrBody,
  openLockfileHelperPr,
  type LockfileHelperDeps,
} from '../../supabase/functions/_shared/sdk-lockfile-helper-pr.ts'
import { GITHUB_JOB_PERMISSIONS } from '../../supabase/functions/_shared/github-job-scope.ts'

const ROOT = resolve(__dirname, '../../../..')

function deps(opts: { present?: boolean; openPr?: { url: string; number: number } | null }) {
  const created: Array<Record<string, unknown>> = []
  const d: LockfileHelperDeps = {
    hasLockfileHelper: vi.fn(async () => Boolean(opts.present)),
    findOpenPrByHeadPrefix: vi.fn(async () =>
      opts.openPr ? { ...opts.openPr, headRef: `${LOCKFILE_HELPER_BRANCH_PREFIX}-x`, nodeId: null } : null,
    ) as unknown as LockfileHelperDeps['findOpenPrByHeadPrefix'],
    createPrFromFiles: vi.fn(async (o: Record<string, unknown>) => {
      created.push(o)
      return { url: 'https://github.com/acme/app/pull/7', number: 7, branch: String(o.branch), commitSha: 'c' }
    }) as unknown as LockfileHelperDeps['createPrFromFiles'],
  }
  return { d, created }
}

const OPTS = { token: 't', owner: 'acme', repo: 'app', defaultBranch: 'main' }

describe('the workflow the PR adds', () => {
  it('equals docs/templates/mushi-sdk-lockfile.yml byte for byte', () => {
    const template = readFileSync(resolve(ROOT, 'docs/templates/mushi-sdk-lockfile.yml'), 'utf8').replace(/\r\n/g, '\n')
    expect(LOCKFILE_HELPER_WORKFLOW_YAML).toBe(template)
  })

  it('asks for Workflows: write only for this job', () => {
    expect(GITHUB_JOB_PERMISSIONS.sdk_lockfile_helper.permissions).toEqual({
      contents: 'write',
      pull_requests: 'write',
      workflows: 'write',
    })
    expect(GITHUB_JOB_PERMISSIONS.sdk_upgrade.permissions).not.toHaveProperty('workflows')
  })
})

describe('openLockfileHelperPr', () => {
  it('opens one PR on its own branch with the workflow file and a plain body', async () => {
    const { d, created } = deps({})
    const res = await openLockfileHelperPr(OPTS, d)
    expect(res).toEqual({ state: 'pr_opened', prUrl: 'https://github.com/acme/app/pull/7', prNumber: 7 })
    expect(created).toHaveLength(1)
    expect(String(created[0].branch)).toMatch(new RegExp(`^${LOCKFILE_HELPER_BRANCH_PREFIX}-`))
    expect(created[0].defaultBranch).toBe('main')
    expect(created[0].files).toEqual([
      { path: '.github/workflows/mushi-sdk-lockfile.yml', contents: LOCKFILE_HELPER_WORKFLOW_YAML, reason: 'add the SDK lockfile workflow' },
    ])
    expect(lockfileHelperPrBody()).toContain('unless the repository variable `LINUX_RUNNER` names your own runner')
    // A repo that runs CI on its own machines never falls back to a billed hosted runner once the variable is set.
    expect(LOCKFILE_HELPER_WORKFLOW_YAML).toContain("runs-on: ${{ vars.LINUX_RUNNER || 'ubuntu-latest' }}")
  })

  it('a repo that already has the workflow gets no PR', async () => {
    const { d, created } = deps({ present: true })
    expect(await openLockfileHelperPr(OPTS, d)).toEqual({ state: 'present' })
    expect(created).toHaveLength(0)
  })

  it('a second click reuses the open PR', async () => {
    const { d, created } = deps({ openPr: { url: 'https://github.com/acme/app/pull/5', number: 5 } })
    expect(await openLockfileHelperPr(OPTS, d)).toEqual({ state: 'pr_open', prUrl: 'https://github.com/acme/app/pull/5', prNumber: 5 })
    expect(created).toHaveLength(0)
  })
})
