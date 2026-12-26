/**
 * FILE: packages/server/src/__tests__/pr-check-db.test.ts
 * PURPOSE: "Mushi check" end to end against a fake database and a fake GitHub
 *          (ADR 0116): off and drafts do nothing; any PR (not only a fix) gets
 *          a row and a check run; a screen change queues a capture of base and
 *          head and waits; no serve command is Not checked with the reason; an
 *          App without Checks: write still stores the outcome and says how to
 *          fix it; an override is per head and re-posts success; the sweep
 *          finishes a check whose screens came back and ends one no worker took.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The flag is ownerOnly: the app in these tests is the owner's own (rollout-owner-only.test.ts has the rest).
vi.mock('../../supabase/functions/_shared/operator-gate.ts', async (original) => ({ ...(await original<Record<string, unknown>>()), isOperatorProject: async () => true }))

import { createFakeDb, findQueries, hasFilter, type FakeQuery } from './__stubs__/fake-query-recorder.ts'
import { fakeStepMarks } from './__stubs__/fake-step-marks.ts'

const queued = vi.hoisted(() => ({ result: { ok: true, runId: 'local-1', uxRunId: 'run-1', created: true } as Record<string, unknown>, calls: [] as unknown[], fixCalls: [] as unknown[] }))
vi.mock('../../supabase/functions/_shared/branch-capture-queue.ts', () => ({
  queuePrBranchCapture: async (_db: unknown, input: unknown) => {
    queued.calls.push(input)
    return queued.result
  },
  queueBranchCapture: async (_db: unknown, input: unknown) => {
    queued.fixCalls.push(input)
    return queued.result
  },
}))

// A finished capture's pair, when a test sets one; otherwise the real reader.
const pairStub = vi.hoisted(() => ({ pair: null as unknown[] | null }))
vi.mock('../../supabase/functions/_shared/screen-pair-db.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../supabase/functions/_shared/screen-pair-db.ts')>()
  return { ...real, prScreenPairFor: async (...a: Parameters<typeof real.prScreenPairFor>) => (pairStub.pair as never) ?? real.prScreenPairFor(...a) }
})

const { checkPullNow, FORK_SCREENS_WHY, overridePrCheck, PR_CHECK_PATCH_CHARS, recheckPrCheck, startPrCheck, sweepPrChecks } = await import('../../supabase/functions/_shared/pr-check-db.ts')
type Github = import('../../supabase/functions/_shared/pr-check-db.ts').PrCheckGithub

const { resetRolloutCache } = await import('../../supabase/functions/_shared/rollout.ts')
const NOW = new Date('2026-12-05T08:00:00Z')
const HEAD = 'a'.repeat(40)
const ev = { installationId: 7, repo: 'Kensaurus/Mushi-Mushi', prNumber: 1390, headSha: HEAD, headRef: 'release/r5', baseRef: 'master', title: 'release: batch', author: 'kenji', draft: false, fromFork: false }

function fakeGithub(opts: { canPost?: boolean; files?: Array<{ filename: string; status: string; patch: string | null; changes?: number }>; pull?: Record<string, unknown> | null; headDate?: string; contents?: Record<string, string>; pulls?: Record<number, string>; prFiles?: Record<number, string[]>; prPatches?: Record<number, Record<string, string>> } = {}) {
  const calls: Array<{ op: string; body?: Record<string, unknown> }> = []
  const ranges: Array<{ baseRef: string; headSha: string } | undefined> = []
  const gh: Github = {
    access: async () => ({ token: 't', canPostChecks: opts.canPost !== false }),
    listFiles: async (_t, _r, n, range) => {
      // Another pull request's own files (a held fix the batch may carry, fold-holds.ts).
      if (!range && opts.prFiles?.[n]) return { files: opts.prFiles[n]!.map((filename) => ({ filename, status: 'modified', patch: opts.prPatches?.[n]?.[filename] ?? '@@ -1 +1 @@\n+x' })), complete: true }
      ranges.push(range)
      return { files: opts.files ?? [{ filename: 'supabase/functions/api/x.ts', status: 'modified', patch: '@@ -1 +1 @@\n+export const a = 1' }], complete: true, ...(opts.headDate ? { headDate: opts.headDate } : {}) }
    },
    readFile: async (_t: string, _r: string, path: string) => opts.contents?.[path] ?? null,
    readPull: async (_t: string, _r: string, n: number) => (opts.pulls?.[n] !== undefined ? { open: false, draft: true, headSha: HEAD, headRef: 'draft', baseRef: 'master', title: 'draft', author: 'kenji', fromFork: false, body: opts.pulls[n] } : null) ?? (opts.pull === undefined ? { open: true, draft: false, headSha: HEAD, headRef: 'wip/console-design', baseRef: 'master', title: 'console design', author: 'kenji', fromFork: false } : (opts.pull as never)),
    createCheck: async (_t, _r, body) => { calls.push({ op: 'create', body }); return { id: 555 } },
    updateCheck: async (_t, _r, _id, body) => { calls.push({ op: 'update', body }); return { ok: true } },
  }
  return { gh, calls, ranges }
}

/** pr_checks as one in-memory row; everything else scripted. */
function fakeDb(opts: { mode?: string; serve?: string | null; capture?: { status: string; started_at: string; finished_at?: string; detail?: string } | null; row?: Record<string, unknown>; fix?: { id: string; branch: string; pr_url: string }; folded?: { attempts: Array<{ id: string; report_id: string; pr_number?: number | null; created_at?: string; files_changed?: string[] | null; commit_sha?: string; expectation?: unknown }>; reviews: Array<{ fix_attempt_id: string; verdict: string }> }; ring?: 0 | 1; securityRun?: Record<string, unknown>; noExpectationColumn?: boolean; prior?: Record<string, unknown>; gateRuns?: Array<{ id: string; commit_sha: string; status: string }>; gateFindings?: Record<string, Array<Record<string, unknown>>>; quality?: Array<Record<string, unknown>>; securityError?: boolean; lanes?: Array<Record<string, unknown>>; hosts?: Array<Record<string, unknown>>; stages?: Record<string, string>; guards?: Array<Record<string, unknown>>; openFixes?: Array<Record<string, unknown>>; decisions?: Array<Record<string, unknown>>; decisionsError?: boolean; claimDown?: { is: boolean }; attention?: Array<Record<string, unknown>> } = {}) {
  let row: Record<string, unknown> | null = opts.row ?? null
  const marks = fakeStepMarks()
  const fake = createFakeDb((q: FakeQuery) => {
    if (opts.claimDown?.is && q.table === 'claim_ci_step') return { data: null, error: { message: 'upstream request timeout' } }
    const marked = marks.answer(q)
    if (marked) return marked
    // ADR 0124: a database before the expectation migration refuses the column.
    if (opts.noExpectationColumn && q.op === 'update' && 'expectation' in ((q.payload ?? {}) as Record<string, unknown>)) {
      return { data: null, error: { message: 'column "expectation" does not exist' } }
    }
    if (q.table === 'project_repos') {
      if (q.modifiers.includes('maybeSingle')) return { data: { github_app_installation_id: 7 } }
      return { data: [{ project_id: 'p1', created_at: '2026-01-01' }] }
    }
    if (q.table === 'project_settings') return { data: { quality_gate_mode: 'block', pr_check_mode: opts.mode ?? 'block', screens_floor: 6, quality_score_drop: 2, screens_serve_command: opts.serve ?? null, release_ring: opts.ring ?? 1 } }
    if (q.table === 'release_flags') return { data: Object.entries(opts.stages ?? {}).map(([name, stage]) => ({ name, stage })) }
    if (q.table === 'security_check_runs') return opts.securityError ? { data: null, error: { message: 'read failed' } } : { data: opts.securityRun ?? null }
    if (q.table === 'gate_runs') return { data: opts.gateRuns ?? [] }
    if (q.table === 'gate_findings') return { data: opts.gateFindings?.[String(q.filters.find((f) => f.args[0] === 'gate_run_id')?.args[1])] ?? [] }
    if (q.table === 'pr_checks') {
      // An earlier head of the same PR that a person overrode (the carry-forward lookup).
      if (q.op === 'select' && q.filters.some((f) => f.method === 'neq' && f.args[0] === 'head_sha')) return { data: opts.prior ?? null }
      if (q.op === 'upsert') {
        if (!row) row = { id: 'chk-1', check_run_id: null, post_error: null, override_by: null, override_reason: null, overridden_at: null, screens_run_id: null, checks: [], reasons: [], ui_touched: false, completed_at: null, ...(q.payload as Record<string, unknown>) }
        return { data: null }
      }
      if (q.op === 'update') {
        row = { ...row!, ...(q.payload as Record<string, unknown>) }
        return { data: null }
      }
      if (q.modifiers.includes('maybeSingle')) return { data: row }
      // By id: the checks with a mark, finished ones too.
      if (hasFilter(q, 'in', 'id')) return { data: row ? [row] : [] }
      return { data: row && row.status !== 'done' ? [row] : [] }
    }
    if (q.table === 'fix_attempts' && q.filters.some((f) => f.method === 'in' && f.args[0] === 'report_id')) return { data: opts.folded?.attempts ?? [] }
    if (q.table === 'fix_attempts' && q.filters.some((f) => f.method === 'in' && f.args[0] === 'pr_state')) return { data: opts.openFixes ?? [] }
    if (q.table === 'fix_reviews') return { data: opts.folded?.reviews ?? [] }
    if (q.table === 'fix_quality_checks') return { data: opts.quality ?? [] }
    // D22: a person's decision on a held member (fix_hold_decisions); a failed read is no decision.
    if (q.table === 'fix_hold_decisions') return opts.decisionsError ? { data: null, error: { message: 'relation "public.fix_hold_decisions" does not exist' } } : { data: opts.decisions ?? [] }
    if (q.table === 'fix_attention_events') return { data: opts.attention ?? [] }
    if (q.table === 'fix_attempts') return { data: opts.fix ? [opts.fix] : [] }
    if (q.table === 'bug_guards') return { data: opts.guards ?? [] }
    if (q.table === 'work_lanes') return { data: opts.lanes ?? [] }
    if (q.table === 'work_hosts') return { data: opts.hosts ?? [] }
    if (q.table === 'ux_runs' && q.op === 'select' && hasFilter(q, 'in', 'id')) return { data: opts.capture ? [{ id: 'run-1', ...opts.capture }] : [] }
    if (q.table === 'ux_runs') return { data: [] }
    return { data: null }
  })
  return { ...fake, row: () => row, marks }
}

const deps = (gh: Github) => ({ gh, detailsUrl: (p: string, c: string) => `https://mushi.example/fixes?view=prs&project=${p}#mushi-check-${c}`, now: NOW })

beforeEach(() => {
  resetRolloutCache()
  pairStub.pair = null
  queued.result = { ok: true, runId: 'local-1', uxRunId: 'run-1', created: true }
  queued.calls = []
  queued.fixCalls = []
})

