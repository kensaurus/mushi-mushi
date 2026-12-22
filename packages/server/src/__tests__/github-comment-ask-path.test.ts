/**
 * A permitted "/mushi change" comment, through the webhook's handler and the review-followup worker,
 * becomes one commit on the pull request's existing branch. GitHub and the worker kick are a fake
 * fetch. Cursor is the worker's createAgent. The admission the handler calls is the same transaction
 * the migration defines (lock, then the delivery row, then the ask); the migration text is checked here
 * and the behaviour runs on the in-memory tables.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const g = globalThis as { Deno?: { env: { get: (name: string) => string | undefined }; serve: (h: unknown) => void } }
  g.Deno ??= { env: { get: () => undefined }, serve: () => undefined }
})
const fakeLog = vi.hoisted(() => {
  const logger: Record<string, ReturnType<typeof vi.fn> | (() => unknown)> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = vi.fn()
  logger.child = () => logger
  return logger
})
const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ withSentry: (_n: string, h: unknown) => h }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/telemetry.ts', () => ({ startCronRun: async () => ({ finish: async () => undefined, fail: async () => undefined }) }))

import { makeFakeDb, type Row } from './__stubs__/fake-supabase.ts'
import { clearInstallationTokenCache } from '../../supabase/functions/_shared/github.ts'
import * as github from '../../supabase/functions/_shared/github.ts'
import * as payerDb from '../../supabase/functions/_shared/cursor-payer-db.ts'
import * as rollout from '../../supabase/functions/_shared/rollout.ts'
import { clearCursorModelCache } from '../../supabase/functions/_shared/review-followup-db.ts'
import { handleIssueCommentDelivery } from '../../supabase/functions/_shared/github-comment-ask-live.ts'
import { runReviewFollowups, type FollowupDeps } from '../../supabase/functions/review-followup/index.ts'
import type { IssueCommentPayload } from '../../supabase/functions/_shared/github-comment-ask.ts'

const NOW = new Date('2026-12-15T16:00:00Z')
const PROJECT = '67a6453c-375d-41d7-833a-b33471159442'
const OTHER = '11111111-1111-4111-8111-111111111111'
const FIX_ID = '89506af5-57fc-437b-b45b-04ca68abc549'
const REPORT = 'eb263195-1962-473a-803b-19bdfb5039af'
const REPO = 'https://github.com/kensaurus/mushi-mushi'
const PR_URL = `${REPO}/pull/1415`
const BRANCH = 'cursor/fix-eb263195'
const HEAD = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const COMMIT = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const MARKER = 'PIN_PLAYWRIGHT_ON_THIS_BRANCH'
const REQUEST = `${'Keep the existing branch. '.repeat(180)}${MARKER}`
const DELIVERY = 'delivery-1'

const tails = new Map<string, Promise<unknown>>()
function locked<T>(repo: string, fn: () => T): Promise<T> {
  const prev = tails.get(repo) ?? Promise.resolve()
  const run = prev.then(() => fn(), () => fn())
  tails.set(repo, run.then(() => undefined, () => undefined))
  return run
}

/** The migration's admit_github_comment_ask, on the fake tables: lock, then the row, then the ask. */
function admitOn(db: ReturnType<typeof makeFakeDb>, args: Record<string, unknown>, now: Date) {
  const repo = String(args.p_repo).toLowerCase()
  return locked(repo, () => {
    const claims = db.table('github_comment_asks')
    const asks = db.table('fix_change_requests')
    let row = claims.find((r) => r.delivery_id === args.p_delivery_id || r.comment_id === args.p_comment_id)
    if (!row) {
      row = {
        id: crypto.randomUUID(),
        delivery_id: args.p_delivery_id,
        comment_id: args.p_comment_id,
        project_id: args.p_project_id,
        repo,
        pr_url: String(args.p_pr_url).toLowerCase().replace(/\/+$/, ''),
        commenter_login: args.p_login,
        commenter_id: args.p_github_user_id,
        outcome: 'received',
        ask_id: null,
        admitted_at: null,
        created_at: now.toISOString(),
      }
      claims.push(row)
    }
    if (row.ask_id || row.outcome === 'queued') return { status: 'duplicate', ask_id: row.ask_id ?? null }
    if (row.outcome === 'refused') return { status: 'duplicate', ask_id: null }
    const since = now.getTime() - 3600_000
    const n = claims.filter((r) => r.repo === repo && r.outcome === 'queued' && Date.parse(String(r.admitted_at)) >= since).length
    if (n >= 5) {
      row.outcome = 'refused'
      row.reason = 'the hourly limit for this repository is reached'
      return { status: 'limited' }
    }
    const same = asks.find((a) => a.comment_id === args.p_comment_id)
    if (same) {
      row.outcome = 'queued'
      row.ask_id = same.id
      row.admitted_at = row.admitted_at ?? now.toISOString()
      return { status: 'duplicate', ask_id: same.id }
    }
    const pr = String(args.p_pr_url).toLowerCase().replace(/\/+$/, '')
    if (asks.some((a) => a.pr_url === pr && ['queued', 'dispatched', 'running'].includes(String(a.status)))) {
      row.outcome = 'refused'
      row.reason = 'changes are already being made'
      return { status: 'busy' }
    }
    const id = crypto.randomUUID()
    const reportIds = (args.p_report_ids as string[]) ?? []
    asks.push({
      id,
      project_id: args.p_project_id,
      fix_attempt_id: args.p_fix_id,
      fix_id: args.p_fix_id,
      report_id: reportIds[0] ?? null,
      report_count: reportIds.length,
      pr_url: pr,
      body: args.p_body,
      runner: 'cursor_cloud',
      status: 'queued',
      head_sha_before: args.p_head_sha,
      key_id: args.p_key_id,
      key_kind: args.p_key_kind,
      legacy_key_sha256: args.p_legacy_key_sha256 ?? null,
      source: 'github_comment',
      requested_by_login: args.p_login,
      requested_by_github_id: args.p_github_user_id,
      comment_id: args.p_comment_id,
      model: null,
      retried: false,
      cursor_agent_id: null,
      cursor_run_id: null,
      run_id: null,
      claimed_at: null,
      dispatched_at: null,
      created_at: new Date(now.getTime() - 60_000).toISOString(),
      updated_at: now.toISOString(),
      finished_at: null,
    })
    row.outcome = 'queued'
    row.ask_id = id
    row.admitted_at = now.toISOString()
    row.reason = null
    return { status: 'queued', ask_id: id }
  })
}

