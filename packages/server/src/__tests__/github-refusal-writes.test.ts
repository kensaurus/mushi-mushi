/**
 * FILE: github-refusal-writes.test.ts
 * PURPOSE: The callers that read GitHub's answer themselves keep its reason:
 *          an Actions variable write (_shared/github-actions-secrets.ts) and
 *          the App token (_shared/github.ts), plus the two copies of the fix
 *          error texts for refusals that are no missing permission.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as gh from './__stubs__/github-answers.ts'

const env: Record<string, string> = { MUSHI_GITHUB_MAX_RETRIES: '0' }
vi.hoisted(() => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
})

import { putRepoVariable, writeActionsVariable } from '../../supabase/functions/_shared/github-actions-secrets.ts'
import { githubRefusalOf, isPermissionRefusal } from '../../supabase/functions/_shared/github-refusal.ts'
import { mintInstallationToken } from '../../supabase/functions/_shared/github.ts'
import { humanizeFixError } from '../../supabase/functions/_shared/humanize-error.ts'

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (n: string) => env[n] } }
  const pair = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair
  const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64')
  env.GITHUB_APP_ID = '123'
  env.GITHUB_APP_PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----\n${der.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----`
})
afterEach(() => vi.unstubAllGlobals())

const answer = (a: gh.Answer) => vi.stubGlobal('fetch', vi.fn(async () => gh.response(a)))
const NO_VARIABLES: gh.Answer = { ...gh.NO_ACTIONS_WRITE, headers: { 'x-accepted-github-permissions': 'actions_variables=write' } }

describe('writing an Actions variable', () => {
  it('tells a missing permission from a limit', async () => {
    answer(NO_VARIABLES)
    const missing = githubRefusalOf(await putRepoVariable('acme', 'app', 'X', '1', 't').catch((e: unknown) => e))
    expect(missing && isPermissionRefusal(missing)).toBe(true)
    expect(await writeActionsVariable('acme', 'app', 'X', '1', 't')).toMatchObject({ ok: false, status: 403, why: { code: 'GITHUB_PERMISSION_MISSING' } })

    answer(gh.SECONDARY_LIMIT)
    expect(githubRefusalOf(await putRepoVariable('acme', 'app', 'X', '1', 't').catch((e: unknown) => e))?.code).toBe('GITHUB_RATE_LIMITED')
    expect(await writeActionsVariable('acme', 'app', 'X', '1', 't')).toMatchObject({ ok: false, status: 403, why: { code: 'GITHUB_RATE_LIMITED' } })
  })
})

describe('permissions GitHub does not tell apart', () => {
  it.each([
    ['contents=write; contents=write,workflows=write', /Give it both/],
    ['contents=write; pull_requests=write; workflows=write', /Give it all of them/],
  ])('%s', (header, words) => {
    const a = { ...gh.NO_ACTIONS_WRITE, headers: { 'x-accepted-github-permissions': header } }
    expect(githubRefusalOf(gh.refusedCall(a))?.message).toMatch(words)
  })
})

describe('the App token', () => {
  it('a suspended installation is named; the error text stays as it was', async () => {
    answer(gh.SUSPENDED)
    const err = await mintInstallationToken(7).catch((e: unknown) => e)
    expect((err as Error).message).toBe('installation token mint failed: 403')
    expect(githubRefusalOf(err)?.code).toBe('GITHUB_APP_SUSPENDED')
  })

  it('an installation that is gone asks for a new connection, not for a repo', async () => {
    answer(gh.NOT_FOUND)
    expect(githubRefusalOf(await mintInstallationToken(8).catch((e: unknown) => e))).toMatchObject({ code: 'GITHUB_ACCESS_ENDED', status: 409, message: expect.stringMatching(/no longer installed/) })
  })

  it("a refusal of the server's own App key is nobody's connection", async () => {
    answer(gh.BAD_CREDENTIALS)
    expect(githubRefusalOf(await mintInstallationToken(9).catch((e: unknown) => e))).toBeNull()
  })

  it('a token GitHub took back is not handed out again', async () => {
    let minted = 0
    vi.stubGlobal('fetch', vi.fn(async () => gh.response({ status: 201, body: { token: `ghs_n${++minted}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() } })))
    expect(await mintInstallationToken(10)).toBe('ghs_n1')
    expect(await mintInstallationToken(10)).toBe('ghs_n1')
    expect(githubRefusalOf(gh.refusedCall(gh.BAD_CREDENTIALS, 'git/refs', 'POST', 'ghs_n1'))).toBeNull()
    const github = globalThis.fetch
    answer(gh.BAD_GATEWAY)
    await expect(mintInstallationToken(10)).rejects.toThrow('502')
    vi.stubGlobal('fetch', github)
    expect(await mintInstallationToken(10)).toBe('ghs_n2')
    expect(await mintInstallationToken(10)).toBe('ghs_n2')
  })
})

describe('a stored fix error', () => {
  it.each([
    [gh.BAD_CREDENTIALS, 'GitHub did not accept the access this time.'],
    [gh.SUSPENDED, 'The GitHub App is suspended for this repo.'],
    [gh.ARCHIVED, 'This repo is archived on GitHub, so nobody can change it.'],
    [gh.WORKFLOW_REFUSED_BY_NAME, 'Mushi Mushi may not change workflow files in this repo.'],
    [gh.TOO_MANY, 'GitHub rate-limited your token.'],
    [gh.NO_CONTENTS_OR_WORKFLOWS, "Mushi Mushi doesn't have write access to the repo."],
  ])('%#: names the reason', (a, title) => {
    expect(humanizeFixError(gh.refusedCall(a).message)?.title).toBe(title)
    // The fix worker files a GitHub limit under the AI provider's; the text decides here.
    if (a === gh.TOO_MANY) expect(humanizeFixError(gh.refusedCall(a).message, { category: 'llm_rate_limit' })?.title).toBe(title)
  })
})