describe('startPrCheck', () => {
  it('ADR 0129: an agent branch under the owner login holds on a skipped guard; the owner branch gets a note', async () => {
    const guards = [{ id: 'g1', report_id: 'r1', test_path: 'e2e/pay.spec.ts', reports: { summary: 'Checkout double charge' } }]
    const files = [{ filename: 'e2e/pay.spec.ts', status: 'modified', patch: ['@@ -1 +1 @@', "-test('pays once', async () => {", "+test.skip('pays once', async () => {"].join('\n') }]
    const item = (row: Record<string, unknown> | undefined) => (row!.checks as Array<{ id: string; status: string; evidence?: { agentPr?: boolean } }>).find((c) => c.id === 'guards')
    const [cursor] = await startPrCheck(fakeDb({ ring: 0, guards }).db, deps(fakeGithub({ files }).gh), { ...ev, author: 'kenji', headRef: 'cursor/fix-checkout-1a2b' })
    expect(item(cursor)).toMatchObject({ status: 'fail', evidence: { agentPr: true } })
    resetRolloutCache()
    const [own] = await startPrCheck(fakeDb({ ring: 0, guards }).db, deps(fakeGithub({ files }).gh), { ...ev, author: 'kenji', headRef: 'feat/new-checkout' })
    expect(item(own)).toMatchObject({ status: 'pass', evidence: { agentPr: false } })
  })

  it('does nothing when the app has Mushi check off, or for a draft', async () => {
    const off = fakeDb({ mode: 'off' })
    const { gh, calls } = fakeGithub()
    expect(await startPrCheck(off.db, deps(gh), ev)).toEqual([])
    expect(await startPrCheck(fakeDb().db, deps(gh), { ...ev, draft: true })).toEqual([])
    expect(calls).toEqual([])
    expect(findQueries(off.queries, 'pr_checks')).toEqual([])
  })

  it('checks a PR that is not a Mushi fix: one row per head, a check run, Pass for a server-only change', async () => {
    const d = fakeDb()
    const { gh, calls } = fakeGithub()
    const [row] = await startPrCheck(d.db, deps(gh), ev)
    expect(findQueries(d.queries, 'pr_checks', 'upsert')[0]!.payload).toMatchObject({ project_id: 'p1', repo: 'kensaurus/mushi-mushi', pr_number: 1390, head_sha: HEAD })
    expect(row).toMatchObject({ status: 'done', outcome: 'pass', check_run_id: 555 })
    expect(calls.map((c) => c.op)).toEqual(['create', 'update'])
    expect(calls[0]!.body).toMatchObject({ name: 'Mushi check', status: 'in_progress', head_sha: HEAD, external_id: 'chk-1' })
    expect(calls[1]!.body).toMatchObject({ status: 'completed', conclusion: 'success' })
    expect(String(calls[1]!.body!.details_url)).toContain('#mushi-check-chk-1')
  })

  it("reads the change from the base branch as it is now, not the PR's stored base (hhtp #433)", async () => {
    const { gh, ranges } = fakeGithub()
    await startPrCheck(fakeDb().db, deps(gh), ev)
    expect(ranges).toEqual([{ baseRef: 'master', headSha: HEAD }])
  })

  it('a migration that revokes what another table reads holds and names it, on every app (ADR 0122)', async () => {
    const securityRun = { finished_at: '2026-12-04T00:00:00Z', summary: { policyRefs: [{ table: 'lesson_sessions', name: 'learners', refs: ['profiles'] }] } }
    const { gh } = fakeGithub({ files: [{ filename: 'supabase/migrations/20261205000000_x.sql', status: 'added', patch: ['@@ -0,0 +1 @@', '+revoke select (email) on public.profiles from authenticated;'].join('\n') }] })
    const [held] = await startPrCheck(fakeDb({ securityRun }).db, deps(gh), ev)
    const item = (held!.checks as Array<{ id: string; status: string; detail: string }>).find((c) => c.id === 'policies')
    expect(item).toMatchObject({ status: 'fail' })
    expect(item!.detail).toContain('on lesson_sessions reads profiles')
    expect(held).toMatchObject({ status: 'done', outcome: 'hold' })
  })

  it('a change that touches no permission has a Policies item with nothing to check, and reads no scan', async () => {
    const d = fakeDb()
    const [row] = await startPrCheck(d.db, deps(fakeGithub().gh), ev)
    expect((row!.checks as Array<{ id: string; status: string }>).find((c) => c.id === 'policies')).toMatchObject({ status: 'not_needed' })
    expect(row).toMatchObject({ outcome: 'pass' })
    expect(findQueries(d.queries, 'security_check_runs', 'select')).toEqual([])
  })

  it('a permission change on an app with no Security scan is an advisory Not checked linking to Security, not a blocking gap', async () => {
    const { gh, calls } = fakeGithub({ files: [{ filename: 'supabase/migrations/20261205000000_x.sql', status: 'added', patch: ['@@ -0,0 +1 @@', '+revoke select (email) on public.profiles from authenticated;'].join('\n') }] })
    const [row] = await startPrCheck(fakeDb().db, deps(gh), ev)
    const item = (row!.checks as Array<{ id: string; status: string; advisory?: boolean; detail: string; evidence?: Record<string, unknown> }>).find((c) => c.id === 'policies')!
    expect(item).toMatchObject({ status: 'not_checked', advisory: true, evidence: { setup: 'security_scan' } })
    expect(item.detail).toContain('https://mushi.example/security?project=p1')
    // The person reads it on the pull request itself: the step and its link are in the posted check.
    expect(JSON.stringify(calls.at(-1)!.body!.output)).toContain('Policies: not checked (no Security scan)')
    expect(JSON.stringify(calls.at(-1)!.body!.output)).toContain('https://mushi.example/security?project=p1')
    // Its other items may hold the revoke (Migrations); the policies gap itself never blocks.
    expect((row!.checks as Array<{ status: string; advisory?: boolean }>).filter((c) => c.status === 'not_checked').every((c) => c.advisory === true)).toBe(true)
    // A scan Mushi could not read is not a setup gap: it stays a blocking Not checked.
    const [unread] = await startPrCheck(fakeDb({ securityError: true }).db, deps(gh), ev)
    const blocked = (unread!.checks as Array<{ id: string; status: string; advisory?: boolean }>).find((c) => c.id === 'policies')!
    expect(blocked).toMatchObject({ status: 'not_checked' })
    expect(blocked.advisory).toBeUndefined()
  })

  it("a date stamp moved to the head commit's day passes Content facts; one moved to another day holds", async () => {
    const files = [{ filename: 'src/content/docs/manifest.ts', status: 'modified', patch: ['@@ -603,1 +603,1 @@', '-    lastUpdated: "2026-11-10",', '+    lastUpdated: "2026-12-05",'].join('\n') }]
    const facts = (row: Record<string, unknown> | undefined) => (row!.checks as Array<{ id: string; status: string }>).find((c) => c.id === 'facts')
    const [same] = await startPrCheck(fakeDb().db, deps(fakeGithub({ files, headDate: '2026-12-05T09:12:00Z' }).gh), ev)
    expect(facts(same)).toMatchObject({ status: 'pass' })
    const [other] = await startPrCheck(fakeDb().db, deps(fakeGithub({ files, headDate: '2026-11-20T09:12:00Z' }).gh), ev)
    expect(facts(other)).toMatchObject({ status: 'fail' })
  })

  it('a risky migration and a skipped test on a Mushi fix PR hold; on a person PR the skip is a note', async () => {
    const files = [
      { filename: 'supabase/migrations/20990101000000_x.sql', status: 'added', patch: ['@@ -0,0 +1 @@', '+drop policy owner_reads on public.items;'].join('\n') },
      { filename: 'src/cart.test.ts', status: 'modified', patch: ['@@ -1 +1 @@', "-it('adds', () => {", "+it.skip('adds', () => {"].join('\n') },
      { filename: 'src/cart.ts', status: 'modified', patch: ['@@ -1 +1 @@', '-return a', '+return a + b'].join('\n') },
    ]
    const fix = { id: 'fix-9', branch: 'mushi/fix-9', pr_url: 'https://github.com/kensaurus/mushi-mushi/pull/1390' }
    const items = (row: Record<string, unknown> | undefined) => row!.checks as Array<{ id: string; status: string; label: string }>
    const [agent] = await startPrCheck(fakeDb({ fix }).db, deps(fakeGithub({ files }).gh), ev)
    expect(items(agent).find((c) => c.id === 'migrations')).toMatchObject({ status: 'fail', label: 'Migrations: 1 risky statement' })
    expect(items(agent).find((c) => c.id === 'tests')).toMatchObject({ status: 'fail' })
    expect(agent).toMatchObject({ status: 'done', outcome: 'hold' })
    const [person] = await startPrCheck(fakeDb().db, deps(fakeGithub({ files }).gh), ev)
    expect(items(person).find((c) => c.id === 'tests')).toMatchObject({ status: 'pass', label: 'Tests: none weakened, 1 note' })
  })

  it('in ring 0 the API contract item reads the spec check of this exact head, never an older one', async () => {
    const files = [{ filename: 'server/routes/items.ts', status: 'modified', patch: ['@@ -1 +1 @@', '-export const a = 1', '+export const a = 2'].join('\n') }]
    const older = { id: 'run-old', commit_sha: 'f'.repeat(40), status: 'fail' }
    const breaking = { 'run-old': [{ rule_id: 'api-path-removed-without-deprecation', message: 'api path removed', file_path: '/v1/items', suggested_fix: { method: 'get', path: '/v1/items' } }] }
    const item = (row: Record<string, unknown> | undefined) => (row!.checks as Array<{ id: string; status: string; advisory?: boolean; detail: string }>).find((c) => c.id === 'api_contract')
    // Only an older head's run, which found a breaking change: not used, so Not checked (advisory), not a hold.
    const [stale] = await startPrCheck(fakeDb({ ring: 0, gateRuns: [older], gateFindings: breaking }).db, deps(fakeGithub({ files }).gh), ev)
    expect(item(stale)).toMatchObject({ status: 'not_checked', advisory: true })
    expect(stale).toMatchObject({ outcome: 'not_checked' })
    // This head's run found the breaking change: Needs you.
    const mine = { id: 'run-head', commit_sha: HEAD, status: 'fail' }
    const [held] = await startPrCheck(fakeDb({ ring: 0, gateRuns: [mine, older], gateFindings: { 'run-head': breaking['run-old'] } }).db, deps(fakeGithub({ files }).gh), ev)
    expect(item(held)).toMatchObject({ status: 'fail' })
    expect(item(held)!.detail).toContain('GET /v1/items')
    // No spec check in the window: nothing to compare against.
    const [none] = await startPrCheck(fakeDb({ ring: 0 }).db, deps(fakeGithub({ files }).gh), ev)
    expect(item(none)).toMatchObject({ status: 'not_needed' })
    const [ring1] = await startPrCheck(fakeDb({ gateRuns: [mine] }).db, deps(fakeGithub({ files }).gh), ev)
    expect(item(ring1)).toBeUndefined()
  })

  it('a redelivered webhook for a checked head changes nothing', async () => {
    const d = fakeDb({ row: { id: 'chk-1', project_id: 'p1', repo: 'kensaurus/mushi-mushi', pr_number: 1390, head_sha: HEAD, status: 'done', outcome: 'pass' } })
    const { gh, calls } = fakeGithub()
    await startPrCheck(d.db, deps(gh), ev)
    expect(calls).toEqual([])
  })

  // #1411: GitHub listed two new migrations of a 294-file change without their diff; they read "not checked".
  it('a new file GitHub sent no diff for is read whole at the head commit and checked', async () => {
    const path = 'supabase/migrations/20261209200000_x.sql'
    const migrations = (row: Record<string, unknown> | undefined) => (row!.checks as Array<{ id: string; status: string; label: string }>).find((c) => c.id === 'migrations')
    const g = fakeGithub({ files: [{ filename: path, status: 'added', patch: null }], contents: { [path]: 'create table if not exists public.t (id uuid primary key);\n' } })
    const [row] = await startPrCheck(fakeDb().db, deps(g.gh), ev)
    expect(migrations(row)).toMatchObject({ status: 'pass' })
    // A modified file without a diff, or one GitHub will not return, stays not checked.
    const gone = fakeGithub({ files: [{ filename: path, status: 'added', patch: null }] })
    const [unread] = await startPrCheck(fakeDb().db, deps(gone.gh), ev)
    expect(migrations(unread)).toMatchObject({ status: 'not_checked' })
    const modified = fakeGithub({ files: [{ filename: path, status: 'modified', patch: null }], contents: { [path]: 'drop table public.t;\n' } })
    const [mod] = await startPrCheck(fakeDb().db, deps(modified.gh), ev)
    expect(migrations(mod)).toMatchObject({ status: 'not_checked' })
  })

  it('a changed SQL file is read whole at the head: a new line inside a block it does not show is still read', async () => {
    const path = 'supabase/migrations/20261209200000_x.sql'
    const text = "do $$\nbegin\n  perform 1;\n  if true then\n    alter table boats disable row level security;\n  end if;\nend $$;\n"
    const files = [{ filename: path, status: 'modified', changes: 1, patch: '@@ -4,2 +4,3 @@\n   if true then\n+    alter table boats disable row level security;\n   end if;' }]
    const item = (row: Record<string, unknown> | undefined) => (row!.checks as Array<{ id: string; status: string; label: string; detail: string }>).find((c) => c.id === 'migrations')!
    const [whole] = await startPrCheck(fakeDb().db, deps(fakeGithub({ files, contents: { [path]: text } }).gh), ev)
    expect(item(whole)).toMatchObject({ status: 'fail', label: 'Migrations: 1 risky statement' })
    expect(item(whole).detail).not.toContain('could not read')
    // GitHub does not return the file: the statement is still found, and the item says it did not see the rest.
    const [part] = await startPrCheck(fakeDb().db, deps(fakeGithub({ files }).gh), ev)
    expect(item(part)).toMatchObject({ status: 'fail' })
    expect(item(part).detail).toContain('could not read')
  })

  it('a new file whose diff came short is read whole at the head', async () => {
    const path = 'supabase/migrations/20261209200000_x.sql'
    const files = [{ filename: path, status: 'added', changes: 2, patch: '@@ -0,0 +1,2 @@\n+select 1;' }]
    const of = (row: Record<string, unknown> | undefined, id: string) => (row!.checks as Array<{ id: string; status: string; label: string }>).find((c) => c.id === id)!
    const [row] = await startPrCheck(fakeDb().db, deps(fakeGithub({ files, contents: { [path]: 'select 1;\ndrop table boats;\n' } }).gh), ev)
    expect(of(row, 'migrations')).toMatchObject({ status: 'fail' })
    const [short] = await startPrCheck(fakeDb().db, deps(fakeGithub({ files }).gh), ev)
    expect(of(short, 'migrations')).toMatchObject({ status: 'not_checked', label: 'Migrations: 1 of 1 file not all read' })
    expect(of(short, 'policies')).toMatchObject({ status: 'not_checked', label: 'Policies: 1 SQL file not all read' })
  })

  it('a screen change queues a capture of base and head for this PR and waits', async () => {
    const d = fakeDb({ serve: 'npm run dev -- --port {port}' })
    const { gh, calls } = fakeGithub({ files: [{ filename: 'apps/admin/src/pages/Home.tsx', status: 'modified', patch: '@@ -1 +1 @@\n+<p>Hi</p>' }] })
    const [row] = await startPrCheck(d.db, deps(gh), ev)
    expect(queued.calls[0]).toMatchObject({ projectId: 'p1', prCheckId: 'chk-1', repo: 'kensaurus/mushi-mushi', headSha: HEAD, baseRef: 'master', branch: 'release/r5' })
    expect(row).toMatchObject({ status: 'waiting', outcome: 'not_checked', screens_run_id: 'run-1', ui_touched: true })
    expect(calls.at(-1)!.body).toMatchObject({ status: 'in_progress' })
    expect(String((calls.at(-1)!.body!.output as { title: string }).title)).toContain('Waiting for a worker of this app that serves branches')
  })

  // yen-yen 2026-12-06: the lane's stop time passed, its computer still said hello, and three
  // captures waited 3 hours for a worker that would never take them.
  it('a computer that still says hello but whose lane is stopped, paused or draining is not a worker capturing', async () => {
    const files = [{ filename: 'apps/admin/src/pages/Home.tsx', status: 'modified', patch: '@@ -1 +1 @@\n+<p>Hi</p>' }]
    const hosts = [{ id: 'h1', takes: ['screens_branch'] }]
    const title = (calls: Array<{ body?: Record<string, unknown> }>) => String((calls.at(-1)!.body!.output as { title: string }).title)
    for (const lane of [{ stop_at: '2026-12-01T00:00:00Z' }, { paused: true }, { drain: true }]) {
      const g = fakeGithub({ files })
      await startPrCheck(fakeDb({ serve: 'npm run dev', lanes: [{ host_id: 'h1', paused: false, drain: false, stop_at: null, ...lane }], hosts }).db, deps(g.gh), ev)
      expect(title(g.calls)).toContain('Waiting for a worker of this app that serves branches')
    }
    const live = fakeGithub({ files })
    await startPrCheck(fakeDb({ serve: 'npm run dev', lanes: [{ host_id: 'h1', paused: false, drain: false, stop_at: '2099-01-01T00:00:00Z' }], hosts }).db, deps(live.gh), ev)
    expect(title(live.calls)).toContain('A worker of this app is capturing')
  })

  it("a Mushi fix's PR shares its fix's capture: one worker run per head, never two", async () => {
    const d = fakeDb({ serve: 'npm run dev', fix: { id: 'fix-9', branch: 'mushi/fix-9', pr_url: 'https://github.com/kensaurus/mushi-mushi/pull/1390' } })
    const { gh } = fakeGithub({ files: [{ filename: 'apps/admin/src/pages/Home.tsx', status: 'modified', patch: '@@ -1 +1 @@\n+<p>Hi</p>' }] })
    const [row] = await startPrCheck(d.db, deps(gh), ev)
    expect(queued.calls).toEqual([])
    expect(queued.fixCalls[0]).toMatchObject({ attempt: { id: 'fix-9' }, headSha: HEAD })
    expect(row).toMatchObject({ status: 'waiting', screens_run_id: 'run-1' })
  })

  it("a fork's screen change is never captured on the owner's worker: Not checked, a person looks", async () => {
    const d = fakeDb({ serve: 'npm run dev' })
    const { gh } = fakeGithub({ files: [{ filename: 'apps/admin/src/pages/Home.tsx', status: 'modified', patch: '@@ -1 +1 @@\n+<p>Hi</p>' }] })
    const [row] = await startPrCheck(d.db, deps(gh), { ...ev, fromFork: true })
    expect(queued.calls).toEqual([])
    expect(findQueries(d.queries, 'pr_checks', 'upsert')[0]!.payload).toMatchObject({ from_fork: true })
    expect(row).toMatchObject({ status: 'done', outcome: 'not_checked' })
    expect(row!.reasons).toContain(FORK_SCREENS_WHY)
  })

  // ADR 0116 Block promotion (lead 2026-12-06): a setup gap is never shown as OK. It says why, links
  // to the setting, is advisory (neutral, never a merge stop) and counts in screens coverage.
  it('no serve command is an advisory Not checked that says why and links to the setting, never OK', async () => {
    queued.result = { ok: false, code: 'NO_SERVE_COMMAND', message: "Set how your app is served locally (Fixes → Quality gate), so a worker can score this pull request's screens." }
    const d = fakeDb()
    const { gh, calls } = fakeGithub({ files: [{ filename: 'apps/admin/src/pages/Home.tsx', status: 'modified', patch: '@@ -1 +1 @@\n+<p>Hi</p>' }] })
    const [row] = await startPrCheck(d.db, deps(gh), ev)
    const screens = (row!.checks as Array<{ id: string; status: string; advisory?: boolean; label: string; detail: string; evidence?: Record<string, unknown> }>).find((c) => c.id === 'screens')
    expect(screens).toMatchObject({ status: 'not_checked', advisory: true, evidence: { setup: 'serve_command' } })
    expect(screens!.detail).toContain('Screens not compared: no serve command set for this app.')
    expect(screens!.detail).toContain('https://mushi.example/fixes?view=attempts&project=p1#quality-gate')
    expect(row).toMatchObject({ status: 'done', outcome: 'not_checked' })
    expect(calls.at(-1)!.body).toMatchObject({ conclusion: 'neutral' })
    // The missing step still shows on the pull request, with its link.
    const posted = JSON.stringify(calls.at(-1)!.body!.output)
    expect(posted).toContain('Screens: not compared (no serve command set)')
    expect(posted).toContain('https://mushi.example/fixes?view=attempts&project=p1#quality-gate')
  })

  it('any other capture refusal (rate limit, missing permission) stays a blocking Not checked', async () => {
    const files = [{ filename: 'apps/admin/src/pages/Home.tsx', status: 'modified', patch: '@@ -1 +1 @@\n+<p>Hi</p>' }]
    for (const code of ['RATE_LIMITED', 'GITHUB_PERMISSION_MISSING']) {
      queued.result = { ok: false, code, message: 'Capture refused.' }
      const g = fakeGithub({ files })
      const [row] = await startPrCheck(fakeDb().db, deps(g.gh), ev)
      const screens = (row!.checks as Array<{ id: string; advisory?: boolean }>).find((c) => c.id === 'screens')!
      expect(screens.advisory).toBeUndefined()
      expect(g.calls.at(-1)!.body).toMatchObject({ conclusion: 'action_required' })
    }
  })

  it('without Checks: write it still stores the outcome and says how to fix it, posting nothing', async () => {
    const d = fakeDb()
    const { gh, calls } = fakeGithub({ canPost: false })
    const [row] = await startPrCheck(d.db, deps(gh), ev)
    expect(row).toMatchObject({ status: 'done', outcome: 'pass' })
    expect(String(row!.post_error)).toContain('Checks: Read and write')
    expect(calls).toEqual([])
  })
})