/** settle_github_comment_ask: a queued row with an ask is left alone. */
function settleOn(db: ReturnType<typeof makeFakeDb>, args: Record<string, unknown>) {
  const row = db.table('github_comment_asks').find((r) => r.delivery_id === args.p_delivery_id)
  if (!row) return null
  if (row.ask_id || row.outcome === 'queued') return null
  row.outcome = args.p_outcome
  row.reason = args.p_reason ?? null
  if (args.p_outcome === 'queued' && args.p_ask_id) row.ask_id = args.p_ask_id
  return null
}

const live = { sha: HEAD, open: true }
const fetched: string[] = []
const payers: unknown[] = []
let vaultSecret: string | null = null
let failSettings = false
let failRepos = false

function comment(over: Partial<IssueCommentPayload> = {}): IssueCommentPayload {
  return {
    action: 'created',
    issue: { number: 1415, pull_request: {} },
    comment: { id: 9001, body: `/mushi change ${REQUEST}`, user: { login: 'reviewer', id: 42, type: 'User' } },
    repository: { full_name: 'kensaurus/mushi-mushi', owner: { login: 'kensaurus', type: 'User' } },
    installation: { id: 777 },
    ...over,
  }
}

function database(extra: Record<string, Row[]> = {}) {
  const db = makeFakeDb({
    project_repos: [
      // The project that does not own the fix is first, so a limit(1) lookup would miss it.
      { project_id: OTHER, repo_url: REPO, github_app_installation_id: 777, is_primary: true },
      { project_id: PROJECT, repo_url: REPO, github_app_installation_id: 777, is_primary: true },
    ],
    projects: [{ id: PROJECT, organization_id: 'org-1' }, { id: OTHER, organization_id: 'org-1' }],
    organizations: [{ id: 'org-1', review_followup_enabled: false, review_followup_daily_limit: 30, review_followup_escalation_model: null }],
    project_settings: [{ project_id: PROJECT, autofix_enabled: true, cursor_default_model: 'grok-4.7', cursor_fallback_model: null, cursor_api_key_ref: 'vault://legacy-ref', github_installation_token_ref: 'stored-github-token' }],
    fix_attempts: [{
      id: FIX_ID, project_id: PROJECT, report_id: REPORT, agent: 'cursor_cloud', branch_name: BRANCH,
      pr_url: PR_URL, pr_number: 1415, pr_state: 'open', merged_at: null, repo_id: null,
      external_agent_ref: { key_id: 'key-main', key_source: 'pool' }, status: 'completed',
    }],
    reports: [{ id: REPORT, project_id: PROJECT, summary: 'The pin moved', component: 'tests', stage2_analysis: null }],
    fix_reviews: [],
    fix_events: [],
    fix_review_followups: [],
    fix_change_requests: [],
    fix_change_request_reports: [],
    github_comment_asks: [],
    ...extra,
  }, {
    autoId: true,
    uniqueIndexes: { github_comment_asks: [['delivery_id'], ['comment_id']] },
    failRead: (table) => ((failSettings && table === 'project_settings') || (failRepos && table === 'project_repos') ? { code: 'XX000', message: `${table} down` } : null),
    rpc: (fn, args) => {
      if (fn === 'admit_github_comment_ask') return admitOn(db, args, NOW)
      if (fn === 'settle_github_comment_ask') return settleOn(db, args)
      if (fn === 'vault_get_secret') return vaultSecret
      return null
    },
  })
  state.db = db
  return db
}

