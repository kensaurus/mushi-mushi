/**
 * FILE: sdk-upgrade-token.test.ts
 * PURPOSE: Every SDK upgrade step gets its token from the installation of the
 *          repo it touches. An App-only project used to open its PR, then get
 *          "GitHub not connected" from Check CI and the release sync.
 */

import { describe, expect, it, vi } from 'vitest'
import {
  sdkUpgradeGithubToken,
  sdkUpgradeNotConnectedMessage,
  upgradeRepoFullName,
  type SdkUpgradeTokenDeps,
} from '../../supabase/functions/_shared/sdk-upgrade-token.ts'

const db = {} as never

function deps(installations: Record<string, number>, primary: number | null, stored: string | null) {
  const calls: Array<number | null> = []
  const d: SdkUpgradeTokenDeps = {
    installationIdForRepo: vi.fn(async (_db, _pid, fullName?: string | null) =>
      fullName ? installations[fullName.toLowerCase()] ?? null : primary,
    ),
    resolveProjectGithubToken: vi.fn(async (_db, _pid, installationId: number | null) => {
      calls.push(installationId)
      return installationId ? `app-token-${installationId}` : stored
    }),
  }
  return { d, calls }
}

describe('upgradeRepoFullName', () => {
  it('reads owner/repo from a PR URL and from a repo URL', () => {
    expect(upgradeRepoFullName('https://github.com/acme/site/pull/202')).toBe('acme/site')
    expect(upgradeRepoFullName('https://github.com/acme/site')).toBe('acme/site')
    expect(upgradeRepoFullName(null)).toBeNull()
    expect(upgradeRepoFullName('not a url')).toBeNull()
  })
})

describe('sdkUpgradeGithubToken', () => {
  it('mints from the installation of the PR repo, with no stored token at all', async () => {
    const { d, calls } = deps({ 'acme/site': 41 }, null, null)
    const token = await sdkUpgradeGithubToken(db, 'p1', 'https://github.com/acme/site/pull/202', d)
    expect(token).toBe('app-token-41')
    expect(calls).toEqual([41])
  })

  it('falls back to the primary installation when the PR repo has no row of its own', async () => {
    const { d, calls } = deps({}, 7, null)
    expect(await sdkUpgradeGithubToken(db, 'p1', 'https://github.com/acme/other/pull/3', d)).toBe('app-token-7')
    expect(calls).toEqual([7])
  })

  it('uses the stored token when no installation exists', async () => {
    const { d, calls } = deps({}, null, 'stored-pat')
    expect(await sdkUpgradeGithubToken(db, 'p1', 'https://github.com/acme/site', d)).toBe('stored-pat')
    expect(calls).toEqual([null])
  })

  it('answers null when nothing reaches the repo', async () => {
    const { d } = deps({}, null, null)
    expect(await sdkUpgradeGithubToken(db, 'p1', null, d)).toBeNull()
  })
})

describe('sdkUpgradeNotConnectedMessage', () => {
  it('names the repo and the step to take', () => {
    const msg = sdkUpgradeNotConnectedMessage('https://github.com/acme/site/pull/202')
    expect(msg).toContain('acme/site')
    expect(msg).toContain('GitHub App')
  })

  it('says what to connect when the repo is unknown', () => {
    expect(sdkUpgradeNotConnectedMessage(null)).toContain('Connect a repo')
  })
})
