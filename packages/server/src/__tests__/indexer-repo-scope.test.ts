/**
 * FILE: indexer-repo-scope.test.ts
 * PURPOSE: webhooks-github-indexer matched fix_attempts by branch name,
 *          commit SHA or head ref with no project filter. All GitHub App
 *          installations share one webhook secret, so a check_run, PR or push
 *          on a same-named branch in another installed repo updated another
 *          tenant's attempt and emitted fix_events under its project_id.
 *          Lookups are now scoped to the projects bound to the delivery's
 *          repository (repo-projects.ts), or to the push's routed project.
 *
 *          index.ts imports Deno globals, so its wiring is asserted at the
 *          source level; the resolver itself runs for real on a fake client.
 *          A hosted-gateway "Project not specified." on one of those reads
 *          stays on the transient path (503, no Sentry).
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createFakeDb, findQueries } from './__stubs__/fake-query-recorder.ts'
import type { FakeResolver } from './__stubs__/fake-query-recorder.ts'

/** The four-read path: repo_binding_candidates is not deployed yet (PGRST202). */
const legacyDb = (resolve: FakeResolver) =>
  createFakeDb((q) =>
    q.op === 'rpc' && q.table === 'repo_binding_candidates'
      ? { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }
      : resolve(q),
  )
import { isRepoUrl, projectIdsForRepo, RepoLookupError } from '../../supabase/functions/webhooks-github-indexer/repo-projects.ts'
import { isTransientDbConnectionError } from '../../supabase/functions/_shared/error-codes.ts'

describe('isRepoUrl', () => {
  it('matches the repository case-insensitively, with or without .git or a trailing slash', () => {
    expect(isRepoUrl('https://github.com/Acme/app', 'acme/app')).toBe(true)
    expect(isRepoUrl('https://github.com/acme/app.git', 'acme/app')).toBe(true)
    expect(isRepoUrl('https://www.github.com/acme/app/', 'acme/app')).toBe(true)
  })

  it('rejects a longer name with the same prefix and a different owner', () => {
    expect(isRepoUrl('https://github.com/acme/app-two', 'acme/app')).toBe(false)
    expect(isRepoUrl('https://github.com/evil/app', 'acme/app')).toBe(false)
    expect(isRepoUrl(null, 'acme/app')).toBe(false)
  })
})