function githubFetch(input: RequestInfo | URL, _init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  fetched.push(url)
  const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }))
  if (url.includes('/functions/v1/review-followup')) return json(503, { ok: false })
  if (url.includes('/collaborators/') && url.endsWith('/permission')) {
    const login = decodeURIComponent(url.split('/collaborators/')[1]!.split('/')[0]!)
    if (login === 'reader') return json(200, { permission: 'read', role_name: 'read' })
    if (login === 'reviewer') return json(200, { permission: 'write', role_name: 'write' })
    return json(404, {})
  }
  if (url.includes('/pulls/1415/files')) {
    return json(200, [{ filename: 'a.ts', status: 'modified', additions: 1, deletions: 0, patch: '@@' }])
  }
  if (url.includes('/pulls/1415')) {
    return json(200, {
      number: 1415,
      state: live.open ? 'open' : 'closed',
      merged: false,
      draft: false,
      html_url: PR_URL,
      head: { ref: BRANCH, sha: live.sha, repo: { id: 1, full_name: 'kensaurus/mushi-mushi' } },
      base: { ref: 'master', repo: { id: 1, full_name: 'kensaurus/mushi-mushi' } },
      mergeable: true,
      mergeable_state: 'clean',
    })
  }
  if (url.includes('/issues/1415/comments')) return json(201, { id: 1 })
  return json(404, {})
}

const realFetch = globalThis.fetch
const realDeno = (globalThis as { Deno?: unknown }).Deno