describe('a fold or release PR (ADR 0116)', () => {
  const R1 = '3f2c1a9e-0b7d-4c1e-9a55-0d9e8a7b6c5d'
  const R2 = 'aaaaaaaa-0b7d-4c1e-9a55-0d9e8a7b6c5d'
  // Members record their files (fixRisk): a member with no file list needs a person's read (batchMemberNeed).
  const COPY = ['src/copy/home.ts']
  const folded = { attempts: [{ id: 'fa-1', report_id: R1, commit_sha: 'm1', files_changed: COPY }, { id: 'fa-2', report_id: R2, files_changed: COPY }], reviews: [{ fix_attempt_id: 'fa-1', verdict: 'hold' }, { fix_attempt_id: 'fa-2', verdict: 'merge' }] }
  /** A person's "fine" from a signed-in console, on the member's head (D22). */
  const fine = (attempt: string, head: string | null, over: Record<string, unknown> = {}) => ({ fix_attempt_id: attempt, outcome: 'fine', evidence: 'person_verified', head_sha: head, decided_at: '2026-12-05T07:00:00Z', ...over })
  // A batch of copy only, so a held member's ADR 0132 read is not in play unless a test asks for it.
  const lowFiles = [{ filename: 'src/copy/home.ts', status: 'modified', patch: '@@ -1 +1 @@\n+x' }]
  const fetchSpy = vi.fn(async () => new Response('[]', { status: 200 }))
  beforeEach(() => vi.stubGlobal('fetch', fetchSpy))
  afterEach(() => vi.unstubAllGlobals())

  it("holds when a folded fix's latest AI review said hold and no person decided, with a one-click way to decide", async () => {
    const d = fakeDb({ folded })
    const { gh } = fakeGithub({ files: lowFiles, pull: { open: true, draft: false, headSha: HEAD, body: `Release batch

Mushi report: ${R1}
Mushi report: ${R2}
` } })
    const [row] = await startPrCheck(d.db, deps(gh), ev)
    expect(row).toMatchObject({ status: 'done', outcome: 'hold' })
    const item = (row!.checks as Array<{ id: string; status: string; label: string; detail: string; evidence?: Record<string, unknown> }>).find((c) => c.id === 'folded_fixes')!
    expect(item).toMatchObject({ status: 'fail', label: 'Folded fixes: 1 of 2 held, no person decided', evidence: { heldAttemptIds: ['fa-1'] } })
    expect(item.detail).toContain('Decide it here: https://mushi.example/fixes?view=holds&project=p1&held=fa-1')
  })

  // D22 as changed by the lead, on the owner's delegation (2026-12-10): 202 held fixes shipped in batches with no person.
  it('a "Resolved" line explains and does not clear; a person\'s "fine" on the member\'s head does', async () => {
    const body = `Mushi report: ${R1}\nMushi report: ${R2}\nResolved 3f2c1a9e: the hold was about the copy; reworded and re-tested.`
    const run = async (decisions: Array<Record<string, unknown>>, o: { decisionsError?: boolean } = {}) => {
      const d = fakeDb({ folded, decisions, ...o })
      const [row] = await startPrCheck(d.db, deps(fakeGithub({ files: lowFiles, pull: { open: true, draft: false, headSha: HEAD, body } }).gh), ev)
      return row!
    }
    const resolvedOnly = await run([])
    expect(resolvedOnly).toMatchObject({ outcome: 'hold' })
    expect((resolvedOnly.checks as Array<{ id: string; detail: string }>).find((c) => c.id === 'folded_fixes')!.detail).toContain('it does not decide')
    expect(await run([fine('fa-1', 'm1')])).toMatchObject({ outcome: 'pass' })
    // On an older commit, from an automated console, or "needs a fix": still held.
    expect(await run([fine('fa-1', 'older')])).toMatchObject({ outcome: 'hold' })
    expect(await run([fine('fa-1', 'm1', { evidence: 'console_automation' })])).toMatchObject({ outcome: 'hold' })
    const needsFix = await run([fine('fa-1', 'm1', { outcome: 'needs_fix' })])
    expect((needsFix.checks as Array<{ id: string; label: string }>).find((c) => c.id === 'folded_fixes')!.label).toBe('Folded fixes: 1 of 2 a person said needs a fix')
    // Decisions Mushi cannot read (the migration not applied yet) are no decision: deny by default.
    expect(await run([fine('fa-1', 'm1')], { decisionsError: true })).toMatchObject({ outcome: 'hold' })
  })

  // ADR 0132 for batches: every one of the 202 held ships had no stored expectation, so no read was ever asked.
  it("a high-risk held member with no stored expectation needs a person's read of its diff, from its own files", async () => {
    const data = { attempts: [{ id: 'fa-1', report_id: R1, commit_sha: 'm1', pr_number: 421, files_changed: ['package.json', 'package-lock.json'] }], reviews: [{ fix_attempt_id: 'fa-1', verdict: 'hold' }] }
    const run = async (attention: Array<Record<string, unknown>>) => {
      const d = fakeDb({ folded: data, decisions: [fine('fa-1', 'm1')], attention })
      const [row] = await startPrCheck(d.db, deps(fakeGithub({ files: lowFiles, pull: { open: true, draft: false, headSha: HEAD, body: `Mushi report: ${R1}` } }).gh), ev)
      return (row!.checks as Array<{ id: string; status: string; label: string; detail: string }>).find((c) => c.id === 'folded_fixes')!
    }
    const unread = await run([])
    expect(unread).toMatchObject({ status: 'fail', label: 'Folded fixes: 1 of 1 not read by a person' })
    expect(unread.detail).toContain('touches dependencies')
    // A person's minute on the member's own head is the read.
    expect(await run([{ source: 'console_view', actor_kind: 'person', dwell_bucket: 'lt5m', state: null, head_sha: 'm1' }])).toMatchObject({ status: 'pass' })
    // Low-risk own files in a low-risk batch: no read needed.
    const low = { attempts: [{ ...data.attempts[0]!, files_changed: ['src/components/Button.tsx'] }], reviews: data.reviews }
    const [row] = await startPrCheck(fakeDb({ folded: low, decisions: [fine('fa-1', 'm1')] }).db, deps(fakeGithub({ files: lowFiles, pull: { open: true, draft: false, headSha: HEAD, body: `Mushi report: ${R1}` } }).gh), ev)
    expect((row!.checks as Array<{ id: string; status: string }>).find((c) => c.id === 'folded_fixes')).toMatchObject({ status: 'pass' })
    // No file list of its own: nothing to read the risk from, so a person reads it (lead 2026-12-10).
    const none = { attempts: [{ ...data.attempts[0]!, files_changed: [] }], reviews: data.reviews }
    const [blind] = await startPrCheck(fakeDb({ folded: none, decisions: [fine('fa-1', 'm1')] }).db, deps(fakeGithub({ files: lowFiles, pull: { open: true, draft: false, headSha: HEAD, body: `Mushi report: ${R1}` } }).gh), ev)
    const blindItem = (blind!.checks as Array<{ id: string; label: string; detail: string }>).find((c) => c.id === 'folded_fixes')!
    expect(blindItem.label).toBe('Folded fixes: 1 of 1 not read by a person')
    expect(blindItem.detail).toContain('files Mushi Mushi could not read')
    // A contract made from the file list (expectation-fill.ts) that says high gates; one that says medium leaves the batch's diff to decide.
    const fileListHigh = { attempts: [{ ...data.attempts[0]!, files_changed: null, expectation: { risk: 'high', riskAreas: ['payments'], from: 'file_list' } }], reviews: data.reviews }
    const [listed] = await startPrCheck(fakeDb({ folded: fileListHigh as never, decisions: [fine('fa-1', 'm1')] }).db, deps(fakeGithub({ files: lowFiles, pull: { open: true, draft: false, headSha: HEAD, body: `Mushi report: ${R1}` } }).gh), ev)
    expect((listed!.checks as Array<{ id: string; detail: string }>).find((c) => c.id === 'folded_fixes')!.detail).toContain('touches payments')
    const fileListMedium = { attempts: [{ ...data.attempts[0]!, files_changed: ['src/components/Button.tsx'], expectation: { risk: 'medium', riskAreas: [], from: 'file_list' } }], reviews: data.reviews }
    const [wide] = await startPrCheck(fakeDb({ folded: fileListMedium as never, decisions: [fine('fa-1', 'm1')] }).db, deps(fakeGithub({ pull: { open: true, draft: false, headSha: HEAD, body: `Mushi report: ${R1}` } }).gh), ev)
    // The batch here changes a server function, so it still needs the read: never looser than before.
    expect((wide!.checks as Array<{ id: string; label: string }>).find((c) => c.id === 'folded_fixes')).toMatchObject({ label: 'Folded fixes: 1 of 1 not read by a person' })
  })

  // S-D (audit-pipeline Critical #1): fold PRs carried ~90% of fix code past the quality gate.
  it("a fold holds while a member's quality gate held it unapproved, even when its AI review said merge; an approval clears it", async () => {
    const body = `Mushi report: ${R1}\nMushi report: ${R2}\nResolved 3f2c1a9e: reworded the copy and re-tested.`
    const run = async (approvedAt: string | null) => {
      const d = fakeDb({ folded, decisions: [fine('fa-1', 'm1')], quality: [{ fix_attempt_id: 'fa-2', verdict: 'hold', approved_at: approvedAt, evaluated_at: '2026-12-05T10:00:00Z' }] })
      const [row] = await startPrCheck(d.db, deps(fakeGithub({ files: lowFiles, pull: { open: true, draft: false, headSha: HEAD, body } }).gh), ev)
      return row!
    }
    const held = await run(null)
    expect(held).toMatchObject({ status: 'done', outcome: 'hold' })
    const item = (held.checks as Array<{ id: string; status: string; label: string; detail: string }>).find((c) => c.id === 'folded_fixes')!
    expect(item).toMatchObject({ status: 'fail', label: 'Folded fixes: 1 of 2 the quality gate held' })
    expect(item.detail).toContain('aaaaaaaa')
    expect(await run('2026-12-05T11:00:00Z')).toMatchObject({ outcome: 'pass' })
  })

  // Re-sample of 41 holds (lead 2026-12-07): folded fixes were right 4 of 9 times. The resolutions these
  // descriptions name are still read (they explain the batch to the person who decides); since D22 they do not clear.
  describe('false holds from the re-sample', () => {
    const pull = (body: string) => ({ open: true, draft: false, headSha: HEAD, body })
    const folded_ = (row: Record<string, unknown> | undefined) => (row!.checks as Array<{ id: string; status: string; label: string; detail: string }>).find((c) => c.id === 'folded_fixes')!
    const EXPLAINED = 'This pull request says how it was resolved'

    it('a hold on an older attempt of the same report is not the shipped fix (the-wanting-mind #505)', async () => {
      const data = { attempts: [{ id: 'new', report_id: R1, pr_number: null, created_at: '2026-11-30', files_changed: COPY }, { id: 'old', report_id: R1, pr_number: 202, created_at: '2026-10-20', files_changed: COPY }], reviews: [{ fix_attempt_id: 'old', verdict: 'hold' }] }
      const [row] = await startPrCheck(fakeDb({ folded: data }).db, deps(fakeGithub({ files: lowFiles, pull: pull(`Mushi report: ${R1}`) }).gh), ev)
      expect(folded_(row)).toMatchObject({ status: 'not_checked' })
      // The PR that names the held attempt's own PR ships that attempt: it still holds.
      const [named] = await startPrCheck(fakeDb({ folded: data }).db, deps(fakeGithub({ files: lowFiles, pull: pull(`Folds #202.\nMushi report: ${R1}`) }).gh), ev)
      expect(folded_(named)).toMatchObject({ status: 'fail' })
    })

    it("a resolution named by the member's PR number is read as the batch's explanation (the-wanting-mind #506, lets-talk #344, help-her-take-photo #433)", async () => {
      const data = { attempts: [{ id: 'm', report_id: R1, pr_number: 495, files_changed: COPY }], reviews: [{ fix_attempt_id: 'm', verdict: 'hold' }] }
      const run = async (body: string) => folded_((await startPrCheck(fakeDb({ folded: data }).db, deps(fakeGithub({ files: lowFiles, pull: pull(`Mushi report: ${R1}\n${body}`) }).gh), ev))[0])
      for (const line of ['| #495: author links 404 (Mushi review: Hold) | kept | correction commits a1b2c3 |', '| #495 heat badge | yes | Addresses Mushi review must-fix 1 and 2. |', '| Report | #495 change | Verdict |']) {
        const it1 = await run(line)
        expect(it1).toMatchObject({ status: 'fail' })
        expect(it1.detail).toContain(EXPLAINED)
      }
      // The member named without a word about its review, or another PR named with one, is no resolution.
      expect((await run('Folds #495 into this batch.')).detail).not.toContain(EXPLAINED)
      expect((await run('| #496: other change (Mushi review: Hold) | kept |')).detail).not.toContain(EXPLAINED)
    })

    it('reads the description of a draft fold this one points to (glot.it #1710)', async () => {
      const data = { attempts: [{ id: 'm', report_id: R1, pr_number: 1705, files_changed: COPY }], reviews: [{ fix_attempt_id: 'm', verdict: 'hold' }] }
      const body = `Mushi report: ${R1}\n| merges + corrections | Everything from draft #1709. See #1709 for the per-member review table. |`
      const draft = `Resolved 3f2c1a9e: must-fix 1 was overruled by the lead; must-fix 2 is done in 5a7eb60.`
      const [row] = await startPrCheck(fakeDb({ folded: data }).db, deps(fakeGithub({ files: lowFiles, pull: pull(body), pulls: { 1709: draft } }).gh), ev)
      expect(folded_(row).detail).toContain(EXPLAINED)
      const [bare] = await startPrCheck(fakeDb({ folded: data }).db, deps(fakeGithub({ files: lowFiles, pull: pull(body), pulls: { 1709: 'No resolution here.' } }).gh), ev)
      expect(folded_(bare).detail).not.toContain(EXPLAINED)
    })
  })

  // 2026-12-07: batch #1418 changed every file of held fix #1414 and listed nothing ("Folded fixes:
  // none listed"); #1414 was closed as folded after the merge (fold-holds.ts).
  describe('a held fix the batch carries without listing it', () => {
    const R = '156e1414-213b-4c6c-b598-cc770b639f75'
    const memberFiles = ['apps/admin/src/components/security/DriftMigration.tsx', 'apps/admin/src/lib/securityCheckView.ts', 'apps/admin/src/pages/SecurityPage.tsx']
    const batchFiles = [...memberFiles, 'apps/admin/src/components/security/FindingDrawer.tsx'].map((filename) => ({ filename, status: 'modified', patch: '@@ -1 +1 @@\n+y' }))
    const open1414 = { id: 'fa-1414', report_id: R, pr_number: 1414, pr_url: 'https://github.com/kensaurus/mushi-mushi/pull/1414', pr_state: 'open', merged_at: null, shipped_at: null, updated_at: '2026-12-05T07:00:00Z', commit_sha: 'h1414' }
    const held = { attempts: [], reviews: [{ fix_attempt_id: 'fa-1414', verdict: 'hold' }] }
    const item = async (body: string, o: { openFixes?: Array<Record<string, unknown>>; reviews?: Array<{ fix_attempt_id: string; verdict: string }>; prFiles?: string[]; attempts?: Array<{ id: string; report_id: string; pr_number?: number | null; commit_sha?: string; files_changed?: string[] }>; decisions?: Array<Record<string, unknown>> } = {}) => {
      const d = fakeDb({ folded: { attempts: o.attempts ?? held.attempts, reviews: o.reviews ?? held.reviews }, openFixes: o.openFixes ?? [open1414], decisions: o.decisions })
      const { gh } = fakeGithub({ files: batchFiles, prFiles: { 1414: o.prFiles ?? memberFiles }, pull: { open: true, draft: false, headSha: HEAD, body } })
      const [row] = await startPrCheck(d.db, deps(gh), ev)
      return (row!.checks as Array<{ id: string; status: string; label: string; detail: string; evidence?: Record<string, unknown> }>).find((c) => c.id === 'folded_fixes')!
    }

    it('holds, naming the fix and both ways out', async () => {
      const it1 = await item('Release 13: console batch.')
      expect(it1).toMatchObject({ status: 'fail', label: 'Folded fixes: 1 held fix not listed', evidence: { heldAttemptIds: ['fa-1414'] } })
      expect(it1.detail).toContain('#1414 (report 156e1414)')
      expect(it1.detail).toContain(`Mushi report: ${R}`)
      expect(it1.detail).toContain('Not in this batch: #1414')
      expect(it1.detail).toContain('held=fa-1414')
    })

    it('"Not in this batch: #1414" sets it aside', async () => {
      expect(await item('Release 13.\nNot in this batch: #1414')).toMatchObject({ status: 'not_needed' })
    })

    it('listed, it is an ordinary member: a "Resolved" line does not clear it, a person does', async () => {
      const body = `Mushi report: ${R}\nResolved 156e1414: Copy writes the stored draft; the owner chose that on 2026-12-07.`
      const attempts = [{ id: 'fa-1414', report_id: R, pr_number: 1414, commit_sha: 'h1414', files_changed: memberFiles }]
      expect(await item(body, { attempts })).toMatchObject({ status: 'fail', label: 'Folded fixes: 1 of 1 held, no person decided' })
      expect(await item(body, { attempts, decisions: [fine('fa-1414', 'h1414')] })).toMatchObject({ status: 'pass' })
    })

    // 2026-12-12: the-wanting-mind #515, a console SDK upgrade (package.json + lockfile), failed
    // "Folded fixes: 1 of 1 not read by a person" for a held cross-spawn bump (#484, lockfile only)
    // that it did not contain: the lockfile's name matched, its lines did not.
    it('an SDK upgrade does not carry a lockfile-only held fix whose lines it does not add', async () => {
      const lock = 'package-lock.json'
      const upgrade = [{ filename: 'package.json', status: 'modified', patch: '@@ -1 +1 @@\n+"@mushi-mushi/web": "^1.47.0"' }, { filename: lock, status: 'modified', patch: '@@ -40 +40 @@\n+      "version": "1.47.0",' }]
      const d = fakeDb({ folded: held, openFixes: [open1414] })
      const { gh } = fakeGithub({ files: upgrade, prFiles: { 1414: [lock] }, prPatches: { 1414: { [lock]: '@@ -10 +10 @@\n+      "version": "7.1.0",' } }, pull: { open: true, draft: false, headSha: HEAD, body: 'Bump Mushi Mushi SDK.' } })
      const [row] = await startPrCheck(d.db, deps(gh), ev)
      expect((row!.checks as Array<{ id: string; status: string }>).find((c) => c.id === 'folded_fixes')).toMatchObject({ status: 'not_needed' })
      // The same held fix is still named when the batch does add its lines.
      const withFix = [...upgrade.slice(0, 1), { filename: lock, status: 'modified', patch: '@@ -40 +40 @@\n+      "version": "1.47.0",\n+      "version": "7.1.0",' }]
      const g2 = fakeGithub({ files: withFix, prFiles: { 1414: [lock] }, prPatches: { 1414: { [lock]: '@@ -10 +10 @@\n+      "version": "7.1.0",' } }, pull: { open: true, draft: false, headSha: HEAD, body: 'Bump Mushi Mushi SDK.' } })
      const [row2] = await startPrCheck(fakeDb({ folded: held, openFixes: [open1414] }).db, deps(g2.gh), ev)
      expect((row2!.checks as Array<{ id: string; status: string }>).find((c) => c.id === 'folded_fixes')!.status).toBe('fail')
    })

    it('a high-risk unlisted member needs a read of its own diff too', async () => {
      const files = ['src/lib/auth/session.ts']
      const highBatch = files.map((filename) => ({ filename, status: 'modified', patch: '@@ -1 +1 @@\n+y' }))
      const d = fakeDb({ folded: held, openFixes: [open1414], decisions: [fine('fa-1414', 'h1414')] })
      const { gh } = fakeGithub({ files: highBatch, prFiles: { 1414: files }, pull: { open: true, draft: false, headSha: HEAD, body: 'Release.' } })
      const [row] = await startPrCheck(d.db, deps(gh), ev)
      expect((row!.checks as Array<{ id: string; label: string }>).find((c) => c.id === 'folded_fixes')).toMatchObject({ label: 'Folded fixes: 1 of 1 not read by a person' })
    })

    it('a fix the review passed, a fix with a file the batch does not touch, or another repo is not named', async () => {
      expect(await item('Release.', { reviews: [{ fix_attempt_id: 'fa-1414', verdict: 'merge' }] })).toMatchObject({ status: 'not_needed' })
      expect(await item('Release.', { prFiles: [...memberFiles, 'apps/admin/src/pages/Other.tsx'] })).toMatchObject({ status: 'not_needed' })
      expect(await item('Release.', { openFixes: [{ ...open1414, pr_url: 'https://github.com/someone/else/pull/1414' }] })).toMatchObject({ status: 'not_needed' })
      // Closed more than a week ago without shipping: an old rejected fix, not this batch's member.
      expect(await item('Release.', { openFixes: [{ ...open1414, pr_state: 'closed', updated_at: '2026-11-20T00:00:00Z' }] })).toMatchObject({ status: 'not_needed' })
    })
  })
})

