/**
 * FILE: github-job-scope.test.ts
 * PURPOSE: Write-capable jobs mint GitHub App tokens limited to the one repo
 *          they act on and the permissions that job needs (ADR 0088):
 *            - the access_tokens POST carries `repositories` and `permissions`;
 *              an unscoped mint still sends no body;
 *            - optional permissions are asked for only when the installation
 *              grants them; a missing required one is refused by name;
 *            - tokens are cached per scope, never shared across scopes;
 *            - a scoped mint GitHub refuses (422) throws and never falls back
 *              to the stored token; with no installation the stored token is
 *              used as before;
 *            - the merge job asks for Workflows write.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const env: Record<string, string> = {}
;(globalThis as typeof globalThis & { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno ??= {
  env: { get: (key: string) => env[key] ?? process.env[key] },
}

const github = await import('../../supabase/functions/_shared/github.ts')
const scopes = await import('../../supabase/functions/_shared/github-job-scope.ts')
const { GithubAppScopeError, githubJobScope, GITHUB_JOB_PERMISSIONS } = scopes

const P = '5000000f-0000-4000-8000-0000000000aa'
const INSTALLATION = 77
const realFetch = globalThis.fetch

/** What the installation grants (GET /app/installations/{id}). */
let grants: Record<string, string>
/** Status of the next access_tokens answer. */
let mintStatus: number
let mints: Array<{ body: unknown }>
let grantReads: number

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair
  const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64')
  env.GITHUB_APP_ID = '123'
  env.GITHUB_APP_PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----\n${der.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----`
})

beforeEach(() => {
  github.clearInstallationTokenCache()
  grants = { contents: 'write', pull_requests: 'write', checks: 'read', metadata: 'read' }
  mintStatus = 201
  mints = []
  grantReads = 0
  globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url)
    if (/\/app\/installations\/\d+$/.test(u)) {
      grantReads++
      return new Response(JSON.stringify({ id: INSTALLATION, permissions: grants }), { status: 200 })
    }
    if (/\/app\/installations\/\d+\/access_tokens$/.test(u)) {
      expect(init?.method).toBe('POST')
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      mints.push({ body })
      if (mintStatus !== 201) {
        return new Response(JSON.stringify({ message: 'There is at least one repository that does not exist or is not accessible to the parent installation.' }), { status: mintStatus })
      }
      const n = mints.length
      return new Response(
        JSON.stringify({
          token: `ghs_${n}`,
          expires_at: new Date(Date.now() + 60 * 60_000).toISOString(),
          permissions: (body as { permissions?: Record<string, string> } | undefined)?.permissions ?? grants,
        }),
        { status: 201 },
      )
    }
    throw new Error(`unexpected fetch ${u}`)
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
})

describe('scoped installation tokens', () => {
  it('sends the repo and the job permissions in the access_tokens body', async () => {
    const token = await github.mintInstallationToken(INSTALLATION, githubJobScope('fix_worker', 'acme/app'))
    expect(token).toBe('ghs_1')
    expect(mints).toHaveLength(1)
    expect(mints[0]!.body).toEqual({
      repositories: ['app'],
      permissions: { contents: 'write', pull_requests: 'write' },
    })
  })

  it('keeps the unscoped mint as it was: no body, no installation read', async () => {
    await github.mintInstallationToken(INSTALLATION)
    expect(mints).toEqual([{ body: undefined }])
    expect(grantReads).toBe(0)
  })

  it('asks for optional permissions only when the installation grants them', async () => {
    grants = { ...grants, workflows: 'write', statuses: 'read' }
    await github.mintInstallationToken(INSTALLATION, githubJobScope('merge', 'acme/app'))
    expect(mints[0]!.body).toEqual({
      repositories: ['app'],
      permissions: { contents: 'write', pull_requests: 'write', checks: 'read', statuses: 'read', workflows: 'write' },
    })
  })

  it('leaves out optional permissions the installation lacks and keeps the required ones', async () => {
    // Workflows only readable, no Commit statuses at all.
    grants = { ...grants, workflows: 'read' }
    await github.mintInstallationToken(INSTALLATION, githubJobScope('merge', 'acme/app'))
    expect(mints[0]!.body).toEqual({
      repositories: ['app'],
      permissions: { contents: 'write', pull_requests: 'write', checks: 'read' },
    })
  })

  it('refuses by name a required permission the installation lacks, before asking GitHub for a token', async () => {
    // ci_cost_fix edits a workflow file: Workflows write is required.
    const err = await github.mintInstallationToken(INSTALLATION, githubJobScope('ci_cost_fix', 'acme/app')).catch((e) => e)
    expect(err).toBeInstanceOf(GithubAppScopeError)
    expect(err.message).toContain('Workflows: Read and write')
    expect(err.detail.missing).toEqual(['workflows:write'])
    expect(mints).toHaveLength(0)
  })
})

describe('the token cache is per scope', () => {
  it('never returns a scoped token for an unscoped request, or the reverse', async () => {
    const narrow = await github.mintInstallationToken(INSTALLATION, githubJobScope('pr_review', 'acme/app'))
    const broad = await github.mintInstallationToken(INSTALLATION)
    expect(narrow).not.toBe(broad)
    // Each is reused for its own scope only.
    expect(await github.mintInstallationToken(INSTALLATION, githubJobScope('pr_review', 'acme/app'))).toBe(narrow)
    expect(await github.mintInstallationToken(INSTALLATION)).toBe(broad)
    expect(mints).toHaveLength(2)
  })

  it('keeps tokens apart by repo and by job', async () => {
    const a = await github.mintInstallationToken(INSTALLATION, githubJobScope('merge', 'acme/app'))
    const b = await github.mintInstallationToken(INSTALLATION, githubJobScope('merge', 'acme/api'))
    const c = await github.mintInstallationToken(INSTALLATION, githubJobScope('pr_review', 'acme/app'))
    expect(new Set([a, b, c]).size).toBe(3)
    expect(mints).toHaveLength(3)
  })

  it('keys by sorted repos and permissions, not their order', () => {
    const k1 = github.installationTokenKey(1, { repositories: ['B', 'a'], permissions: { pull_requests: 'write', contents: 'read' } })
    const k2 = github.installationTokenKey(1, { repositories: ['a', 'b'], permissions: { contents: 'read', pull_requests: 'write' } })
    expect(k1).toBe(k2)
    expect(github.installationTokenKey(1)).toBe('1')
    expect(github.installationTokenKey(1, {})).toBe('1')
    expect(k1).not.toBe(github.installationTokenKey(1, { repositories: ['a', 'b'], permissions: { contents: 'write', pull_requests: 'write' } }))
  })
})

describe('resolveProjectGithubToken with a scope', () => {
  const db = () => makeFakeDb({ project_settings: [{ project_id: P, github_installation_token_ref: 'ghp_stored' }] })

  it('throws on a 422 from GitHub and does not return the stored token', async () => {
    // The installation grants every required permission, so the pre-check
    // passes; GitHub then refuses the repo itself.
    mintStatus = 422
    const err = await github
      .resolveProjectGithubToken(db() as never, P, INSTALLATION, { scope: githubJobScope('merge', 'acme/not-installed') })
      .catch((e) => e)
    expect(err).toBeInstanceOf(GithubAppScopeError)
    expect(err.detail.status).toBe(422)
    expect(err.message).toContain('not-installed')
    expect(mints).toHaveLength(1)
    expect(err).not.toBe('ghp_stored')
  })

  it('throws on a missing required permission and does not return the stored token', async () => {
    const err = await github
      .resolveProjectGithubToken(db() as never, P, INSTALLATION, { scope: githubJobScope('ci_cost_fix', 'acme/app') })
      .catch((e) => e)
    expect(err).toBeInstanceOf(GithubAppScopeError)
    expect(err.detail.missing).toEqual(['workflows:write'])
  })

  it('without a scope, a failed mint still falls through to the stored token (unchanged)', async () => {
    mintStatus = 502
    expect(await github.resolveProjectGithubToken(db() as never, P, INSTALLATION)).toBe('ghp_stored')
  })

  it('with no installation at all, uses the stored token (a PAT cannot be narrowed)', async () => {
    expect(await github.resolveProjectGithubToken(db() as never, P, null, { scope: githubJobScope('merge', 'acme/app') })).toBe('ghp_stored')
    expect(mints).toHaveLength(0)
  })

  it('returns the scoped App token when the mint succeeds', async () => {
    expect(await github.resolveProjectGithubToken(db() as never, P, INSTALLATION, { scope: githubJobScope('revert_pr', 'acme/app') })).toBe('ghs_1')
    expect(mints[0]!.body).toEqual({ repositories: ['app'], permissions: { pull_requests: 'write' } })
  })
})

describe('the job map', () => {
  it('merge (and the queue and verifier that merge) ask for Workflows write', () => {
    for (const job of ['merge', 'merge_queue', 'fix_verifier'] as const) {
      const scope = githubJobScope(job, 'acme/app')
      const all = { ...scope.permissions, ...scope.optionalPermissions }
      expect(all.workflows, job).toBe('write')
    }
    expect(GITHUB_JOB_PERMISSIONS.merge.permissions).toMatchObject({ contents: 'write', pull_requests: 'write', checks: 'read' })
    // A CI cost fix cannot work without it, so there it is required.
    expect(GITHUB_JOB_PERMISSIONS.ci_cost_fix.permissions.workflows).toBe('write')
  })

  it('names only the repo, without its owner', () => {
    expect(githubJobScope('sdk_upgrade', 'Acme/App').repositories).toEqual(['App'])
    expect(() => githubJobScope('merge', 'acme/app/extra')).toThrow()
  })

  it('never asks a read or review job for contents write', () => {
    expect(GITHUB_JOB_PERMISSIONS.read.permissions).toEqual({ contents: 'read', pull_requests: 'read' })
    expect(GITHUB_JOB_PERMISSIONS.pr_review.permissions).toEqual({ pull_requests: 'write' })
    expect(GITHUB_JOB_PERMISSIONS.revert_pr.permissions).toEqual({ pull_requests: 'write' })
  })
})