beforeEach(() => {
  tails.clear()
  fetched.length = 0
  payers.length = 0
  live.sha = HEAD
  live.open = true
  vaultSecret = null
  failSettings = false
  failRepos = false
  clearInstallationTokenCache()
  clearCursorModelCache()
  vi.spyOn(github, 'mintInstallationToken').mockResolvedValue('installation-token')
  vi.spyOn(payerDb, 'resolveChosenCursorKey').mockImplementation(async (_db, _project, keyId) => {
    payers.push(keyId)
    if (keyId !== 'key-main') return { ok: false, message: 'That account cannot pay.' }
    return { ok: true, key: { key: 'cursor-key-value', keyId: 'key-main', source: 'pool', label: 'main' } }
  })
  vi.spyOn(rollout, 'releaseFlagOn').mockResolvedValue(true)
  globalThis.fetch = githubFetch as typeof fetch
  ;(globalThis as { Deno?: { env: { get: (name: string) => string | undefined } } }).Deno = {
    env: {
      get: (name: string) => (name === 'SUPABASE_URL' ? 'https://example.test' : name === 'SUPABASE_SERVICE_ROLE_KEY' ? 'service-role-test' : undefined),
    },
  }
})

afterEach(() => {
  globalThis.fetch = realFetch
  ;(globalThis as { Deno?: unknown }).Deno = realDeno
  vi.restoreAllMocks()
})

function worker(db: ReturnType<typeof makeFakeDb>) {
  const calls = { create: [] as Array<Record<string, unknown>> }
  let n = 0
  const key = { ok: true as const, apiKey: 'crsr_1', keyId: 'key-main', cacheKey: 'key:main', source: 'pool' as const }
  const deps: FollowupDeps = {
    now: () => NOW,
    newRunId: () => `t${++n}`,
    resolveKey: async (_d, a) => { payers.push(a.keyId); return key },
    keyForRun: async () => key,
    listModels: async () => [{ id: 'grok-4.7' }],
    createAgent: async (_apiKey, input) => {
      calls.create.push(input as Record<string, unknown>)
      return { agent: { id: String((input as { agentId?: string }).agentId), url: 'https://cursor.test/agent' }, run: { id: 'run1', agentId: String((input as { agentId?: string }).agentId), status: 'CREATING' } }
    },
    getAgent: async (_k, id) => ({ id, latestRunId: 'run1', url: 'https://cursor.test/agent' }),
    getRun: async (_k, agentId, id) => ({ id, agentId, status: live.sha === COMMIT ? 'FINISHED' : 'RUNNING' }),
    cancelRun: async () => undefined,
    resolveGithubToken: async () => 'installation-token',
    fetchPr: async () => ({
      number: 1415, draft: false, state: 'open', merged: false, htmlUrl: PR_URL, headRef: BRANCH, headSha: live.sha,
      baseRef: 'master', baseRepoId: 1, headRepoId: 1, mergeable: true, mergeableState: 'clean',
    }),
    fetchFiles: async () => ({ files: [{ filename: 'a.ts', status: 'modified', additions: 1, deletions: 0, patch: '' }], complete: true }),
    checkBudget: async () => ({ allowed: true, trigger: 'automatic', spendUsd30d: 0, dispatchesToday: 0, maxSpendUsd: null, maxDispatchesPerDay: null, capExceeded: false }),
    invokeFixWorker: async () => undefined,
    countCommits: async () => 1,
    commentPr: async () => true,
    enqueueReview: async () => ({ queued: true }),
    safety: async () => ({ allowed: true, tripped: [] }),
  }
  return { calls, tick: () => runReviewFollowups(db as never, deps) }
}