describe('mushiCheckMergeRefusals (every merge path)', () => {
  const merge = async (o: { mode?: string; row?: Record<string, unknown> | null; service?: boolean; files?: string[] | null }) => {
    const { mushiCheckMergeRefusals } = await import('../../supabase/functions/_shared/pr-check-read.ts')
    const { db } = createFakeDb((q: FakeQuery) => {
      if (q.table === 'project_settings') return { data: { pr_check_mode: o.mode ?? 'block' } }
      if (q.table === 'pr_checks') return { data: o.row ?? null }
      return { data: null }
    })
    return mushiCheckMergeRefusals(db, { projectId: 'p1', repo: 'Kensaurus/Hhtp', number: 397, headSha: HEAD, service: o.service ?? false, files: async () => (o.files === undefined ? ['src/a.ts'] : o.files) })
  }

  it('Mushi never merges a CI or workflow change on its own, in any mode', async () => {
    const r = await merge({ service: true, mode: 'off', files: ['.github/workflows/release-mobile.yml', 'src/a.ts'] })
    expect(r).toEqual([expect.objectContaining({ code: 'CI_CONFIG_NEEDS_PERSON' })])
    expect(r[0]!.message).toContain('.github/workflows/release-mobile.yml')
    // It cannot list the files: it does not guess.
    expect((await merge({ service: true, mode: 'off', files: null }))[0]).toMatchObject({ code: 'CI_CONFIG_NEEDS_PERSON' })
    // A person merging is held by the check itself, not by this rule.
    expect(await merge({ service: false, mode: 'off', files: ['.github/workflows/x.yml'] })).toEqual([])
  })

  it('in block mode a held, unchecked or running head stops every merge, and only the check override lifts it', async () => {
    const hold = await merge({ row: { outcome: 'hold', status: 'done', override_reason: null } })
    expect(hold).toEqual([expect.objectContaining({ code: 'MUSHI_CHECK_HOLD', overridable: false })])
    expect((await merge({ row: { outcome: 'not_checked', status: 'done', override_reason: null } }))[0]).toMatchObject({ code: 'MUSHI_CHECK_HOLD' })
    expect((await merge({ row: { outcome: 'pass', status: 'waiting', override_reason: null } }))[0]).toMatchObject({ code: 'MUSHI_CHECK_HOLD' })
    expect(await merge({ row: { outcome: 'hold', status: 'done', override_reason: 'looked myself' } })).toEqual([])
    expect(await merge({ row: { outcome: 'pass', status: 'done', override_reason: null } })).toEqual([])
    expect(await merge({ mode: 'warn', row: { outcome: 'hold', status: 'done', override_reason: null } })).toEqual([])
  })

  it('Mushi merging on its own waits for a check of this exact head; a person does not', async () => {
    expect((await merge({ service: true, row: null }))[0]).toMatchObject({ code: 'MUSHI_CHECK_NOT_RUN' })
    expect(await merge({ service: false, row: null })).toEqual([])
  })
})

