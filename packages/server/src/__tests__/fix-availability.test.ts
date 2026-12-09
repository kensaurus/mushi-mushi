/**
 * J5 (user-walk 2026-12-06): one rule for "a fix still runs when someone presses Fix it", shared by
 * Home's Needs you, the setup gap and Spend credits (who-fixes).
 */
import { describe, expect, it } from 'vitest'
import { fixerRunsOnRequest, projectCursorKeyWorking, readFixerOnRequest, workingFixAgent } from '../../supabase/functions/_shared/fix-availability.ts'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const P = '2000000b-0000-4000-8000-000000000000'

describe('fixerRunsOnRequest', () => {
  it("Mushi Mushi's fixer or GitHub's agent runs on request with a repo and fixes allowed", () => {
    expect(fixerRunsOnRequest({ autofix_mode: 'on_request', autofix_agent: 'claude_code' }, true)).toBe(true)
    expect(fixerRunsOnRequest({ autofix_mode: 'confident', autofix_agent: 'github_cloud_agent' }, true)).toBe(true)
    // An unset agent is Mushi Mushi's own fixer; legacy names map to it.
    expect(fixerRunsOnRequest({ autofix_mode: 'on_request' }, true)).toBe(true)
    expect(fixerRunsOnRequest({ autofix_mode: 'on_request', autofix_agent: 'rest_fix_worker' }, true)).toBe(true)
  })

  it('needs a key-free agent, a repo, and fixes not limited to diagnosis', () => {
    expect(fixerRunsOnRequest({ autofix_mode: 'on_request', autofix_agent: 'cursor_cloud' }, true)).toBe(false)
    expect(fixerRunsOnRequest({ autofix_mode: 'on_request', autofix_agent: 'claude_code' }, false)).toBe(false)
    expect(fixerRunsOnRequest({ autofix_mode: 'diagnose_only', autofix_agent: 'claude_code' }, true)).toBe(false)
    // Before the mode column: autofix_enabled false is diagnose-only.
    expect(fixerRunsOnRequest({ autofix_enabled: false, autofix_agent: 'claude_code' }, true)).toBe(false)
    expect(fixerRunsOnRequest({ autofix_enabled: true, autofix_agent: 'claude_code' }, true)).toBe(true)
  })
})