describe('projectIdsForRepo', () => {
  it('collects projects bound through project_repos, either settings column or their organization default', async () => {
    const { db, queries } = legacyDb((q) => {
      if (q.table === 'project_repos') {
        return { data: [
          { project_id: 'p-repos', repo_url: 'https://github.com/acme/app' },
          { project_id: 'p-other', repo_url: 'https://github.com/acme/app-two' },
        ] }
      }
      if (q.table === 'organization_integration_settings') {
        return { data: [
          { organization_id: 'org-1', github_repo_url: 'https://github.com/acme/app' },
          { organization_id: 'org-2', github_repo_url: 'https://github.com/acme/app-two' },
        ] }
      }
      if (q.table === 'projects') return { data: [{ id: 'p-org' }] }
      const column = String(q.filters.find((f) => f.method === 'ilike')?.args[0])
      if (column === 'github_repo_url') return { data: [{ project_id: 'p-settings', github_repo_url: 'https://github.com/Acme/App.git' }] }
      return { data: [{ project_id: 'p-repos', codebase_repo_url: 'https://github.com/acme/app' }] }
    })
    const ids = await projectIdsForRepo(db, 'acme/app')
    expect(ids.sort()).toEqual(['p-org', 'p-repos', 'p-settings'])
    // Only the organization whose default is this exact repo.
    const orgLookup = findQueries(queries, 'projects')[0]
    expect(orgLookup?.filters).toContainEqual({ method: 'in', args: ['organization_id', ['org-1']] })
  })

  describe('one repo_binding_candidates call (2026-11-29: four ILIKE reads per delivery)', () => {
    const withRpc = (rpc: (fn: string, args: Record<string, unknown>) => unknown) => {
      const base = createFakeDb((q) => (q.table === 'projects' ? { data: [{ id: 'p-org' }] } : { data: [] }))
      const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = []
      const db = Object.assign(base.db as object, {
        rpc: (fn: string, args: Record<string, unknown>) => (rpcCalls.push({ fn, args }), Promise.resolve(rpc(fn, args))),
      })
      return { db, queries: base.queries, rpcCalls }
    }

    it('keeps exact matches only, expands an org default, and makes no binding reads', async () => {
      const { db, queries, rpcCalls } = withRpc(() => ({ data: [
        { source: 'project_repos.repo_url', project_id: 'p-repos', organization_id: null, url: 'https://github.com/acme/app' },
        { source: 'project_repos.repo_url', project_id: 'p-other', organization_id: null, url: 'https://github.com/acme/app-two' },
        { source: 'project_settings.github_repo_url', project_id: 'p-settings', organization_id: null, url: 'https://github.com/Acme/App.git' },
        { source: 'organization_integration_settings.github_repo_url', project_id: null, organization_id: 'org-1', url: 'https://github.com/acme/app' },
        { source: 'organization_integration_settings.github_repo_url', project_id: null, organization_id: 'org-2', url: 'https://github.com/acme/app-two' },
      ], error: null }))
      const ids = await projectIdsForRepo(db as never, 'acme/app')
      expect(ids.sort()).toEqual(['p-org', 'p-repos', 'p-settings'])
      expect(rpcCalls).toEqual([{ fn: 'repo_binding_candidates', args: { p_pattern: '%github.com/acme/app%' } }])
      // Then whether the organization's projects have a repository of their own.
      expect(queries.map((q) => q.table)).toEqual(['projects', 'project_repos', 'project_settings'])
      expect(findQueries(queries, 'projects')[0]?.filters).toContainEqual({ method: 'in', args: ['organization_id', ['org-1']] })
    })

    it('passes the escaped pattern, and falls back to the four reads while the function is missing', async () => {
      const missing = withRpc(() => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }))
      await projectIdsForRepo(missing.db as never, 'acme/my_app')
      expect(missing.rpcCalls[0]?.args).toEqual({ p_pattern: '%github.com/acme/my\\_app%' })
      expect(new Set(missing.queries.map((q) => q.table))).toEqual(new Set(['project_repos', 'project_settings', 'organization_integration_settings']))
    })

    it('retries a statement timeout once, then throws so GitHub redelivers', async () => {
      const timeout = { message: 'canceling statement due to statement timeout', code: '57014' }
      let n = 0
      const flaky = withRpc(() => (++n === 1 ? { data: null, error: timeout } : { data: [{ project_id: 'p1', organization_id: null, url: 'https://github.com/acme/app' }], error: null }))
      expect(await projectIdsForRepo(flaky.db as never, 'acme/app')).toEqual(['p1'])
      expect(flaky.rpcCalls).toHaveLength(2)
      const stalled = withRpc(() => ({ data: null, error: timeout }))
      await expect(projectIdsForRepo(stalled.db as never, 'acme/app')).rejects.toBeInstanceOf(RepoLookupError)
      expect(stalled.rpcCalls).toHaveLength(2)
    })
  })

  it('an app with a repository of its own does not inherit the organization default', async () => {
    const orgDefault = [{ organization_id: 'org-1', github_repo_url: 'https://github.com/acme/app' }]
    const { db } = legacyDb((q) => {
      const binding = q.filters.some((f) => f.method === 'ilike')
      if (q.table === 'organization_integration_settings') return { data: orgDefault }
      if (q.table === 'projects') return { data: ['p-none', 'p-repos', 'p-github', 'p-codebase', 'p-blank'].map((id) => ({ id })) }
      if (binding) return { data: [] }
      if (q.table === 'project_repos') return { data: [{ project_id: 'p-repos', repo_url: 'https://github.com/acme/other' }] }
      return { data: [
        { project_id: 'p-none', github_repo_url: null, codebase_repo_url: null },
        { project_id: 'p-github', github_repo_url: 'https://github.com/acme/other', codebase_repo_url: null },
        { project_id: 'p-codebase', github_repo_url: null, codebase_repo_url: 'https://github.com/acme/other' },
        { project_id: 'p-blank', github_repo_url: ' ', codebase_repo_url: null },
      ] }
    })
    expect((await projectIdsForRepo(db, 'acme/app')).sort()).toEqual(['p-blank', 'p-none'])
  })

  it('a failed read of their own repositories fails the delivery, so GitHub redelivers it', async () => {
    const { db } = legacyDb((q) => {
      if (q.table === 'organization_integration_settings') return { data: [{ organization_id: 'org-1', github_repo_url: 'https://github.com/acme/app' }] }
      if (q.table === 'projects') return { data: [{ id: 'p1' }] }
      if (q.table === 'project_repos' && !q.filters.some((f) => f.method === 'ilike')) return { data: null, error: { message: 'boom' } }
      return { data: [] }
    })
    await expect(projectIdsForRepo(db, 'acme/app')).rejects.toThrow(/project_repos lookup failed: boom/)
  })

  it('escapes LIKE wildcards in the repository name', async () => {
    const { db, queries } = legacyDb(() => ({ data: [] }))
    await projectIdsForRepo(db, 'acme/my_app')
    const patterns = findQueries(queries, 'project_repos').flatMap((q) =>
      q.filters.filter((f) => f.method === 'ilike').map((f) => f.args[1]),
    )
    expect(patterns).toEqual(['%github.com/acme/my\\_app%'])
  })

  it('returns no projects for a payload without a repository', async () => {
    const { db, queries } = legacyDb(() => ({ data: [] }))
    expect(await projectIdsForRepo(db, undefined)).toEqual([])
    expect(queries).toHaveLength(0)
  })

  it('throws on a read error so GitHub redelivers', async () => {
    const { db, queries } = legacyDb(() => ({ data: null, error: { message: 'boom' } }))
    await expect(projectIdsForRepo(db, 'acme/app')).rejects.toThrow(/boom/)
  })

  it('a gateway "Project not specified" on github_repo_url is the transient class the route answers 503 for', async () => {
    const gateway = { message: 'Project not specified.', code: 'PGRST' }
    const { db } = legacyDb((q) => {
      const column = String(q.filters.find((f) => f.method === 'ilike')?.args[0])
      if (q.table === 'project_settings' && column === 'github_repo_url') return { data: null, error: gateway }
      return { data: [] }
    })
    const err = await projectIdsForRepo(db, 'acme/app').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(RepoLookupError)
    expect((err as Error).message).toBe('project_settings.github_repo_url lookup failed: Project not specified.')
    expect(isTransientDbConnectionError((err as RepoLookupError).dbError)).toBe(true)
  })

  it('retries a lookup once on a statement timeout, then reports a second one (MUSHI-MUSHI-SERVER-2X)', async () => {
    const timeout = { message: 'canceling statement due to statement timeout', code: '57014' }
    let repoCalls = 0
    const { db } = legacyDb((q) => {
      if (q.table !== 'project_repos') return { data: [] }
      repoCalls++
      return repoCalls === 1 ? { data: null, error: timeout } : { data: [{ project_id: 'p-repos', repo_url: 'https://github.com/acme/app' }] }
    })
    expect(await projectIdsForRepo(db, 'acme/app')).toEqual(['p-repos'])
    expect(repoCalls).toBe(2)

    const stalled = legacyDb((q) => (q.table === 'project_repos' ? { data: null, error: timeout } : { data: [] }))
    await expect(projectIdsForRepo(stalled.db, 'acme/app')).rejects.toThrow(/project_repos\.repo_url lookup failed: canceling statement/)
    expect(findQueries(stalled.queries, 'project_repos')).toHaveLength(2)
  })

  it('retries a gateway HTML page twice and keeps the page out of the message (MUSHI-9d390abc)', async () => {
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void) => { queueMicrotask(run); return 0 }) as never)
    const gatewayHtml = {
      message: '<!DOCTYPE html><html><head><title>supabase.co | 502: Bad gateway</title></head><body>cloudflare</body></html>',
      code: '502',
    }
    let repoCalls = 0
    const { db } = legacyDb((q) => {
      if (q.table !== 'project_repos') return { data: [] }
      repoCalls++
      return repoCalls === 1
        ? { data: null, error: gatewayHtml }
        : { data: [{ project_id: 'p-repos', repo_url: 'https://github.com/acme/app' }] }
    })
    expect(await projectIdsForRepo(db, 'acme/app')).toEqual(['p-repos'])
    expect(repoCalls).toBe(2)

    const stalled = legacyDb((q) => (q.table === 'project_repos' ? { data: null, error: gatewayHtml } : { data: [] }))
    const err = await projectIdsForRepo(stalled.db, 'acme/app').catch((e: unknown) => e)
    vi.restoreAllMocks()
    expect(findQueries(stalled.queries, 'project_repos')).toHaveLength(3)
    expect((err as Error).message).toBe(
      'project_repos.repo_url lookup failed: [upstream gateway error] supabase.co | 502: Bad gateway',
    )
    expect((err as Error).message).not.toContain('<!DOCTYPE')
    // The untouched PostgREST error still rides along, so the route answers 503.
    expect(isTransientDbConnectionError((err as RepoLookupError).dbError)).toBe(true)
  })

  it('does not retry other read errors', async () => {
    const { db, queries } = legacyDb(() => ({ data: null, error: { message: 'boom', code: '42703' } }))
    await expect(projectIdsForRepo(db, 'acme/app')).rejects.toThrow(/boom/)
    expect(findQueries(queries, 'project_repos')).toHaveLength(1)
  })

  it('keeps the PostgREST error on the throw, so the route can classify it (MUSHI-MUSHI-SERVER-2S)', async () => {
    const pooler = { message: 'upstream connect error ... delayed connect error: 111', code: null }
    const { db } = legacyDb(() => ({ data: null, error: pooler }))
    const err = await projectIdsForRepo(db, 'acme/app').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(RepoLookupError)
    expect((err as RepoLookupError).dbError).toBe(pooler)
    expect((err as Error).message).toMatch(/lookup failed: upstream connect error/)
  })
})