describe('Check again and Check this pull request now', () => {
  it('Check again never waits on a capture that already failed for this head (retryFailed)', async () => {
    const d = fakeDb({ serve: 'npm run dev', row: { id: 'chk-1', project_id: 'p1', repo: 'kensaurus/mushi-mushi', pr_number: 1390, head_sha: HEAD, status: 'done', outcome: 'not_checked', from_fork: false, check_run_id: 555 } })
    const { gh } = fakeGithub({ files: [{ filename: 'apps/admin/src/pages/Home.tsx', status: 'modified', patch: '@@ -1 +1 @@\n+<p>Hi</p>' }] })
    await recheckPrCheck(d.db, deps(gh), 'chk-1')
    expect(queued.calls[0]).toMatchObject({ prCheckId: 'chk-1', retryFailed: true })
    expect(d.row()).toMatchObject({ status: 'waiting' })
  })

  it('the webhook path reuses an earlier capture of the head (no retryFailed)', async () => {
    const d = fakeDb({ serve: 'npm run dev' })
    const { gh } = fakeGithub({ files: [{ filename: 'apps/admin/src/pages/Home.tsx', status: 'modified', patch: '@@ -1 +1 @@\n+<p>Hi</p>' }] })
    await startPrCheck(d.db, deps(gh), ev)
    expect(queued.calls[0]).toMatchObject({ retryFailed: false })
  })

  it('checks a PR that was open before Mushi check was on, from its current head', async () => {
    const d = fakeDb()
    const { gh, calls } = fakeGithub()
    const out = await checkPullNow(d.db, deps(gh), { projectId: 'p1', repo: 'kensaurus/mushi-mushi', prNumber: 1391 })
    expect(out).toMatchObject({ ok: true, row: { pr_number: 1391, head_sha: HEAD, status: 'done', outcome: 'pass' } })
    expect(calls.map((c) => c.op)).toEqual(['create', 'update'])
  })

  it('says why it cannot: off, a draft, a closed PR', async () => {
    const { gh } = fakeGithub()
    expect(await checkPullNow(fakeDb({ mode: 'off' }).db, deps(gh), { projectId: 'p1', repo: 'kensaurus/mushi-mushi', prNumber: 1 })).toMatchObject({ ok: false, code: 'OFF' })
    expect(await checkPullNow(fakeDb().db, deps(fakeGithub({ pull: { open: true, draft: true, headSha: HEAD } }).gh), { projectId: 'p1', repo: 'kensaurus/mushi-mushi', prNumber: 1 })).toMatchObject({ ok: false, code: 'DRAFT' })
    expect(await checkPullNow(fakeDb().db, deps(fakeGithub({ pull: { open: false, draft: false, headSha: HEAD } }).gh), { projectId: 'p1', repo: 'kensaurus/mushi-mushi', prNumber: 1 })).toMatchObject({ ok: false, code: 'NOT_OPEN' })
  })
})

describe('overridePrCheck', () => {
  const held = { id: 'chk-1', project_id: 'p1', repo: 'kensaurus/mushi-mushi', pr_number: 1390, head_sha: HEAD, status: 'done', outcome: 'hold', checks: [], reasons: ['A framed box inside another framed box.'], check_run_id: 555, override_reason: null, overridden_at: null }

  it('lets this one head merge with a reason, and re-posts the check as success', async () => {
    const d = fakeDb({ row: held })
    const { gh, calls } = fakeGithub()
    const out = await overridePrCheck(d.db, deps(gh), { checkId: 'chk-1', userId: 'u1', reason: 'The nested box is a code well' })
    expect(out.ok).toBe(true)
    expect(d.row()).toMatchObject({ override_by: 'u1', override_reason: 'The nested box is a code well', overridden_at: NOW.toISOString() })
    expect(calls.at(-1)!.body).toMatchObject({ conclusion: 'success' })
    expect(String((calls.at(-1)!.body!.output as { title: string }).title)).toBe('Overridden by an owner: The nested box is a code well')
  })

  it('needs a reason, and there is nothing to override on a pass', async () => {
    const { gh } = fakeGithub()
    expect(await overridePrCheck(fakeDb({ row: held }).db, deps(gh), { checkId: 'chk-1', userId: 'u1', reason: 'ok' })).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' })
    expect(await overridePrCheck(fakeDb({ row: { ...held, outcome: 'pass' } }).db, deps(gh), { checkId: 'chk-1', userId: 'u1', reason: 'because' })).toMatchObject({ ok: false, code: 'NOTHING_TO_OVERRIDE' })
  })
})

