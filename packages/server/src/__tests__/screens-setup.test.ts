/**
 * FILE: screens-setup.test.ts
 * PURPOSE: Screens' "Set it up for me" rules (owner, 2026-12-01: nobody
 *          copies a key). "Key set" is GitHub's secret checked against the key
 *          Mushi minted; a refusal names the GitHub permission and where to
 *          grant it; only an explicit read-only App permission refuses early.
 */

import { describe, expect, it } from 'vitest'
import {
  appMissingWrites,
  captureRunStatus,
  githubGrantUrl,
  githubRefusal,
  SCREENS_KEY_LABEL,
  SCREENS_KEY_SCOPES,
  screensKeyDone,
  screensKeyState,
  screensVariableState,
} from '../../supabase/functions/_shared/screens-setup.ts'

const P = '1a000000-0000-4000-8000-000000000000'

describe('the capture key', () => {
  it('is the narrowest key the capture upload accepts, never a ci-auto key the SDK sync revokes', () => {
    expect(SCREENS_KEY_SCOPES).toEqual(['mcp:write'])
    expect(SCREENS_KEY_LABEL.startsWith('ci-auto:')).toBe(false)
  })

  it('is set only when GitHub holds the key Mushi minted last, and it is still active', () => {
    const key = { created_at: '2026-12-01T10:00:00Z', is_active: true }
    expect(screensKeyState(null, key)).toBe('unknown')
    expect(screensKeyState({ present: false }, key)).toBe('missing')
    expect(screensKeyState({ present: true, updatedAt: '2026-12-01T10:00:05Z' }, key)).toBe('set')
    expect(screensKeyState({ present: true, updatedAt: '2026-12-01T09:00:00Z' }, key)).toBe('stale')
    expect(screensKeyState({ present: true, updatedAt: '2026-12-01T10:00:05Z' }, { ...key, is_active: false })).toBe('stale')
    // Added by hand before Mushi did it: Mushi cannot tell whether it works, but it is there.
    expect(screensKeyState({ present: true, updatedAt: '2026-11-01T00:00:00Z' }, null)).toBe('set_by_hand')
  })

  it('needs the variable to hold this app id', () => {
    expect(screensVariableState({ present: true, value: P.toUpperCase() }, P)).toBe('set')
    expect(screensVariableState({ present: true, value: 'another' }, P)).toBe('wrong')
    expect(screensVariableState({ present: false }, P)).toBe('missing')
    expect(screensVariableState(null, P)).toBe('unknown')
    expect(screensKeyDone('set', 'set')).toBe(true)
    expect(screensKeyDone('set', 'wrong')).toBe(false)
    expect(screensKeyDone('missing', 'set')).toBe(false)
  })
})

describe('GitHub permissions', () => {
  it('refuses early only on an explicit read-only permission; an absent one is left to GitHub', () => {
    expect(appMissingWrites(null, ['secrets', 'variables'])).toEqual([])
    expect(appMissingWrites({ secrets: 'read', contents: 'write' }, ['secrets', 'variables'])).toEqual(['secrets'])
    expect(appMissingWrites({ secrets: 'write', actions_variables: 'none' }, ['secrets', 'variables'])).toEqual(['variables'])
    expect(appMissingWrites({ secrets: 'write' }, ['secrets', 'variables'])).toEqual([])
  })

  it('names the missing permission and the page that grants it', () => {
    const app = githubRefusal('secrets', 403, { source: 'app', repo: 'acme/shop', installationId: 42, owner: 'acme', ownerIsOrg: true })
    expect(app).toMatchObject({ code: 'GITHUB_PERMISSION_MISSING', permission: 'Secrets: Read and write', fixUrl: 'https://github.com/organizations/acme/settings/installations/42' })
    expect(app.message).toContain('acme/shop')
    const token = githubRefusal('variables', 404, { source: 'token', repo: 'acme/shop' })
    expect(token.permission).toContain('repo scope')
    expect(token.fixUrl).toBe('https://github.com/settings/personal-access-tokens')
    expect(githubGrantUrl('app', { installationId: 7 })).toBe('https://github.com/settings/installations/7')
    // A GitHub failure is not a permission: a retry may fix it.
    expect(githubRefusal('secrets', 502, { source: 'app', repo: 'acme/shop' })).toMatchObject({ code: 'GITHUB_ERROR', permission: null, fixUrl: null })
  })
})

describe('the capture run', () => {
  it('reads GitHub status and conclusion as one word', () => {
    expect(captureRunStatus({ status: 'queued' })).toBe('queued')
    expect(captureRunStatus({ status: 'in_progress' })).toBe('running')
    expect(captureRunStatus({ status: 'completed', conclusion: 'success' })).toBe('succeeded')
    expect(captureRunStatus({ status: 'completed', conclusion: 'failure' })).toBe('failed')
    expect(captureRunStatus({ status: 'completed', conclusion: 'cancelled' })).toBe('cancelled')
  })
})
