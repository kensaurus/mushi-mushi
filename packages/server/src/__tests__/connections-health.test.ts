/**
 * FILE: connections-health.test.ts
 * PURPOSE: Connections for every app (owner, 2026-12-01): one line per
 *          connection, a problem counts only when something set up is broken,
 *          "not set up" never counts, and a broken GitHub is offered "Use the
 *          same GitHub access as <app>" only from an app the person manages.
 */

import { describe, expect, it } from 'vitest'
import { buildConnections, fixAgentStatusNeedsCursorKey, shareSourceOrder, type ConnectionsInput } from '../../supabase/functions/_shared/connections-health.ts'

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
    const one = { projects: [{ id: A, name: 'Alpha', canManage: true }], settings: [{ project_id: A, autofix_enabled: true }] }
    expect(buildConnections(input(one)).apps[0]!.fixAgent.state).toBe('problem')
    expect(buildConnections(input({ ...one, workersOnline: new Set([A]) })).apps[0]!.fixAgent.state).toBe('ok')
    const probe = { project_id: A, kind: 'cursor_cloud', last_status: 'ok', last_at: '2026-12-01T10:00:00Z', ok_count: 1, total_count: 1 }
    expect(buildConnections(input({ ...one, health: [probe] })).apps[0]!.fixAgent).toMatchObject({ state: 'ok', reason: 'Cursor can fix bugs.' })
  })

  // mushi-report: 5a140227-63e2-4b38-97de-e777efac8531
  it('Cursor chosen with this app\'s Working Cursor key is a fix agent, so Connections and the attention count stay quiet', () => {
    const projects = [{ id: A, name: 'lazycow-studio', canManage: true }]
    const health = [{ project_id: A, kind: 'github', last_status: 'ok', last_at: '2026-12-01T11:00:00Z', ok_count: 1, total_count: 1 }]
    const settings = [{ project_id: A, autofix_enabled: true, autofix_agent: 'cursor_cloud' }]
    const workingKey = { project_id: A, status: 'active', test_status: 'ok', exhausted_until: null }
    const r = buildConnections(input({ projects, health, settings, cursorKeys: [workingKey] }))
    expect(r.apps[0]!.fixAgent).toMatchObject({ state: 'ok', reason: 'Cursor can fix bugs.', fix: null })
    // Home's header pill is this count: 0 hides "1 app needs attention".
    expect(r.needsAttention).toBe(0)
    // An untested key keeps the warning. The latest check has to be OK.
    const unchecked = buildConnections(input({ projects, health, settings, cursorKeys: [{ project_id: A, status: 'active', test_status: null }] }))
    expect(unchecked.apps[0]!.fixAgent).toMatchObject({ state: 'problem', reason: 'Auto-fix is on, but no fix agent works.' })
    expect(unchecked.needsAttention).toBe(1)
    const otherApp = buildConnections(input({ projects, health, settings, cursorKeys: [{ ...workingKey, project_id: B }] }))
    expect(otherApp.apps[0]!.fixAgent.state).toBe('problem')
    expect(otherApp.needsAttention).toBe(1)
    const disabled = buildConnections(input({ projects, health, settings, cursorKeys: [{ ...workingKey, status: 'disabled' }] }))
    expect(disabled.apps[0]!.fixAgent.state).toBe('problem')
  })

  it('keeps Auto-fix is off when Cursor is selected and this app\'s key tests Working', () => {
    const projects = [{ id: A, name: 'Alpha', canManage: true }]
    const settings = [{ project_id: A, autofix_enabled: false, autofix_agent: 'cursor_cloud' }]
    const workingKey = { project_id: A, status: 'active', test_status: 'ok', exhausted_until: null }
    const r = buildConnections(input({ projects, settings, cursorKeys: [workingKey], health: [] }))
    expect(r.apps[0]!.fixAgent).toMatchObject({ state: 'off', reason: 'Auto-fix is off.', fix: null })
    expect(r.needsAttention).toBe(0)
  })

  it('a serving team key is a fix agent, the same fact Home counts', () => {
    const projects = [{ id: A, name: 'Alpha', canManage: true, organizationId: 'org-1', ownerId: 'owner-1' }]
    const settings = [{ project_id: A, autofix_enabled: true, autofix_agent: 'cursor_cloud' }]
    const health = [{ project_id: A, kind: 'github', last_status: 'ok', last_at: '2026-12-01T11:00:00Z', ok_count: 1, total_count: 1 }]
    const teamKey = { project_id: null, organization_id: 'org-1', owner_user_id: null, status: 'active', test_status: 'ok', exhausted_until: null }
    const r = buildConnections(input({ projects, health, settings, cursorKeys: [teamKey] }))
    expect(r.apps[0]!.fixAgent).toMatchObject({ state: 'ok', reason: 'Cursor can fix bugs.' })
    expect(r.needsAttention).toBe(0)
  })

  it('a failed Cursor key read marks only that app\'s key-dependent fix agent unknown', () => {
    const projects = [
      { id: A, name: 'Alpha', canManage: true },
      { id: B, name: 'Beta', canManage: true, organizationId: 'org-1', ownerId: null },
    ]
    const settings = [
      { project_id: A, autofix_enabled: true, autofix_agent: 'cursor_cloud' },
      { project_id: B, autofix_enabled: true, autofix_agent: 'cursor_cloud' },
    ]
    const health = [
      { project_id: A, kind: 'github', last_status: 'ok', last_at: '2026-12-01T11:00:00Z', ok_count: 1, total_count: 1 },
      { project_id: B, kind: 'github', last_status: 'ok', last_at: '2026-12-01T11:00:00Z', ok_count: 1, total_count: 1 },
    ]
    const repos = [
      { project_id: A, repo_url: 'https://github.com/acme/alpha', is_primary: true, github_app_installation_id: 5 },
      { project_id: B, repo_url: 'https://github.com/acme/beta', is_primary: true, github_app_installation_id: 6 },
    ]
    const r = buildConnections(input({
      projects,
      settings,
      health,
      repos,
      cursorKeysUnknown: new Set([A]),
      cursorKeys: [{ project_id: B, status: 'active', test_status: 'ok', exhausted_until: null }],
    }))
    expect(r.apps.find((a) => a.projectId === A)!.fixAgent).toMatchObject({ state: 'unknown', reason: 'Not checked: Mushi could not read the Cursor key.' })
    const withWorker = buildConnections(input({
      projects, settings, health, repos,
      cursorKeysUnknown: new Set([A]),
      workersOnline: new Set([A]),
      cursorKeys: [{ project_id: B, status: 'active', test_status: 'ok', exhausted_until: null }],
    }))
    expect(withWorker.apps.find((a) => a.projectId === A)!.fixAgent).toMatchObject({
      state: 'unknown',
      reason: 'Your own worker is online. Not checked: Mushi could not read the Cursor key.',
    })
    expect(withWorker.apps.find((a) => a.projectId === A)!.needsAttention).toBe(false)
    expect(r.apps.find((a) => a.projectId === A)!.github.state).toBe('ok')
    expect(r.apps.find((a) => a.projectId === B)!.fixAgent.state).toBe('ok')
    expect(r.apps.find((a) => a.projectId === A)!.needsAttention).toBe(false)
  })

  it('an expired, cooling, or untested key keeps the warning, and so does a used-up key', () => {
    const projects = [{ id: A, name: 'Alpha', canManage: true, organizationId: 'org-1', ownerId: 'owner-1' }]
    const settings = [{ project_id: A, autofix_enabled: true, autofix_agent: 'cursor_cloud' }]
    const health = [{ project_id: A, kind: 'github', last_status: 'ok', last_at: '2026-12-01T11:00:00Z', ok_count: 1, total_count: 1 }]
    const base = { project_id: A, status: 'active', test_status: 'ok', exhausted_until: null, organization_id: null, owner_user_id: null }
    const expired = buildConnections(input({ projects, health, settings, cursorKeys: [{ ...base, expires_at: '2020-01-01T00:00:00Z', cooldown_until: null }] }))
    expect(expired.apps[0]!.fixAgent).toMatchObject({ state: 'problem', reason: 'Auto-fix is on, but no fix agent works.' })
    expect(expired.needsAttention).toBe(1)
    const expiredUnchecked = buildConnections(input({ projects, health, settings, cursorKeys: [{ ...base, test_status: null, expires_at: '2020-01-01T00:00:00Z' }] }))
    expect(expiredUnchecked.apps[0]!.fixAgent.state).toBe('problem')
    expect(expiredUnchecked.needsAttention).toBe(1)
    const cooling = buildConnections(input({ projects, health, settings, cursorKeys: [{ ...base, cooldown_until: '2999-01-01T00:00:00Z', expires_at: null }] }))
    expect(cooling.apps[0]!.fixAgent).toMatchObject({ state: 'problem', reason: 'Auto-fix is on, but no fix agent works.' })
    expect(cooling.needsAttention).toBe(1)
    const coolingUnchecked = buildConnections(input({ projects, health, settings, cursorKeys: [{ ...base, test_status: null, cooldown_until: '2999-01-01T00:00:00Z' }] }))
    expect(coolingUnchecked.apps[0]!.fixAgent.state).toBe('problem')
    const usedUp = buildConnections(input({ projects, health, settings, cursorKeys: [{ ...base, exhausted_until: '2999-01-01T00:00:00Z' }] }))
    expect(usedUp.apps[0]!.fixAgent.state).toBe('problem')
    expect(usedUp.needsAttention).toBe(1)
    const teamExpired = buildConnections(input({
      projects, health, settings,
      cursorKeys: [{ project_id: null, organization_id: 'org-1', owner_user_id: null, status: 'active', test_status: 'ok', expires_at: '2020-01-01T00:00:00Z', cooldown_until: null }],
    }))
    expect(teamExpired.apps[0]!.fixAgent.state).toBe('problem')
    expect(teamExpired.needsAttention).toBe(1)
  })

  it('a failed worker or health read is unknown, and a Cursor key still answers', () => {
    const projects = [{ id: A, name: 'Alpha', canManage: true }]
    const settings = [{ project_id: A, autofix_enabled: true, autofix_agent: 'cursor_cloud' }]
    const health = [{ project_id: A, kind: 'github', last_status: 'ok', last_at: '2026-12-01T11:00:00Z', ok_count: 1, total_count: 1 }]
    const noKey = buildConnections(input({ projects, health, settings, workersUnknown: true }))
    expect(noKey.apps[0]!.fixAgent).toMatchObject({ state: 'problem', reason: 'Auto-fix is on, but no fix agent is set up.' })
    expect(noKey.needsAttention).toBe(1)
    const key = { project_id: A, status: 'active', test_status: 'ok', exhausted_until: null, cooldown_until: null, expires_at: null }
    const withKey = buildConnections(input({ projects, health, settings, workersUnknown: true, cursorKeys: [key] }))
    expect(withKey.apps[0]!.fixAgent).toMatchObject({ state: 'ok', reason: 'Cursor can fix bugs.' })
    const healthDown = buildConnections(input({
      projects,
      settings,
      health: [],
      healthUnknown: true,
      cursorKeys: [key],
      repos: [{ project_id: A, repo_url: 'https://github.com/acme/alpha', is_primary: true, github_app_installation_id: 5 }],
    }))
    expect(healthDown.apps[0]!.github).toMatchObject({ state: 'unknown', reason: 'Not checked: Mushi could not check GitHub for acme/alpha.' })
    expect(healthDown.apps[0]!.fixAgent).toMatchObject({ state: 'ok', reason: 'Cursor can fix bugs.' })
    expect(healthDown.needsAttention).toBe(0)
    const healthDownNoKey = buildConnections(input({ projects, settings, health: [], healthUnknown: true }))
    expect(healthDownNoKey.apps[0]!.fixAgent).toMatchObject({ state: 'problem', reason: 'Auto-fix is on, but no fix agent is set up.' })
    expect(healthDownNoKey.needsAttention).toBe(1)
  })

  it('a failed host lookup does not clear a missing Cursor key on either app', () => {
    const projects = [
      { id: A, name: 'Alpha', canManage: true },
      { id: B, name: 'Beta', canManage: true },
    ]
    const settings = [
      { project_id: A, autofix_enabled: true, autofix_agent: 'cursor_cloud' },
      { project_id: B, autofix_enabled: true, autofix_agent: 'cursor_cloud' },
    ]
    const health = [
      { project_id: A, kind: 'github', last_status: 'ok', last_at: '2026-12-01T11:00:00Z', ok_count: 1, total_count: 1 },
      { project_id: B, kind: 'github', last_status: 'ok', last_at: '2026-12-01T11:00:00Z', ok_count: 1, total_count: 1 },
    ]
    const r = buildConnections(input({ projects, settings, health, workersUnknown: new Set([A]), workersOnline: new Set() }))
    expect(r.apps.find((a) => a.projectId === A)!.fixAgent).toMatchObject({ state: 'problem', reason: 'Auto-fix is on, but no fix agent is set up.' })
    expect(r.apps.find((a) => a.projectId === B)!.fixAgent.state).toBe('problem')
    expect(r.needsAttention).toBe(2)
    const withKey = buildConnections(input({
      projects, settings, health, workersUnknown: new Set([A]),
      cursorKeys: [{ project_id: A, status: 'active', test_status: 'ok', exhausted_until: null }],
    }))
    expect(withKey.apps.find((a) => a.projectId === A)!.fixAgent).toMatchObject({ state: 'ok', reason: 'Cursor can fix bugs.' })
    expect(withKey.apps.find((a) => a.projectId === B)!.fixAgent.state).toBe('problem')
    expect(withKey.needsAttention).toBe(1)
  })

  it('a worker or another healthy agent does not clear a missing Cursor key', () => {
    const projects = [{ id: A, name: 'Alpha', canManage: true }]
    const settings = [{ project_id: A, autofix_enabled: true, autofix_agent: 'cursor_cloud' }]
    const health = [
      { project_id: A, kind: 'github', last_status: 'ok', last_at: '2026-12-01T11:00:00Z', ok_count: 1, total_count: 1 },
      { project_id: A, kind: 'claude_code_agent', last_status: 'ok', last_at: '2026-12-01T10:00:00Z', ok_count: 1, total_count: 1 },
    ]
    const r = buildConnections(input({ projects, health, settings, workersOnline: new Set([A]) }))
    expect(r.apps[0]!.fixAgent).toMatchObject({
      state: 'problem',
      reason: 'Your own worker is online. Claude Code can fix bugs. No Cursor key can start fixes.',
    })
    expect(r.needsAttention).toBe(1)
    const cursorProbe = buildConnections(input({
      projects,
      settings,
      health: [{ project_id: A, kind: 'cursor_cloud', last_status: 'ok', last_at: '2026-12-01T10:00:00Z', ok_count: 1, total_count: 1 }],
    }))
    expect(cursorProbe.apps[0]!.fixAgent).toMatchObject({ state: 'problem', reason: 'Auto-fix is on, but no fix agent works.' })
    const key = { project_id: A, status: 'active', test_status: 'ok', exhausted_until: null, cooldown_until: null, expires_at: null }
    const withKey = buildConnections(input({ projects, health, settings, workersOnline: new Set([A]), cursorKeys: [key] }))
    expect(withKey.apps[0]!.fixAgent).toMatchObject({ state: 'ok', reason: 'Cursor can fix bugs.' })
    expect(withKey.needsAttention).toBe(0)
  })

  it('Cursor still needs its key read when a worker or a probe is already healthy', () => {
    expect(fixAgentStatusNeedsCursorKey({ autofixEnabled: true, autofixAgent: 'cursor_cloud' })).toBe(true)
    expect(fixAgentStatusNeedsCursorKey({ autofixEnabled: false, autofixAgent: 'cursor_cloud' })).toBe(false)
    expect(fixAgentStatusNeedsCursorKey({ autofixEnabled: true, autofixAgent: 'claude_code' })).toBe(false)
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