describe('an override carries to a new head with the same flagged lines', () => {
  const OLD = 'b'.repeat(40)
  const REQUIRED = 'alter table public.t add column note text not null;'
  const ddl = (pad: number, stmt: string) => [{
    filename: 'supabase/migrations/20261205000000_note.sql',
    status: 'added',
    patch: [`@@ -0,0 +1,${1 + pad} @@`, ...Array.from({ length: pad }, () => '+-- note'), `+${stmt}`].join('\n'),
  }]
  /** The overridden earlier head: checked as the PR first looked, then a person's override. */
  async function overriddenHead(stmt: string) {
    const d = fakeDb()
    const [row] = await startPrCheck(d.db, deps(fakeGithub({ files: ddl(0, stmt) }).gh), { ...ev, headSha: OLD })
    expect(row).toMatchObject({ outcome: 'hold' })
    return { head_sha: OLD, checks: row!.checks, override_by: 'u1', override_reason: 'Scoped to this app, checked by hand', overridden_at: '2026-12-05T07:00:00Z' }
  }

  it('same rule, file and line text after a main refresh (line moved): carried, with the reason shown', async () => {
    const prior = await overriddenHead(REQUIRED)
    const d = fakeDb({ prior, ring: 0 })
    const { gh, calls } = fakeGithub({ files: ddl(2, REQUIRED) })
    const [row] = await startPrCheck(d.db, deps(gh), ev)
    expect(row).toMatchObject({ outcome: 'hold', override_by: 'u1', override_reason: 'Carried from bbbbbbb: Scoped to this app, checked by hand' })
    expect(calls.at(-1)!.body).toMatchObject({ conclusion: 'success' })
    const out = calls.at(-1)!.body!.output as { title: string; summary: string }
    expect(out.title).toContain('Scoped to this app, checked by hand')
    expect(out.summary).toContain('carried from an earlier head')
  })

  it('outside the override_carry_forward ring the same lines are checked afresh, as before', async () => {
    const prior = await overriddenHead(REQUIRED)
    const [row] = await startPrCheck(fakeDb({ prior, ring: 1 }).db, deps(fakeGithub({ files: ddl(2, REQUIRED) }).gh), ev)
    expect(row).toMatchObject({ outcome: 'hold', override_reason: null })
  })

  it('one changed flagged line: held again', async () => {
    const prior = await overriddenHead(REQUIRED)
    const d = fakeDb({ prior, ring: 0 })
    const { gh, calls } = fakeGithub({ files: ddl(0, 'alter table public.t add column other text not null;') })
    const [row] = await startPrCheck(d.db, deps(gh), ev)
    expect(row).toMatchObject({ outcome: 'hold', override_reason: null })
    expect(calls.at(-1)!.body).toMatchObject({ conclusion: 'failure' })
  })

  // The case the carry is for: a person overrode a hold, then merged the base branch into the PR.
  // The new head is a merge commit whose own diff (against its stored base sha) also lists the base
  // branch's files; the check reads base_ref...head, so only the PR's lines are compared.
  it("a refresh merge from main: main's files never enter, the overridden lines carry", async () => {
    const prior = await overriddenHead(REQUIRED)
    const d = fakeDb({ prior, ring: 0 })
    const { gh, calls, ranges } = fakeGithub()
    const prFiles = ddl(4, REQUIRED)
    const mainFiles = [{ filename: 'supabase/migrations/20261207_main_only.sql', status: 'added', patch: '@@ -0,0 +1 @@\n+drop table if exists public.audit_old;' }]
    gh.listFiles = async (_t, _r, _n, range) => {
      ranges.push(range)
      return { files: range ? prFiles : [...prFiles, ...mainFiles], complete: true }
    }
    const [row] = await startPrCheck(d.db, deps(gh), { ...ev, headSha: 'c'.repeat(40) })
    expect(ranges.at(-1)).toEqual({ baseRef: 'master', headSha: 'c'.repeat(40) })
    expect(row).toMatchObject({ outcome: 'hold', override_by: 'u1', override_reason: 'Carried from bbbbbbb: Scoped to this app, checked by hand' })
    expect(JSON.stringify(row!.checks)).not.toContain('main_only')
    expect(calls.at(-1)!.body).toMatchObject({ conclusion: 'success' })
  })
})

describe('prCheckBlocksMerge (the console Merge button)', () => {
  it('stops a held, unchecked or running head in block mode only, and never an overridden one', async () => {
    const { prCheckBlocksMerge } = await import('../../supabase/functions/_shared/pr-check-read.ts')
    expect(prCheckBlocksMerge({ outcome: 'hold', status: 'done', override_reason: null }, 'block')).toContain('holds this head')
    expect(prCheckBlocksMerge({ outcome: 'not_checked', status: 'done', override_reason: null }, 'block')).toContain('could not check')
    expect(prCheckBlocksMerge({ outcome: 'not_checked', status: 'waiting', override_reason: null }, 'block')).toContain('still running')
    expect(prCheckBlocksMerge({ outcome: 'hold', status: 'done', override_reason: null }, 'warn')).toBeNull()
    expect(prCheckBlocksMerge({ outcome: 'hold', status: 'done', override_reason: 'looked myself' }, 'block')).toBeNull()
    expect(prCheckBlocksMerge({ outcome: 'pass', status: 'done', override_reason: null }, 'block')).toBeNull()
    expect(prCheckBlocksMerge(null, 'block')).toBeNull()
  })
})