describe('readFixerOnRequest', () => {
  it('reads the settings and the repo (project_repos or the legacy URL)', async () => {
    const withRepo = makeFakeDb({
      project_settings: [{ project_id: P, autofix_mode: 'on_request', autofix_enabled: true, autofix_agent: 'claude_code', github_repo_url: null }],
      project_repos: [{ project_id: P, repo_url: 'https://github.com/example/app' }],
    })
    expect(await readFixerOnRequest(withRepo as never, P)).toBe(true)
    const legacyUrl = makeFakeDb({
      project_settings: [{ project_id: P, autofix_mode: 'on_request', autofix_enabled: true, autofix_agent: 'claude_code', github_repo_url: 'https://github.com/example/app' }],
      project_repos: [],
    })
    expect(await readFixerOnRequest(legacyUrl as never, P)).toBe(true)
    const noRepo = makeFakeDb({ project_settings: [{ project_id: P, autofix_mode: 'on_request', autofix_agent: 'claude_code' }], project_repos: [] })
    expect(await readFixerOnRequest(noRepo as never, P)).toBe(false)
  })

  // F1 (user-walk 2026-12-06): Home said "No Cursor key can start fixes" right after Cursor fixed a
  // report on the app's own verified key (AI keys, not set to start fixes on its own).
  it('a Cursor agent with an active key that serves the app runs on request; an exhausted or other key does not', async () => {
    const settings = [{ project_id: P, autofix_mode: 'on_request', autofix_enabled: true, autofix_agent: 'cursor_cloud', github_repo_url: null }]
    const repos = [{ project_id: P, repo_url: 'https://github.com/example/app' }]
    const projects = [{ id: P, organization_id: 'org-1', owner_id: 'owner-1' }]
    const own = makeFakeDb({ project_settings: settings, project_repos: repos, projects, byok_keys: [{ provider_slug: 'cursor', project_id: P, organization_id: null, owner_user_id: null, status: 'active', exhausted_until: null, spend_down_enabled: false }] })
    expect(await readFixerOnRequest(own as never, P)).toBe(true)
    const team = makeFakeDb({ project_settings: settings, project_repos: repos, projects, byok_keys: [{ provider_slug: 'cursor', project_id: null, organization_id: 'org-1', owner_user_id: null, status: 'active', exhausted_until: null }] })
    expect(await readFixerOnRequest(team as never, P)).toBe(true)
    const other = makeFakeDb({ project_settings: settings, project_repos: repos, projects, byok_keys: [{ provider_slug: 'cursor', project_id: 'another-app', organization_id: null, owner_user_id: null, status: 'active', exhausted_until: null }] })
    expect(await readFixerOnRequest(other as never, P)).toBe(false)
    const exhausted = makeFakeDb({ project_settings: settings, project_repos: repos, projects, byok_keys: [{ provider_slug: 'cursor', project_id: P, organization_id: null, owner_user_id: null, status: 'active', exhausted_until: '2999-01-01T00:00:00Z' }] })
    expect(await readFixerOnRequest(exhausted as never, P)).toBe(false)
    expect(fixerRunsOnRequest({ autofix_mode: 'on_request', autofix_agent: 'cursor_cloud' }, true, true)).toBe(true)
    // The same rule Connections uses: Cursor chosen, and this app's key tests Working.
    const now = Date.parse('2026-12-01T12:00:00Z')
    const key = { project_id: P, status: 'active', test_status: 'ok', exhausted_until: null }
    expect(projectCursorKeyWorking([key], P, now)).toBe(true)
    expect(workingFixAgent({ workerOnline: false, workingProbeKinds: [], autofixAgent: 'cursor_cloud', projectCursorKeyWorking: true }).ready).toBe(true)
    expect(fixerRunsOnRequest({ autofix_mode: 'on_request', autofix_agent: 'cursor_cloud' }, true, false, true)).toBe(true)
    // A serving team key is the same availability fact. The repo and diagnose-only apply only to starting a fix.
    const serves = { workerOnline: false, workingProbeKinds: [] as const, projectCursorKeyWorking: false, cursorKeyServes: true }
    expect(workingFixAgent({ ...serves, autofixAgent: 'cursor_cloud' }).ready).toBe(true)
    expect(fixerRunsOnRequest({ autofix_mode: 'on_request', autofix_agent: 'cursor_cloud' }, false, serves)).toBe(false)
    expect(fixerRunsOnRequest({ autofix_mode: 'diagnose_only', autofix_agent: 'cursor_cloud' }, true, serves)).toBe(false)
    expect(fixerRunsOnRequest({ autofix_mode: 'on_request', autofix_agent: 'cursor_cloud' }, true, serves)).toBe(true)
    expect(fixerRunsOnRequest({ autofix_mode: 'on_request', autofix_agent: 'cursor_cloud' }, true, { workerOnline: true, workingProbeKinds: [], projectCursorKeyWorking: false, cursorKeyServes: false })).toBe(true)
  })

  it('a local worker is available with no Cursor key, the same check Connections uses', async () => {
    const settings = [{ project_id: P, autofix_mode: 'on_request', autofix_enabled: true, autofix_agent: 'cursor_cloud', github_repo_url: null }]
    const repos = [{ project_id: P, repo_url: 'https://github.com/example/app' }]
    const projects = [{ id: P, organization_id: null, owner_id: 'owner-1' }]
    const db = makeFakeDb({
      project_settings: settings,
      project_repos: repos,
      projects,
      byok_keys: [],
      work_lanes: [{ project_id: P, host_id: 'h1' }],
      work_hosts: [{ id: 'h1', last_heartbeat_at: new Date().toISOString(), revoked_at: null }],
    })
    expect(await readFixerOnRequest(db as never, P)).toBe(true)
  })

  it('a failed read is unknown (undefined), never a guess', async () => {
    const failing = makeFakeDb({ project_settings: [], project_repos: [] }, { failRead: (t) => (t === 'project_repos' ? 'timeout' : null) })
    expect(await readFixerOnRequest(failing as never, P)).toBeUndefined()
  })
})