describe('webhooks-github-indexer wiring', () => {
  const src = readFileSync(resolve(__dirname, '../../supabase/functions/webhooks-github-indexer/index.ts'), 'utf8')
  const fn = (name: string) => src.split(`async function ${name}(`)[1]?.split('\nasync function ')[0] ?? ''

  it('check_run only matches attempts of the repository\'s projects', () => {
    const body = fn('handleCheckRun')
    expect(body).toMatch(/projectIdsForRepo\(db, payload\.repository\?\.full_name, foreign\)/)
    // The stored head-check columns ride along so an unchanged rollup writes nothing (2026-11-29).
    expect(body).toMatch(/\.from\('fix_attempts'\)\.select\('id, project_id(?:, check_run_status, check_run_conclusion, ci_infra)?'\)\.in\('project_id', projectIds\)/)
    expect(body).toMatch(/applyHeadCheckRollup\(db as unknown as HeadCheckDb, \[attempt\.id\], 'one'/)
  })

  it('the cloud-agent head-ref fallback is scoped on both queries', () => {
    const body = fn('matchCloudAttemptByHeadRef')
    expect(body.match(/\.in\('project_id', projectIds\)/g)).toHaveLength(2)
    expect(fn('handlePullRequestState')).toMatch(/matchCloudAttemptByHeadRef\(db, headRef, repoProjectIds\)/)
  })

  it('a transient repo-binding lookup answers 503 with a warn; other errors still reach Sentry', () => {
    const onError = src.split('app.onError(')[1]?.split('\n});')[0] ?? ''
    expect(src).toMatch(/isOutage = .*err instanceof RepoLookupError && isTransientDbConnectionError\(err\.dbError\)/)
    expect(onError).toMatch(/if \(isOutage\(err\)\)/)
    expect(onError).toMatch(/log\.warn\(/)
    expect(onError).toMatch(/, 503\)/)
    expect(onError).toMatch(/return sentryHonoErrorHandler\(err, c\)/)
    expect(src).toMatch(/logDbFailure\(log, 'push: project_repos lookup failed', projectErr,/)
  })

  it('which repository a delivery is about is settled before any handler, and every lookup by name leaves the others out (ADR 0165)', () => {
    const body = src.split('async function handleVerifiedDelivery(')[1] ?? ''
    expect(body.indexOf('settleRepository(')).toBeGreaterThan(0)
    expect(body.indexOf('settleRepository(')).toBeLessThan(body.indexOf("event === 'pull_request'"))
    const calls = src.match(/projectIdsForRepo\([^)]*\)/g) ?? []
    expect(calls.length).toBeGreaterThan(5)
    expect(calls.filter((c) => !c.includes('foreign'))).toEqual([])
  })

  it('push commit events stay inside the routed project', () => {
    expect(fn('emitCommitEventsForPush')).toMatch(/\.eq\('project_id', projectId\)\s*\.eq\('branch', branch\)/)
    expect(src).toMatch(/emitCommitEventsForPush\(\s*db,\s*projectId,/)
  })
})