describe('sweepPrChecks', () => {
  const waiting = { id: 'chk-1', project_id: 'p1', repo: 'kensaurus/mushi-mushi', pr_number: 1390, head_sha: HEAD, status: 'waiting', outcome: 'not_checked', checks: [], reasons: [], ui_touched: true, screens_run_id: 'run-1', check_run_id: 555, updated_at: '2026-12-05T07:00:00Z', override_reason: null }
  const uiFiles = [{ filename: 'apps/admin/src/pages/Home.tsx', status: 'modified', patch: '@@ -1 +1 @@\n+<p>Hi</p>' }]

  it('ends a capture no worker took in 3 hours: the run fails, the check is Not checked and says what to start', async () => {
    const d = fakeDb({ row: waiting, capture: { status: 'queued', started_at: '2026-12-05T04:00:00Z' } })
    const { gh, calls } = fakeGithub({ files: uiFiles })
    const r = await sweepPrChecks(d.db, deps(gh))
    expect(r).toMatchObject({ expired: 1, finished: 1 })
    expect(findQueries(d.queries, 'ux_runs', 'update')[0]!.payload).toMatchObject({ status: 'failed' })
    expect(d.row()).toMatchObject({ status: 'done', outcome: 'not_checked' })
    expect((d.row()!.reasons as string[]).join(' ')).toContain('No worker of this app took the screen capture within 3 hours')
    expect(calls.at(-1)!.body).toMatchObject({ conclusion: 'action_required' })
  })

  // ADR 0129, r13 (pipeline-rethink review 1): the sweep and a restarted run have no GitHub event, so
  // they read the branch. Before r13 an agent branch under the owner login read as a person (a note).
  const guards = [{ id: 'g1', report_id: 'r1', test_path: 'e2e/pay.spec.ts', reports: { summary: 'Checkout double charge' } }]
  const skipGuard = [{ filename: 'e2e/pay.spec.ts', status: 'modified', patch: ['@@ -1 +1 @@', "-test('pays once', async () => {", "+test.skip('pays once', async () => {"].join('\n') }]
  const guardItem = (row: Record<string, unknown> | null) => (row!.checks as Array<{ id: string; status: string }>).find((c) => c.id === 'guards')
  const pullOn = (headRef: string) => ({ open: true, draft: false, headSha: HEAD, headRef, baseRef: 'master', title: 'fix checkout', author: 'kenji', fromFork: false })

  it('ADR 0129: the sweep reads the branch, so a cursor/ branch under the owner login holds on a weakened guard', async () => {
    const d = fakeDb({ row: { ...waiting, author: 'kenji' }, ring: 0, guards, capture: { status: 'failed', started_at: '2026-12-05T07:00:00Z', detail: 'capture failed' } })
    await sweepPrChecks(d.db, deps(fakeGithub({ files: skipGuard, pull: pullOn('cursor/fix-checkout-1a2b') }).gh))
    expect(guardItem(d.row())).toMatchObject({ status: 'fail' })
    resetRolloutCache()
    const own = fakeDb({ row: { ...waiting, author: 'kenji' }, ring: 0, guards, capture: { status: 'failed', started_at: '2026-12-05T07:00:00Z', detail: 'capture failed' } })
    await sweepPrChecks(own.db, deps(fakeGithub({ files: skipGuard, pull: pullOn('feat/new-checkout') }).gh))
    expect(guardItem(own.row())).toMatchObject({ status: 'pass' })
  })

  it('ADR 0129: a restarted run reads the branch too (claude/ under the owner login holds)', async () => {
    const stale = { ...waiting, status: 'running', author: 'kenji', updated_at: '2026-12-05T07:00:00Z', screens_run_id: null }
    const d = fakeDb({ row: stale, ring: 0, guards })
    await sweepPrChecks(d.db, deps(fakeGithub({ files: skipGuard, pull: pullOn('claude/fix-checkout') }).gh))
    expect(guardItem(d.row())).toMatchObject({ status: 'fail' })
  })

  describe('a worker that was cut, or that failed (ADR 0157)', () => {
    const KEY = 'pr-check:chk-1'
    const at = (iso: string, gh: Github) => ({ ...deps(gh), now: new Date(iso) })
    const running = { ...waiting, status: 'running', updated_at: '2026-12-05T07:00:00Z', screens_run_id: null }
    /** The platform ends the worker at this call: nothing after it runs, not even its end. */
    const cutAt = async (d: ReturnType<typeof fakeDb>, gh: Github, op: 'listFiles' | 'updateCheck') => {
      let reached = () => {}
      const there = new Promise<void>((r) => { reached = r })
      void sweepPrChecks(d.db, deps({ ...gh, [op]: () => { reached(); return new Promise(() => {}) } }))
      await there
      d.marks.cut(KEY)
    }

    it('cut twice in a row: Not checked with the reason, on GitHub too, and the change is not read a third time', async () => {
      const d = fakeDb({ row: { ...running } })
      const { gh, calls } = fakeGithub()
      await cutAt(d, gh, 'listFiles')
      expect(d.row()).toMatchObject({ status: 'running' })
      expect(calls.every((c) => c.body!.status === 'in_progress')).toBe(true)
      await cutAt(d, gh, 'listFiles')
      let read = 0
      const r = await sweepPrChecks(d.db, deps({ ...gh, listFiles: async () => { read++; return null } }))
      expect(r).toMatchObject({ finished: 1, restarted: 0 })
      expect(read).toBe(0)
      expect(d.row()).toMatchObject({ status: 'done', outcome: 'not_checked' })
      expect((d.row()!.reasons as string[]).at(-1)).toContain('needed more computing time than one step gets, twice in a row')
      expect(calls.at(-1)!.body).toMatchObject({ status: 'completed', conclusion: 'action_required' })
      expect(d.marks.all()).toEqual([])
    })

    it('cut once: the same check goes on in parts and ends as if nothing had happened', async () => {
      const d = fakeDb({ row: { ...running } })
      const { gh, calls } = fakeGithub()
      await cutAt(d, gh, 'listFiles')
      let r = await sweepPrChecks(d.db, deps(gh))
      let parts = 0
      while (r.more && parts < 9) { parts += r.parts; r = await sweepPrChecks(d.db, deps(gh)) }
      expect(parts).toBe(2)
      expect(d.row()).toMatchObject({ status: 'done', outcome: 'pass' })
      expect(calls.at(-1)!.body).toMatchObject({ status: 'completed', conclusion: 'success' })
    })

    it('a hold found before the cuts stays a hold', async () => {
      const checks = [{ id: 'folded_fixes', status: 'fail', label: 'Fixes: 1 held', detail: 'Fix 1 is held.' }, { id: 'screens', status: 'not_checked', label: 'Screens: waiting', detail: 'Waiting.' }]
      const d = fakeDb({ row: { ...waiting, checks }, capture: { status: 'done', started_at: '2026-12-05T07:00:00Z', finished_at: '2026-12-05T07:50:00Z' } })
      const { gh, calls } = fakeGithub()
      await cutAt(d, gh, 'listFiles')
      await cutAt(d, gh, 'listFiles')
      await sweepPrChecks(d.db, deps(gh))
      expect(d.row()).toMatchObject({ status: 'done', outcome: 'hold' })
      expect((d.row()!.reasons as string[])[0]).toBe('Fix 1 is held.')
      expect((d.row()!.checks as Array<{ id: string; label: string }>)[1]).toMatchObject({ id: 'screens', label: 'Screens: not compared' })
      expect(calls.at(-1)!.body).toMatchObject({ status: 'completed', conclusion: 'failure' })
    })

    it('cut after the result was stored and before GitHub had it: the stored result is posted, nothing is read again', async () => {
      const d = fakeDb({ row: { ...running } })
      const { gh, calls } = fakeGithub()
      let posts = 0
      // The first post says "in progress"; the worker ends at the second, the result.
      const last = { ...gh, updateCheck: (...a: Parameters<Github['updateCheck']>) => (++posts === 1 ? gh.updateCheck(...a) : new Promise<never>(() => {})) }
      void sweepPrChecks(d.db, deps(last))
      await vi.waitFor(() => expect(posts).toBe(2))
      d.marks.cut(KEY)
      expect(d.row()).toMatchObject({ status: 'done', outcome: 'pass' })
      expect(calls.at(-1)!.body).toMatchObject({ status: 'in_progress' })
      let read = 0
      expect(await sweepPrChecks(d.db, deps({ ...gh, listFiles: async () => { read++; return null } }))).toMatchObject({ finished: 1 })
      expect(read).toBe(0)
      expect(calls.at(-1)!.body).toMatchObject({ status: 'completed', conclusion: 'success' })
      expect(d.marks.all()).toEqual([])
    })

    it('an error in good order is never a cut: tried again after 5 minutes, given up after 3 hours with its own reason', async () => {
      const d = fakeDb({ row: { ...running } })
      const { gh, calls } = fakeGithub()
      const down = { ...gh, listFiles: async () => { throw new Error('GitHub answered 503') } }
      expect(await sweepPrChecks(d.db, at('2026-12-05T08:00:00Z', down))).toMatchObject({ failed: 1, finished: 0, more: false })
      expect(await sweepPrChecks(d.db, at('2026-12-05T08:02:00Z', down))).toMatchObject({ failed: 0 })
      for (const t of ['08:10', '08:20', '10:50']) expect(await sweepPrChecks(d.db, at(`2026-12-05T${t}:00Z`, down))).toMatchObject({ failed: 1 })
      expect(d.marks.get(KEY)).toMatchObject({ cuts: 0, payload: { failing: { since: '2026-12-05T08:00:00.000Z', at: '2026-12-05T10:50:00.000Z' } } })
      expect(d.row()).toMatchObject({ status: 'running' })
      await sweepPrChecks(d.db, at('2026-12-05T11:00:00Z', down))
      expect(d.row()).toMatchObject({ status: 'done', outcome: 'not_checked' })
      expect((d.row()!.reasons as string[]).at(-1)).toContain('failed at every try for 3 hours')
      expect(calls.at(-1)!.body).toMatchObject({ status: 'completed' })
    })

    it('the webhook could not claim its check: it is left running, and a pass 15 minutes later does it', async () => {
      const claimDown = { is: true }
      const d = fakeDb({ claimDown })
      const { gh, calls, ranges } = fakeGithub()
      const start = '2026-12-05T08:00:00Z'
      await expect(startPrCheck(d.db, at(start, gh), ev)).rejects.toThrow('not claimed: upstream request timeout')
      expect(d.row()).toMatchObject({ status: 'running' })
      expect([d.marks.all(), calls, ranges]).toEqual([[], [], []])
      claimDown.is = false
      expect(await sweepPrChecks(d.db, at('2026-12-05T08:14:00Z', gh))).toMatchObject({ restarted: 0 })
      expect(d.row()).toMatchObject({ status: 'running' })
      expect(await sweepPrChecks(d.db, at('2026-12-05T08:15:00Z', gh))).toMatchObject({ restarted: 1, failed: 0 })
      expect(d.row()).toMatchObject({ status: 'done', outcome: 'pass' })
      expect(calls.at(-1)!.body).toMatchObject({ status: 'completed', conclusion: 'success' })
      expect(d.marks.all()).toEqual([])
    })

    it('a pass that cannot claim starts nothing either, and a later one does it', async () => {
      const claimDown = { is: true }
      const d = fakeDb({ claimDown, row: { ...running } })
      const { gh, ranges } = fakeGithub()
      expect(await sweepPrChecks(d.db, at('2026-12-05T08:00:00Z', gh))).toMatchObject({ failed: 1, restarted: 0 })
      expect(ranges).toEqual([])
      claimDown.is = false
      expect(await sweepPrChecks(d.db, at('2026-12-05T08:15:00Z', gh))).toMatchObject({ failed: 0, restarted: 1 })
      expect(d.row()).toMatchObject({ status: 'done', outcome: 'pass' })
    })

    it('Check again while another worker has the check starts no second one and says it is running', async () => {
      const d = fakeDb({ row: { ...running, status: 'done', outcome: 'hold' } })
      const { gh, calls, ranges } = fakeGithub()
      d.marks.hold(KEY, 'chk-1', true)
      expect(await recheckPrCheck(d.db, deps(gh), 'chk-1')).toMatchObject({ id: 'chk-1', status: 'running' })
      expect(await checkPullNow(d.db, deps(gh), { projectId: 'p1', repo: ev.repo, prNumber: 1390 })).toMatchObject({ ok: true, row: { status: 'running' } })
      expect([calls, ranges]).toEqual([[], []])
      // Stored too, since the console reads the row again; and noted, so it is done once more after that worker.
      expect(d.row()).toMatchObject({ status: 'running' })
      expect(d.marks.get(KEY)).toMatchObject({ run: 'other', again: true })
      d.marks.cut(KEY)
      let r = await sweepPrChecks(d.db, deps(gh))
      for (let n = 0; r.more && n < 9; n++) r = await sweepPrChecks(d.db, deps(gh))
      expect(d.row()).toMatchObject({ status: 'done', outcome: 'pass' })
    })

    it.each([
      ['Check again', (d: ReturnType<typeof fakeDb>, gh: Github, t: string) => recheckPrCheck(d.db, at(t, gh), 'chk-1')],
      ["a person's decision", (d: ReturnType<typeof fakeDb>, gh: Github, t: string) => checkPullNow(d.db, at(t, gh), { projectId: 'p1', repo: ev.repo, prNumber: 1390 })],
    ])('%s could not claim a finished check: it is not lost, a pass 15 minutes later does it', async (_who, ask) => {
      const claimDown = { is: true }
      const d = fakeDb({ claimDown, row: { ...running, status: 'done', outcome: 'hold' } })
      const { gh, ranges } = fakeGithub()
      await expect(ask(d, gh, '2026-12-05T08:00:00Z')).rejects.toThrow('not claimed')
      expect(d.row()).toMatchObject({ status: 'running' })
      claimDown.is = false
      expect(await sweepPrChecks(d.db, at('2026-12-05T08:15:00Z', gh))).toMatchObject({ restarted: 1, failed: 0 })
      expect(d.row()).toMatchObject({ status: 'done', outcome: 'pass' })
      expect(ranges).toHaveLength(1)
    })

    it('two sweeps at the same time read the change once', async () => {
      const d = fakeDb({ row: { ...running } })
      const { gh, ranges } = fakeGithub()
      const both = await Promise.all([sweepPrChecks(d.db, deps(gh)), sweepPrChecks(d.db, deps(gh))])
      expect(both.map((r) => r.restarted).sort()).toEqual([0, 1])
      expect(d.row()).toMatchObject({ status: 'done' })
      expect(ranges).toHaveLength(1)
    })

    it("a person's decision made while the check runs is in its final result", async () => {
      const files = [{ filename: 'src/pay.ts', status: 'modified', patch: '@@ -1 +1 @@\n+pay()' }]
      const R1 = '11111111-1111-4111-8111-111111111111'
      const decisions: Array<Record<string, unknown>> = []
      const d = fakeDb({ row: { ...running }, decisions, folded: { attempts: [{ id: 'fix-1', report_id: R1, pr_number: 77, commit_sha: HEAD, files_changed: ['src/pay.ts'] }], reviews: [{ fix_attempt_id: 'fix-1', verdict: 'hold' }] } })
      const { gh } = fakeGithub({ files, pull: { open: true, draft: false, headSha: HEAD, headRef: 'release/x', baseRef: 'master', title: 'batch', author: 'kenji', fromFork: false, body: `Mushi report: ${R1}` } })
      let decided = false
      const list = gh.listFiles
      let readPulls = 0
      const slow: Github = {
        ...gh,
        listFiles: async (...a) => list(...a),
        updateCheck: async (...a) => {
          // The held fixes are read; now a person decides, and the console asks for a fresh check.
          if (!decided && a[3].status === 'completed') {
            decided = true
            decisions.push({ attempt_id: 'fix-1', head_sha: HEAD, decision: 'ship', created_at: NOW.toISOString() })
            await checkPullNow(d.db, deps(gh), { projectId: 'p1', repo: ev.repo, prNumber: 1390 })
          }
          return gh.updateCheck(...a)
        },
        readPull: async (...a) => { readPulls++; return gh.readPull(...a) },
      }
      const r = await sweepPrChecks(d.db, deps(slow))
      expect(r).toMatchObject({ restarted: 1, more: true })
      expect(readPulls).toBeGreaterThan(0)
      // Left to be done again, on the console and in the next worker, with no wait.
      expect(d.marks.get(KEY)).toMatchObject({ again: true, lease_until: null })
      const before = findQueries(d.queries, 'fix_hold_decisions').length
      expect(await sweepPrChecks(d.db, deps(gh))).toMatchObject({ restarted: 1, more: false })
      expect(findQueries(d.queries, 'fix_hold_decisions').length).toBeGreaterThan(before)
      expect(d.marks.all()).toEqual([])
    })
  })

  describe('a large change in parts (ADR 0157)', () => {
    const file = (i: number) => (i % 40 === 0
      ? { filename: `apps/admin/src/pages/P${i}.tsx`, status: 'modified', patch: `@@ -1 +1,2 @@\n+<div onClick={go}>Open {${i}}</div>\n+<button></button>` }
      : i % 41 === 0
        ? { filename: `supabase/migrations/2026120500${i}_x.sql`, status: 'added', patch: `@@ -0,0 +1 @@\n+drop table public.t${i};` }
        : { filename: `packages/server/src/m${i}.ts`, status: 'modified', patch: `@@ -1 +1 @@\n+export const v${i} = ${i}` })
    const files = Array.from({ length: 330 }, (_, i) => file(i + 1))
    const ids = Array.from({ length: 13 }, (_, i) => `${String(i + 1).padStart(8, '0')}-1111-4111-8111-111111111111`)
    const pull = { open: true, draft: false, headSha: HEAD, headRef: 'release/x', baseRef: 'master', title: 'batch', author: 'kenji', fromFork: false, body: ids.map((r) => `Mushi report: ${r}`).join('\n') }
    const folded = { attempts: ids.map((r, i) => ({ id: `fix-${i + 1}`, report_id: r, pr_number: 100 + i, commit_sha: HEAD, files_changed: null })), reviews: ids.map((_, i) => ({ fix_attempt_id: `fix-${i + 1}`, verdict: i === 4 ? 'hold' : 'merge' })) }
    const running = { ...waiting, status: 'running', updated_at: '2026-12-05T07:00:00Z', screens_run_id: null }
    const contents = Object.fromEntries(files.filter((f) => f.filename.endsWith('.tsx')).map((f) => [f.filename, f.patch.split('\n').slice(1).map((l) => l.slice(1)).join('\n')]))
    const result = (d: ReturnType<typeof fakeDb>) => { const { status, outcome, checks, reasons, ui_touched } = d.row()!; return { status, outcome, checks, reasons, ui_touched } }

    it('the webhook reads no large change itself: it hands it over, and GitHub shows it running', async () => {
      const d = fakeDb({ folded })
      const { gh, calls } = fakeGithub({ files, pull, contents })
      const [row] = await startPrCheck(d.db, deps(gh), ev)
      expect(row).toMatchObject({ status: 'running' })
      expect(findQueries(d.queries, 'fix_reviews')).toEqual([])
      expect(calls.map((c) => c.body!.status)).toEqual(['in_progress'])
      expect(d.marks.all()).toMatchObject([{ key: 'pr-check:chk-1', lease_until: null, cuts: 0 }])
      expect(await sweepPrChecks(d.db, deps(gh))).toMatchObject({ parts: 1, more: true })
    })

    it('part by part gives the result of one go, stores no code in between, and tells GitHub only at the end', async () => {
      // No capture to wait for: the text rules and the folded fixes decide.
      queued.result = { ok: false, code: 'BUDGET', message: 'Capture refused.' }
      const whole = fakeDb({ row: { ...running }, folded })
      const one = fakeGithub({ files: files.slice(0, 100), pull, contents })
      await sweepPrChecks(whole.db, deps(one.gh))
      expect(whole.row()).toMatchObject({ status: 'done' })

      const run = async (opts: { files: typeof files; cutFirst: boolean }) => {
        const d = fakeDb({ row: { ...running }, folded })
        const { gh, calls } = fakeGithub({ files: opts.files, pull, contents })
        if (opts.cutFirst) { d.marks.hold('pr-check:chk-1', 'chk-1', true); d.marks.cut() }
        let r = await sweepPrChecks(d.db, deps(gh))
        let parts = 0
        while (r.more && parts < 30) {
          parts += r.parts
          expect(calls.every((c) => c.body!.status === 'in_progress')).toBe(true)
          expect(JSON.stringify(d.marks.all())).not.toContain('export const')
          r = await sweepPrChecks(d.db, deps(gh))
        }
        expect(d.marks.all()).toEqual([])
        return { d, parts, calls }
      }
      const split = await run({ files: files.slice(0, 100), cutFirst: true })
      expect(split.parts).toBeGreaterThan(3)
      expect(result(split.d)).toEqual(result(whole))
      const large = await run({ files, cutFirst: false })
      // 13 members in two parts, the unlisted ones, 330 files in three.
      expect(large.parts).toBe(6)
      expect(large.d.row()).toMatchObject({ status: 'done', outcome: 'hold' })
      expect(large.calls.at(-1)!.body).toMatchObject({ status: 'completed' })
    })

    it('a change that is another one half way starts over', async () => {
      const d = fakeDb({ row: { ...running }, folded })
      await sweepPrChecks(d.db, deps(fakeGithub({ files, pull, contents }).gh))
      const first = (d.marks.get('pr-check:chk-1')!.payload as { parts: { digest: string; folded: { next: number } } }).parts
      expect(first.folded.next).toBe(10)
      const other = files.map((f, i) => (i === 0 ? { ...f, patch: `${f.patch}\n+more` } : f))
      await sweepPrChecks(d.db, deps(fakeGithub({ files: other, pull, contents }).gh))
      const second = (d.marks.get('pr-check:chk-1')!.payload as { parts: typeof first }).parts
      expect(second.digest).not.toBe(first.digest)
      expect(second.folded.next).toBe(10)
    })
  })

  it('reads a very large change up to the limit, names the rest and never passes it', async () => {
    const line = '+export const total = items.length\n'
    const big = `@@ -1 +1 @@\n${line.repeat(Math.ceil(PR_CHECK_PATCH_CHARS / 2 / line.length))}`
    const files = ['a', 'b', 'c'].map((n) => ({ filename: `supabase/functions/api/${n}.ts`, status: 'modified', patch: big }))
    const d = fakeDb({ row: { ...waiting, status: 'running', updated_at: '2026-12-05T07:00:00Z', screens_run_id: null } })
    while ((await sweepPrChecks(d.db, deps(fakeGithub({ files }).gh))).more);
    expect(d.row()).toMatchObject({ status: 'done', outcome: 'not_checked' })
    expect((d.row()!.reasons as string[]).join(' ')).toContain('larger than one check reads')
    const small = fakeDb({ row: { ...waiting, status: 'running', updated_at: '2026-12-05T07:00:00Z', screens_run_id: null } })
    while ((await sweepPrChecks(small.db, deps(fakeGithub({ files: files.slice(0, 1) }).gh))).more);
    expect(small.row()).toMatchObject({ status: 'done', outcome: 'pass' })
  })

  // A change of 647 files, 622 of them store pictures, read "larger than one check reads" with 25,800 characters of text.
  it('new pictures are not read as text: the rest of the change is read in full', async () => {
    const pictures = Array.from({ length: 25 }, (_, i) => `store/shot-${i}.png`)
    const sql = 'supabase/migrations/20261209200000_x.sql'
    const files = [
      ...pictures.map((filename) => ({ filename, status: 'added', patch: null, changes: 0 })),
      // GitHub left its diff out and counts no changes either, as for a picture (#1411).
      { filename: sql, status: 'added', patch: null, changes: 0 },
      { filename: 'supabase/functions/api/x.ts', status: 'modified', patch: '@@ -1 +1 @@\n+await db.query(`drop table boats`)' },
    ]
    const picture = '\u0000'.repeat(PR_CHECK_PATCH_CHARS / 10)
    const { gh } = fakeGithub({ files, contents: { ...Object.fromEntries(pictures.map((p) => [p, picture])), [sql]: 'drop table boats;\n' } })
    const read: string[] = []
    const watched = { ...gh, readFile: (async (...a) => { read.push(a[2]); return gh.readFile(...a) }) as typeof gh.readFile }
    const [row] = await startPrCheck(fakeDb().db, deps(watched), ev)
    const item = (id: string) => (row!.checks as Array<{ id: string; status: string }>).find((c) => c.id === id)
    expect(read.filter((p) => p.endsWith('.png'))).toEqual([])
    expect((row!.reasons as string[]).join(' ')).not.toContain('larger than one check reads')
    expect(read).toContain(sql)
    expect(item('migrations')).toMatchObject({ status: 'fail' })
    expect(item('destructive')).toMatchObject({ status: 'fail' })
  })

  it('leaves a capture that is still running alone', async () => {
    const d = fakeDb({ row: waiting, capture: { status: 'running', started_at: '2026-12-05T07:30:00Z' } })
    const { gh, calls } = fakeGithub({ files: uiFiles })
    expect(await sweepPrChecks(d.db, deps(gh))).toMatchObject({ finished: 0, expired: 0 })
    expect(calls).toEqual([])
    expect(d.row()).toMatchObject({ status: 'waiting' })
  })

  it('finishes a check whose capture failed, with the capture\'s reason', async () => {
    const d = fakeDb({ row: waiting, capture: { status: 'failed', started_at: '2026-12-05T07:00:00Z', detail: 'The app did not start with its serve command.' } })
    const { gh } = fakeGithub({ files: uiFiles })
    await sweepPrChecks(d.db, deps(gh))
    expect(d.row()).toMatchObject({ status: 'done', outcome: 'not_checked' })
    expect((d.row()!.reasons as string[])[0]).toContain('did not start with its serve command')
  })

  describe('a drop that waits for its side-by-side look (ADR 0122, ring 0)', () => {
    const side = (judgments: number[], shotHash: string) => ({ judgments, shotHash, broken: false, signInNeeded: false })
    // /settings fell 7 -> 4 on two judgments of each side: past the hold line of 2.
    const dropped = (pairwise?: Record<string, unknown>) => [{ path: '/settings', base: side([7, 7], 'a'), head: side([4, 4], 'b'), ...(pairwise ? { pairwise } : {}) }]
    const done = (finishedAt: string) => ({ status: 'done', started_at: '2026-12-05T07:00:00Z', finished_at: finishedAt })

    it('stays in progress until the look lands, tells GitHub once, then holds on the look', async () => {
      const d = fakeDb({ row: waiting, ring: 0, capture: done('2026-12-05T07:50:00Z') })
      const { gh, calls } = fakeGithub({ files: uiFiles })
      pairStub.pair = dropped()
      expect(await sweepPrChecks(d.db, deps(gh))).toMatchObject({ finished: 0 })
      expect(d.row()).toMatchObject({ status: 'waiting', outcome: 'not_checked' })
      const screens = (d.row()!.checks as Array<{ id: string; evidence?: { needsPairwise?: string[] } }>).find((c) => c.id === 'screens')
      expect(screens!.evidence!.needsPairwise).toEqual(['/settings'])
      expect(calls).toHaveLength(1)
      expect(calls[0]!.body).toMatchObject({ status: 'in_progress', output: { title: 'Checking: A screen seems worse; Mushi Mushi is comparing its old and new picture side by side.' } })

      // Next tick, still no look: the row is only touched, GitHub is not called again.
      expect(await sweepPrChecks(d.db, deps(gh))).toMatchObject({ finished: 0 })
      expect(calls).toHaveLength(1)
      expect(d.row()).toMatchObject({ status: 'waiting' })

      // The look landed (the old screen won 2 of 3): the check finishes and holds.
      pairStub.pair = dropped({ votes: ['base', 'head', 'base'], model: 'judge-1', at: '2026-12-05T08:00:00Z' })
      expect(await sweepPrChecks(d.db, deps(gh))).toMatchObject({ finished: 1 })
      expect(d.row()).toMatchObject({ status: 'done', outcome: 'hold' })
      expect(calls.at(-1)!.body).toMatchObject({ status: 'completed' })
    })

    it('a look that does not come within 3 hours finishes neutral: "Screens not compared (timed out)", no hold, no merge stop', async () => {
      const d = fakeDb({ row: waiting, ring: 0, capture: done('2026-12-05T04:30:00Z') })
      const { gh, calls } = fakeGithub({ files: uiFiles })
      pairStub.pair = dropped()
      expect(await sweepPrChecks(d.db, deps(gh))).toMatchObject({ finished: 1 })
      // Never a pass, never a hold: Not checked, with only an advisory gap.
      expect(d.row()).toMatchObject({ status: 'done', outcome: 'not_checked' })
      const screens = (d.row()!.checks as Array<{ id: string; status: string; label: string; advisory?: boolean }>).find((c) => c.id === 'screens')
      expect(screens).toMatchObject({ status: 'not_checked', advisory: true, label: 'Screens not compared (timed out)' })
      expect(calls.at(-1)!.body).toMatchObject({ status: 'completed', conclusion: 'neutral' })
      expect(String((calls.at(-1)!.body!.output as { title: string }).title)).toContain('Screens not compared (timed out)')
      const { prCheckBlocksMerge } = await import('../../supabase/functions/_shared/pr-check-read.ts')
      expect(prCheckBlocksMerge(d.row() as never, 'block')).toBeNull()
    })

    it('timed out but another page needs a sign-in: that gap still stops the merge', async () => {
      const d = fakeDb({ row: waiting, ring: 0, capture: done('2026-12-05T04:30:00Z') })
      const { gh, calls } = fakeGithub({ files: uiFiles })
      pairStub.pair = [...dropped(), { path: '/account', base: { ...side([7, 7], 'c'), signInNeeded: true }, head: side([7, 7], 'd') }]
      await sweepPrChecks(d.db, deps(gh))
      expect(d.row()).toMatchObject({ status: 'done', outcome: 'not_checked' })
      expect(calls.at(-1)!.body).toMatchObject({ conclusion: 'action_required' })
      const { prCheckBlocksMerge } = await import('../../supabase/functions/_shared/pr-check-read.ts')
      expect(prCheckBlocksMerge(d.row() as never, 'block')).toContain('could not check')
    })

    it('ring 1: the drop holds at once, as before', async () => {
      const d = fakeDb({ row: waiting, ring: 1, capture: done('2026-12-05T07:50:00Z') })
      const { gh } = fakeGithub({ files: uiFiles })
      pairStub.pair = dropped()
      expect(await sweepPrChecks(d.db, deps(gh))).toMatchObject({ finished: 1 })
      expect(d.row()).toMatchObject({ status: 'done', outcome: 'hold' })
    })
  })
})