describe('a /mushi change comment through the webhook and the worker', () => {
  it('one permitted comment queues one run and the worker commits on the existing branch', async () => {
    const db = database()
    const first = await handleIssueCommentDelivery(comment(), DELIVERY)
    expect(first).toMatchObject({ outcome: 'queued' })
    expect(payers).toEqual(['key-main'])
    const asks = db.table('fix_change_requests')
    expect(asks).toHaveLength(1)
    expect(asks[0]).toMatchObject({
      pr_url: PR_URL,
      head_sha_before: HEAD,
      key_id: 'key-main',
      key_kind: 'pool',
      source: 'github_comment',
      comment_id: 9001,
      status: 'queued',
      runner: 'cursor_cloud',
    })
    expect(String(asks[0]!.body)).toContain(MARKER)
    expect(String(asks[0]!.body).length).toBeGreaterThan(4000)
    expect(String(asks[0]!.body)).not.toContain('/mushi change')
    expect(db.table('github_comment_asks')).toHaveLength(1)
    expect(db.table('github_comment_asks')[0]).toMatchObject({ outcome: 'queued', ask_id: asks[0]!.id })
    expect(db.table('fix_attempts')[0]).toMatchObject({ pr_state: 'open', merged_at: null })
    const warned = (fakeLog.warn as ReturnType<typeof vi.fn>).mock.calls.map((c) => JSON.stringify(c))
    expect(warned.some((line) => line.includes('comment ask worker not started') && line.includes('503'))).toBe(true)
    expect(warned.join('\n')).not.toContain(MARKER)
    expect(warned.join('\n')).not.toContain('service-role-test')
    expect(warned.join('\n')).not.toContain('cursor-key-value')

    const again = await handleIssueCommentDelivery(comment(), DELIVERY)
    expect(again.outcome).toBe('duplicate')
    expect(db.table('fix_change_requests')).toHaveLength(1)

    const w = worker(db)
    await w.tick()
    expect(w.calls.create).toHaveLength(1)
    expect(w.calls.create[0]).toMatchObject({ prUrl: PR_URL, workOnCurrentBranch: true, autoCreatePR: false })
    expect(String(w.calls.create[0]!.prompt)).toContain(MARKER)
    expect(String(w.calls.create[0]!.prompt).length).toBeGreaterThan(4000)
    expect(db.table('fix_change_requests')[0]).toMatchObject({ status: 'dispatched', head_sha_before: HEAD })

    live.sha = COMMIT
    await w.tick()
    expect(w.calls.create).toHaveLength(1)
    expect(db.table('fix_change_requests')[0]).toMatchObject({ status: 'completed', head_sha_before: HEAD, head_sha_after: COMMIT })
    expect(db.table('fix_attempts')[0]).toMatchObject({ pr_state: 'open', merged_at: null, branch_name: BRANCH })
  })

  it('a received claim with no ask is resumed into one ask, and a second delivery does not add another', async () => {
    const db = database({
      github_comment_asks: [{
        id: 'claim-1', delivery_id: DELIVERY, comment_id: 9001, project_id: PROJECT, repo: 'kensaurus/mushi-mushi',
        pr_url: PR_URL, commenter_login: 'reviewer', commenter_id: 42, outcome: 'received', ask_id: null,
        created_at: NOW.toISOString(),
      }],
    })
    expect((await handleIssueCommentDelivery(comment(), DELIVERY)).outcome).toBe('queued')
    expect(db.table('fix_change_requests')).toHaveLength(1)
    expect((await handleIssueCommentDelivery(comment(), 'delivery-2')).outcome).toBe('duplicate')
    expect(db.table('fix_change_requests')).toHaveLength(1)
  })

  it('an unauthorized comment and an @cursor comment queue nothing', async () => {
    const db = database()
    const refused = await handleIssueCommentDelivery(comment({
      comment: { id: 9002, body: `/mushi change ${REQUEST}`, user: { login: 'reader', id: 7, type: 'User' } },
    }), 'delivery-reader')
    expect(refused.outcome).toBe('refused')
    expect(db.table('fix_change_requests')).toHaveLength(0)
    const atCursor = await handleIssueCommentDelivery(comment({
      comment: { id: 9003, body: '@cursor please commit on this branch', user: { login: 'reviewer', id: 42, type: 'User' } },
    }), 'delivery-cursor')
    expect(atCursor.outcome).toBe('ignored')
    expect(db.table('fix_change_requests')).toHaveLength(0)
    expect(fetched.some((url) => url.includes('@cursor') || url.includes('delivery-cursor'))).toBe(false)
    expect(db.table('fix_attempts')[0]).toMatchObject({ pr_state: 'open' })
  })

  it('six comments at once admit five and refuse the sixth', async () => {
    const db = database()
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => admitOn(db, {
      p_delivery_id: `d-${i}`,
      p_comment_id: 1000 + i,
      p_project_id: PROJECT,
      p_repo: 'kensaurus/mushi-mushi',
      p_pr_url: `https://github.com/kensaurus/mushi-mushi/pull/${20 + i}`,
      p_login: 'reviewer',
      p_github_user_id: 42,
      p_fix_id: FIX_ID,
      p_report_ids: [REPORT],
      p_body: 'keep it',
      p_head_sha: HEAD,
      p_key_id: 'key-main',
      p_key_kind: 'pool',
    }, NOW)))
    expect(results.filter((r) => r.status === 'queued')).toHaveLength(5)
    expect(results.filter((r) => r.status === 'limited')).toHaveLength(1)
    expect(db.table('fix_change_requests')).toHaveLength(5)
  })

  it('the migration admits under a repository lock, records the delivery before the ask, and caps the hour at five', () => {
    const sql = readFileSync(resolve(__dirname, '../../supabase/migrations/20261220110000_github_comment_ask_admit.sql'), 'utf8')
    const keep = readFileSync(resolve(__dirname, '../../supabase/migrations/20261220120000_github_comment_ask_keep.sql'), 'utf8')
    const liveSrc = readFileSync(resolve(__dirname, '../../supabase/functions/_shared/github-comment-ask-live.ts'), 'utf8')
    const lock = sql.indexOf("pg_advisory_xact_lock(hashtextextended('github-comment-ask:'")
    const recorded = sql.indexOf('insert into public.github_comment_asks')
    const counted = sql.indexOf("admitted_at >= now() - interval '1 hour'")
    const created = sql.indexOf('public.create_fix_change_request(')
    expect(lock).toBeGreaterThan(0)
    expect(recorded).toBeGreaterThan(lock)
    expect(counted).toBeGreaterThan(recorded)
    expect(created).toBeGreaterThan(counted)
    expect(sql).toContain('if v_n >= 5 then')
    expect(sql).toContain('when unique_violation then')
    expect(sql).toContain("jsonb_build_object('status', 'duplicate'")
    expect(sql).toContain('uq_fix_change_requests_comment')
    expect(keep).toContain('on delete set null')
    expect(keep).toContain('settle_github_comment_ask')
    expect(keep).toContain("pg_advisory_xact_lock(hashtextextended('github-comment-ask:'")
    expect(keep).toContain("ask_id is null")
    expect(liveSrc).toContain("rpc('admit_github_comment_ask'")
    expect(liveSrc).toContain("rpc('settle_github_comment_ask'")
    expect(liveSrc).toContain("log.warn('comment ask worker not started'")
    expect(liveSrc).not.toContain('@cursor')
  })

  it('the live admission method is not named admit, so the route manifest still lists the capture checks', () => {
    const liveSrc = readFileSync(resolve(__dirname, '../../supabase/functions/_shared/github-comment-ask-live.ts'), 'utf8')
    const handlerSrc = readFileSync(resolve(__dirname, '../../supabase/functions/_shared/github-comment-ask.ts'), 'utf8')
    const manifest = readFileSync(resolve(__dirname, '../../../../docs/API_ROUTE_MANIFEST.generated.md'), 'utf8')
    expect(liveSrc).toContain('async admitCommentAsk(')
    expect(liveSrc).not.toMatch(/async admit\s*\(/)
    expect(handlerSrc).toContain('admitCommentAsk(input:')
    expect(handlerSrc).not.toMatch(/\badmit\(input:/)
    expect(manifest).toContain('queueWorkerCapture')
    expect(manifest).toContain('queueWebCapture')
  })

  it('a redelivery that fails after the ask was queued leaves the queued row and its ask id', async () => {
    const db = database()
    expect((await handleIssueCommentDelivery(comment(), DELIVERY)).outcome).toBe('queued')
    const askId = db.table('github_comment_asks')[0]!.ask_id
    failRepos = true
    await expect(handleIssueCommentDelivery(comment(), DELIVERY)).rejects.toThrow(/project_repos read failed/)
    expect(db.table('github_comment_asks')).toHaveLength(1)
    expect(db.table('github_comment_asks')[0]).toMatchObject({ outcome: 'queued', ask_id: askId })
    expect(db.table('fix_change_requests')).toHaveLength(1)
  })

  it('a settings read that fails starts nothing', async () => {
    const db = database()
    failSettings = true
    expect((await handleIssueCommentDelivery(comment(), DELIVERY)).outcome).toBe('refused')
    expect(db.table('fix_change_requests')).toHaveLength(0)
  })

  it('a legacy-paid fix pays only while the current Integrations key matches the fingerprint recorded on that run', async () => {
    const { legacyKeyFingerprint } = await import('../../supabase/functions/_shared/cursor-payer.ts')
    const paid = 'crsr_original'
    vaultSecret = paid
    const fingerprint = await legacyKeyFingerprint(paid)
    vi.spyOn(payerDb, 'resolveChosenCursorKey').mockImplementation(async (_db, _project, keyId) => {
      payers.push(keyId)
      if (keyId !== 'integrations') return { ok: false, message: 'That account cannot pay.' }
      return { ok: true, key: { key: paid, keyId: null, source: 'legacy', label: 'Integrations' } }
    })

    const missing = database({
      fix_attempts: [{
        id: FIX_ID, project_id: PROJECT, report_id: REPORT, agent: 'cursor_cloud', branch_name: BRANCH,
        pr_url: PR_URL, pr_number: 1415, pr_state: 'open', merged_at: null, repo_id: null,
        external_agent_ref: { key_id: null, key_source: 'legacy' }, status: 'completed',
      }],
    })
    expect((await handleIssueCommentDelivery(comment(), 'delivery-legacy-missing')).outcome).toBe('refused')
    expect(missing.table('fix_change_requests')).toHaveLength(0)

    vaultSecret = 'crsr_replacement'
    const replaced = database({
      fix_attempts: [{
        id: FIX_ID, project_id: PROJECT, report_id: REPORT, agent: 'cursor_cloud', branch_name: BRANCH,
        pr_url: PR_URL, pr_number: 1415, pr_state: 'open', merged_at: null, repo_id: null,
        external_agent_ref: { key_id: null, key_source: 'legacy', legacy_key_sha256: fingerprint }, status: 'completed',
      }],
    })
    expect((await handleIssueCommentDelivery(comment(), 'delivery-legacy-replaced')).outcome).toBe('refused')
    expect(replaced.table('fix_change_requests')).toHaveLength(0)

    vaultSecret = paid
    const same = database({
      fix_attempts: [{
        id: FIX_ID, project_id: PROJECT, report_id: REPORT, agent: 'cursor_cloud', branch_name: BRANCH,
        pr_url: PR_URL, pr_number: 1415, pr_state: 'open', merged_at: null, repo_id: null,
        external_agent_ref: { key_id: null, key_source: 'legacy', legacy_key_sha256: fingerprint }, status: 'completed',
      }],
    })
    expect((await handleIssueCommentDelivery(comment(), 'delivery-legacy-same')).outcome).toBe('queued')
    expect(same.table('fix_change_requests')[0]).toMatchObject({ key_id: null, key_kind: 'legacy', legacy_key_sha256: fingerprint })
  })

  it('the webhook records an issue_comment delivery accepted only after the comment handler returns', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/webhooks-github-indexer/index.ts'), 'utf8')
    const early = src.indexOf("if (event !== 'issue_comment')")
    const handler = src.indexOf('await handleIssueCommentDelivery(')
    const accepted = src.indexOf("await auditRow.resolve('accepted', 202")
    const failed = src.indexOf("await auditRow.resolve('error', 500")
    expect(early).toBeGreaterThan(0)
    expect(handler).toBeGreaterThan(early)
    expect(accepted).toBeGreaterThan(handler)
    expect(failed).toBeGreaterThan(handler)
    const gate = src.slice(early, src.indexOf('// pull_request.*'))
    expect(gate).toContain("if (event !== 'issue_comment')")
    expect(gate).toContain("resolve('accepted', 200")
  })
})
