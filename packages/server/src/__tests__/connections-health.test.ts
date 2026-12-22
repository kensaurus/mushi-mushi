/**
 * FILE: connections-health.test.ts
 * PURPOSE: Connections for every app (owner, 2026-12-01): one line per
 *          connection, a problem counts only when something set up is broken,
 *          "not set up" never counts, and a broken GitHub is offered "Use the
 *          same GitHub access as <app>" only from an app the person manages.
 */

import { describe, expect, it } from 'vitest'
import { buildConnections, cursorKeyApps, shareSourceOrder, type ConnectionsInput } from '../../supabase/functions/_shared/connections-health.ts'

const A = 'aaaaaaaa-0000-4000-8000-000000000000'
const B = 'bbbbbbbb-0000-4000-8000-000000000000'
const now = new Date('2026-12-01T12:00:00Z')

function input(over: Partial<ConnectionsInput> = {}): ConnectionsInput {
  return {
    now,
    projects: [
      { id: A, name: 'Alpha', canManage: true },
      { id: B, name: 'Beta', canManage: true },
    ],
    settings: [],
    repos: [
      { project_id: A, repo_url: 'https://github.com/acme/alpha', is_primary: true, github_app_installation_id: 5 },
      { project_id: B, repo_url: 'https://github.com/acme/beta', is_primary: true, github_app_installation_id: null },
    ],
    health: [
      { project_id: A, kind: 'github', last_status: 'ok', last_at: '2026-12-01T11:00:00Z', ok_count: 1, total_count: 1 },
      { project_id: B, kind: 'github', last_status: 'down', last_at: '2026-12-01T11:00:00Z', ok_count: 0, total_count: 1 },
    ],
    workersOnline: new Set(),
    screensKeys: [],
    screensPrs: new Set(),
    lastCaptures: new Map(),
    ...over,
  }
}