describe('the expectation contract (ADR 0124, show only)', () => {
  const fix = { id: 'fix-9', branch: 'mushi/fix-9', pr_url: 'https://github.com/kensaurus/mushi-mushi/pull/1390' }

  function withBodyWriter(gh: Github) {
    const bodies: Array<string | null> = []
    gh.writeFixPrBody = async (_inst, _repo, _n, edit) => {
      const next = edit('Mushi report: 11111111-1111-4111-8111-111111111111\n\n## What broke\nIt broke.')
      bodies.push(next)
      return next === null ? 'unchanged' : 'written'
    }
    return bodies
  }

  it.each([0, 1] as const)("a Mushi fix's PR gets the contract on every app (ring %i): stored, first in the check summary, appended to its body", async (ring) => {
    const d = fakeDb({ fix, ring })
    const { gh, calls } = fakeGithub()
    const bodies = withBodyWriter(gh)
    const [row] = await startPrCheck(d.db, deps(gh), ev)
    expect(row).toMatchObject({ status: 'done', outcome: 'pass' })
    const stored = findQueries(d.queries, 'pr_checks', 'update').map((q) => q.payload as Record<string, unknown>).find((p) => 'expectation' in p)
    expect(stored?.expectation).toMatchObject({ version: 1, changeType: 'logic', risk: 'high', basis: 'size_and_risk' })
    expect(findQueries(d.queries, 'fix_attempts', 'update').some((q) => 'expectation' in (q.payload as Record<string, unknown>))).toBe(true)
    expect(bodies).toHaveLength(1)
    expect(bodies[0]!.startsWith('Mushi report: 11111111-1111-4111-8111-111111111111\n')).toBe(true)
    expect(bodies[0]).toContain('<!-- mushi:expectation -->')
    const summary = String((calls.at(-1)!.body!.output as { summary: string }).summary)
    expect(summary.startsWith('### What this pull request asks of you')).toBe(true)
    expect(summary).toContain('**Not checked:**')
    // Show only: the conclusion is what it was without the contract.
    expect(calls.at(-1)!.body).toMatchObject({ conclusion: 'success' })
  })

  it("a person's PR (no Mushi fix) gets no contract and its body is never touched", async () => {
    const d = fakeDb({ ring: 0 })
    const { gh, calls } = fakeGithub()
    const bodies = withBodyWriter(gh)
    await startPrCheck(d.db, deps(gh), ev)
    expect(bodies).toEqual([])
    expect(findQueries(d.queries, 'pr_checks', 'update').some((q) => 'expectation' in (q.payload as Record<string, unknown>))).toBe(false)
    expect(String((calls.at(-1)!.body!.output as { summary: string }).summary)).not.toContain('asks of you')
  })

  it('a database without the column (code deployed before its migration) still finishes and posts the check', async () => {
    const d = fakeDb({ fix, ring: 0, noExpectationColumn: true })
    const { gh, calls } = fakeGithub()
    const [row] = await startPrCheck(d.db, deps(gh), ev)
    expect(row).toMatchObject({ status: 'done', outcome: 'pass' })
    expect(calls.at(-1)!.body).toMatchObject({ status: 'completed', conclusion: 'success' })
  })
})