describe('Connections', () => {
  it('counts an app with a broken GitHub, worst first, and offers the access of a working app on the same owner', () => {
    const r = buildConnections(input())
    expect(r.needsAttention).toBe(1)
    expect(r.apps[0]!.projectId).toBe(B)
    expect(r.apps[0]!.github).toMatchObject({ state: 'problem', fix: { kind: 'share_github', fromProjectId: A, label: 'Use the same GitHub access as Alpha' } })
    expect(r.apps[1]!.github.state).toBe('ok')
  })

  it('never offers another app it cannot manage, and gives a viewer no settings button', () => {
    const r = buildConnections(input({ projects: [{ id: A, name: 'Alpha', canManage: false }, { id: B, name: 'Beta', canManage: true }] }))
    expect(r.apps.find((a) => a.projectId === B)!.github.fix).toMatchObject({ kind: 'open', label: 'Reconnect GitHub' })
    const viewer = buildConnections(input({ projects: [{ id: B, name: 'Beta', canManage: false }] }))
    expect(viewer.apps[0]!.github.fix?.kind).toBe('open')
  })

  it('never counts what was never set up', () => {
    const r = buildConnections(input({ health: [{ project_id: A, kind: 'github', last_status: 'ok', last_at: null, ok_count: 1, total_count: 1 }], projects: [{ id: A, name: 'Alpha', canManage: true }] }))
    const a = r.apps[0]!
    expect(a.sentry.state).toBe('off')
    expect(a.fixAgent.state).toBe('off')
    expect(a.screens).toMatchObject({ state: 'off', fix: { kind: 'screens_setup' } })
    expect(r.needsAttention).toBe(0)
  })

  it('Screens: a workflow pull request with no key is a problem; a recent capture or an active key is fine', () => {
    const one = { projects: [{ id: A, name: 'Alpha', canManage: true }] }
    expect(buildConnections(input({ ...one, screensPrs: new Set([A]) })).apps[0]!.screens).toMatchObject({ state: 'problem', fix: { kind: 'screens_setup', label: 'Set it up for me' } })
    expect(buildConnections(input({ ...one, screensPrs: new Set([A]), screensKeys: [{ project_id: A, is_active: true }] })).apps[0]!.screens.state).toBe('ok')
    expect(buildConnections(input({ ...one, lastCaptures: new Map([[A, '2026-11-30T00:00:00Z']]) })).apps[0]!.screens.state).toBe('ok')
  })

  it('fix agent: auto-fix on with no working agent is a problem; an online worker or a working probe is fine', () => {
    const one = { projects: [{ id: A, name: 'Alpha', canManage: true }], settings: [{ project_id: A, autofix_enabled: true, autofix_agent: 'cursor_cloud' }] }
    expect(buildConnections(input(one)).apps[0]!.fixAgent).toMatchObject({ state: 'problem', reason: 'Auto-fix is on, but no fix agent is set up.' })
    expect(buildConnections(input({ ...one, workersOnline: new Set([A]) })).apps[0]!.fixAgent.state).toBe('ok')
    const probe = { project_id: A, kind: 'cursor_cloud', last_status: 'ok', last_at: '2026-12-01T10:00:00Z', ok_count: 1, total_count: 1 }
    expect(buildConnections(input({ ...one, health: [probe] })).apps[0]!.fixAgent).toMatchObject({ state: 'ok', reason: 'Cursor can fix bugs.' })
  })

  // Report 5a140227: the header said "1 app needs attention" for an app whose fixes Cursor wrote that day.
  it('fix agent: Cursor with a key a fix can start on is fine, and the app no longer counts', () => {
    const one = { projects: [{ id: A, name: 'Alpha', canManage: true }], settings: [{ project_id: A, autofix_enabled: true, autofix_mode: 'confident', autofix_agent: 'cursor_cloud' }] }
    expect(cursorKeyApps(input(one))).toEqual([{ projectId: A, repoUrl: 'https://github.com/acme/alpha' }])
    const starts = (v: boolean | undefined) => buildConnections(input({ ...one, cursorKeyStarts: new Map([[A, v]]) }))
    expect(starts(true).apps[0]!.fixAgent).toEqual({ state: 'ok', reason: 'Cursor can fix bugs.', fix: null })
    expect(starts(true).needsAttention).toBe(0)
    expect(starts(false).apps[0]!.fixAgent.state).toBe('problem')
    // A key that could not be read is neither: it never counts, and says so.
    expect(starts(undefined).apps[0]!.fixAgent).toMatchObject({ state: 'unknown', fix: null, readFailed: true })
    expect(starts(undefined).needsAttention).toBe(0)
  })

  it('fix agent: a failed check of Cursor itself outweighs the saved key; an answered app reads no key', () => {
    const one = { projects: [{ id: A, name: 'Alpha', canManage: true }], settings: [{ project_id: A, autofix_enabled: true, autofix_agent: 'cursor_cloud' }] }
    const down = { project_id: A, kind: 'cursor_cloud', last_status: 'down', last_at: '2026-12-01T10:00:00Z', ok_count: 0, total_count: 1 }
    expect(cursorKeyApps(input({ ...one, health: [down] }))).toEqual([])
    expect(buildConnections(input({ ...one, health: [down] })).apps[0]!.fixAgent).toMatchObject({ state: 'problem', reason: 'Auto-fix is on, but no fix agent works.' })
    expect(cursorKeyApps(input({ ...one, workersOnline: new Set([A]) }))).toEqual([])
    expect(cursorKeyApps(input({ ...one, repos: [] }))).toEqual([])
    expect(cursorKeyApps(input({ ...one, settings: [{ project_id: A, autofix_enabled: false, autofix_agent: 'cursor_cloud' }] }))).toEqual([])
  })

  it("fix agent: Mushi Mushi's fixer and GitHub's agent need no key, as Home says; without a repo nothing runs", () => {
    const of = (autofix_agent: string | null, over: Partial<ConnectionsInput> = {}) =>
      buildConnections(input({ projects: [{ id: A, name: 'Alpha', canManage: true }], settings: [{ project_id: A, autofix_enabled: true, autofix_agent }], ...over })).apps[0]!.fixAgent
    expect(of(null)).toMatchObject({ state: 'ok', reason: "Mushi Mushi's fixer can fix bugs." })
    expect(of('github_cloud_agent')).toMatchObject({ state: 'ok', reason: "GitHub's coding agent can fix bugs." })
    expect(of('claude_code', { repos: [] }).state).toBe('problem')
  })

  it('Sentry: refused credentials are a problem with a reconnect button', () => {
    const r = buildConnections(input({
      projects: [{ id: A, name: 'Alpha', canManage: true }],
      settings: [{ project_id: A, sentry_org_slug: 'acme', sentry_auth_token_ref: 'vault://x' }],
      health: [{ project_id: A, kind: 'sentry', last_status: 'down', last_at: '2026-12-01T10:00:00Z', ok_count: 0, total_count: 1 }],
    }))
    expect(r.apps[0]!.sentry).toMatchObject({ state: 'problem', fix: { kind: 'open', label: 'Reconnect Sentry' } })
  })
})

describe('share sources', () => {
  it('lists App installations before stored tokens, with each app repo owners', () => {
    const out = shareSourceOrder({
      projects: [{ id: A, name: 'Alpha' }, { id: B, name: null }],
      settings: [{ project_id: B, github_installation_token_ref: 'vault://mushi/integration/b/github/github_installation_token_ref' }],
      repos: [{ project_id: A, repo_url: 'https://github.com/Acme/alpha', github_app_installation_id: 9 }],
    })
    expect(out).toEqual([
      { projectId: A, name: 'Alpha', via: 'app', installationId: 9, repoOwners: ['acme'] },
      { projectId: B, name: 'another app', via: 'token', tokenRef: 'vault://mushi/integration/b/github/github_installation_token_ref', repoOwners: [] },
    ])
  })
})
