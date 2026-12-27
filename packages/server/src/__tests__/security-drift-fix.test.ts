/**
 * FILE: packages/server/src/__tests__/security-drift-fix.test.ts
 * PURPOSE: "Fix it" on a "made outside your migrations" finding writes Mushi's own
 *          draft (drift-fix.ts): the person's keep / remove choice, byte for byte,
 *          as one new migration in the repo's migrations folder and its mirrors,
 *          with the next free version. The same draft after a closed PR stops.
 *          An open finding whose latest fix stopped says so on the Security page.
 */

import { describe, expect, it } from 'vitest'
import { compactDriftDraft } from '../../supabase/functions/_shared/security-check/check.ts'
import { definerSql, driftBlock, roleList, setDriftChoices } from '../../supabase/functions/_shared/security-check/drift.ts'
import {
  driftDraftOf,
  driftFixOutput,
  driftFixTitle,
  driftMigrationTargets,
  driftConfirmRefusal,
  driftOwnershipRefusal,
  driftRetryBlock,
  driftSharedDbRefusal,
  migrationCountEdits,
  migrationFileCount,
  readmePaths,
} from '../../supabase/functions/_shared/security-check/drift-fix.ts'
import { fixSchema } from '../../supabase/functions/_shared/fix-schema.ts'
import { failingChecks, findingView, stoppedFix } from '../../supabase/functions/_shared/security-check/read.ts'

const HEADER = '-- These policies and functions exist in your live database, but no SQL file in acme/app@abc1234 creates them.'
const DRAFT = [
  HEADER,
  '',
  driftBlock('public.projects.projects_owner_select', ['create policy projects_owner_select on public.projects for select using (owner_id = auth.uid());'], 'drop policy if exists projects_owner_select on public.projects;'),
  '',
  driftBlock('public.execute_sql', ['create or replace function public.execute_sql(sql text) returns void language plpgsql security definer as $$ begin execute sql; end $$;'], 'drop function if exists public.execute_sql(text);'),
  '',
  driftBlock('public.project_api_keys.api_keys_owner_select', ['create policy api_keys_owner_select on public.project_api_keys for select using (true);'], 'drop policy if exists api_keys_owner_select on public.project_api_keys;'),
].join('\n')

const report = (migration: string, over: Record<string, unknown> = {}) => ({
  source: 'security_check',
  environment: { securityCheck: { ruleId: 'live_only', migration } },
  ...over,
})

describe('driftDraftOf', () => {
  it('takes the chosen draft of a drift finding, byte for byte, and lists what goes and what stays', () => {
    const chosen = setDriftChoices(DRAFT, new Set(['public.projects.projects_owner_select', 'public.execute_sql']))
    const d = driftDraftOf(report(chosen))!
    expect(d.sql).toBe(`${compactDriftDraft(chosen).trimEnd()}\n`)
    expect(d.sql).toContain('drop policy if exists projects_owner_select on public.projects;')
    expect(d.sql).toContain('drop function if exists public.execute_sql(text);')
    expect(d.sql).not.toContain('create or replace function public.execute_sql')
    expect(d.sql).toContain('create policy api_keys_owner_select')
    expect(d.removed).toEqual(['public.projects.projects_owner_select', 'public.execute_sql'])
    expect(d.kept).toEqual(['public.project_api_keys.api_keys_owner_select'])
    expect(driftDraftOf(report(chosen))!.id).toBe(d.id)
    expect(driftDraftOf(report(DRAFT))!.id).not.toBe(d.id)
  })

  it('is null for any other report', () => {
    expect(driftDraftOf({ source: 'sdk', environment: { securityCheck: { ruleId: 'live_only', migration: DRAFT } } })).toBeNull()
    expect(driftDraftOf(report(DRAFT, { environment: { securityCheck: { ruleId: 'rls_off', migration: DRAFT } } }))).toBeNull()
    expect(driftDraftOf(report(''))).toBeNull()
    expect(driftDraftOf({ source: 'security_check', environment: null })).toBeNull()
  })
})

describe('driftMigrationTargets', () => {
  const names = ['20261201000000_a.sql', '20261202000000_b.sql', '20261203000000_c.sql', '20261204000000_d.sql', '20261205090000_e.sql']
  const tree = [
    ...names.map((n) => `packages/server/supabase/migrations/${n}`),
    ...names.map((n) => `deploy/helm/migrations/${n}`),
    'docs/examples/seed.sql',
    'node_modules/x/migrations/20990101000000_z.sql',
  ]

  it('puts the file in the migrations folder and its mirror, after the newest version', () => {
    expect(driftMigrationTargets(tree, new Date('2026-12-05T04:30:00Z'))).toEqual({
      primary: 'packages/server/supabase/migrations/20261205090001_record_live_objects.sql',
      mirrors: ['deploy/helm/migrations/20261205090001_record_live_objects.sql'],
      version: '20261205090001',
    })
  })

  it('uses the time now when it is later than the newest version', () => {
    expect(driftMigrationTargets(tree, new Date('2026-12-06T01:02:03Z'))!.version).toBe('20261206010203')
  })

  it('keeps the folder\'s own numbering, and has no mirror for a folder that copies only some files', () => {
    const short = ['0001_init.sql', '0002_users.sql', '0003_posts.sql', '0004_tags.sql', '0005_likes.sql']
    expect(driftMigrationTargets([...short.map((n) => `db/migrations/${n}`), 'backup/0001_init.sql'], new Date('2026-12-05T00:00:00Z'))).toEqual({
      primary: 'db/migrations/0006_record_live_objects.sql',
      mirrors: [],
      version: '0006',
    })
  })

  it('is null without a versioned migrations folder', () => {
    expect(driftMigrationTargets(['schema.sql', 'src/app.ts'], new Date())).toBeNull()
  })
})

describe('driftFixOutput and the retry guard', () => {
  const d = driftDraftOf(report(setDriftChoices(DRAFT, new Set(['public.execute_sql']))))!
  const targets = { primary: 'supabase/migrations/20261205090001_record_live_objects.sql', mirrors: ['deploy/helm/migrations/20261205090001_record_live_objects.sql'] }

  it('is a valid fix whose files are the draft, unchanged, and says what the person chose', () => {
    const fix = driftFixOutput(d, targets)
    expect(fixSchema.safeParse(fix).success).toBe(true)
    expect(fix.files.map((f) => f.path)).toEqual([targets.primary, ...targets.mirrors])
    for (const f of fix.files) expect('contents' in f && f.contents).toBe(d.sql)
    expect(fix.needsHumanReview).toBe(false)
    expect(fix.summary).toBe(driftFixTitle(d))
    expect(fix.rationale).toContain('chose to remove 1 (public.execute_sql) and keep 2')
  })

  it('stops a new try with the same draft after its PR was closed, and only then', () => {
    const title = driftFixTitle(d)
    expect(driftRetryBlock(d, [{ summary: title, pr_state: 'closed', pr_number: 12 }])).toContain('same as in PR #12')
    expect(driftRetryBlock(d, [{ summary: title, pr_state: 'merged', pr_number: 12 }])).toBeNull()
    expect(driftRetryBlock(d, [{ summary: 'fix(db): write down live policies and functions (draft 00000000)', pr_state: 'closed', pr_number: 9 }])).toBeNull()
    expect(driftRetryBlock(d, [])).toBeNull()
  })
})

describe('a stopped fix on the Security page', () => {
  const attempt = (over: Record<string, unknown> = {}) => ({ id: 'fa1', report_id: 'r', status: 'failed', error: 'Agent says this needs a person: no migration in view.', pr_number: null, created_at: '2026-12-05T04:23:28Z', ...over })
  const row = (status: string) => ({ id: 'r', summary: 's', severity: 'medium', status, pattern_key: 'k', custom_metadata: null, fix_pr_url: null, created_at: '2026-12-04', updated_at: null, environment: { securityCheck: { ruleId: 'live_only' } } })

  it('names the attempt and why when the latest fix stopped without a PR', () => {
    expect(stoppedFix(attempt())).toEqual({ attemptId: 'fa1', why: 'Agent says this needs a person: no migration in view.', at: '2026-12-05T04:23:28Z' })
    expect(stoppedFix(attempt({ status: 'skipped_no_context', error: null }))!.why).toBe('It stopped without saying why.')
    expect(findingView(row('classified'), new Date(), attempt()).lastFix?.attemptId).toBe('fa1')
  })

  it('says nothing for a fix with a PR, one still running, or a finding that is not open', () => {
    expect(stoppedFix(attempt({ pr_number: 7 }))).toBeNull()
    expect(stoppedFix(attempt({ status: 'running' }))).toBeNull()
    expect(stoppedFix(undefined)).toBeNull()
    expect(findingView(row('fixing'), new Date(), attempt()).lastFix).toBeNull()
  })
})

describe('a kept function keeps its own grants', () => {
  it('reads the role list whether the runner sent an array or its text form', () => {
    expect(roleList(['postgres', 'service_role'])).toEqual(['postgres', 'service_role'])
    expect(roleList('{postgres,service_role}')).toEqual(['postgres', 'service_role'])
    expect(roleList('{"we,ird",plain}')).toEqual(['we,ird', 'plain'])
    expect(roleList('{}')).toEqual([])
    expect(roleList(null)).toBeNull()
  })

  it('grants EXECUTE to each role, never to the characters of a list', () => {
    const sql = definerSql({ schema: 'public', name: 'execute_sql', args: 'sql text', oid: '1', def: 'create function public.execute_sql(sql text) returns void language sql as $$ select 1 $$', grantees: '{postgres,service_role}' as unknown as string[] } as never)!
    const grants = sql.split(/\r?\n/).filter((l) => l.startsWith('grant '))
    expect(grants).toHaveLength(2)
    expect(grants.join(' ')).toContain('service_role;')
    expect(sql).not.toContain('to "{"')
  })
})

describe('the PR opens green: README migration counts (docs-stats)', () => {
  const tree = ['README.md', 'packages/a/README.md', 'node_modules/x/README.md', 'docs/stats.md', 'supabase/migrations/0001_a.sql', 'supabase/migrations/0002_b.sql', 'supabase/migrations/notes.txt', 'supabase/seed.sql']

  it('reads tracked READMEs only, and counts the SQL files in the folder the migration goes to', () => {
    expect(readmePaths(tree)).toEqual(['README.md', 'packages/a/README.md'])
    expect(migrationFileCount(tree, 'supabase/migrations/0003_record_live_objects.sql')).toBe(2)
  })

  it('bumps only lines that state the current count, both forms, and names the rest', () => {
    const files = [
      { path: 'README.md', text: ['Intro', '<sub>82 edge functions · 652 SQL migrations · 19 agents</sub>', 'End'].join(String.fromCharCode(10)) },
      { path: 'docs/README.md', text: ['| SQL migrations | 652 |', '| Old | x |'].join(String.fromCharCode(10)) },
      { path: 'packages/old/README.md', text: 'Back then: 376 SQL migrations.' },
      { path: 'packages/dup/README.md', text: ['652 SQL migrations', '652 SQL migrations'].join(String.fromCharCode(10)) },
      { path: 'packages/none/README.md', text: 'No count here.' },
    ]
    const out = migrationCountEdits(files, 652)
    expect(out.files).toEqual([
      { path: 'README.md', edits: [{ find: '<sub>82 edge functions · 652 SQL migrations · 19 agents</sub>', replace: '<sub>82 edge functions · 653 SQL migrations · 19 agents</sub>' }], lines: [2] },
      { path: 'docs/README.md', edits: [{ find: '| SQL migrations | 652 |', replace: '| SQL migrations | 653 |' }], lines: [1] },
    ])
    expect(out.skipped).toEqual([
      { path: 'packages/old/README.md', line: 1, why: 'it says 376, but the folder has 652 migration files' },
      { path: 'packages/dup/README.md', line: 1, why: 'the same line appears more than once in the file' },
      { path: 'packages/dup/README.md', line: 2, why: 'the same line appears more than once in the file' },
    ])
  })

  it('the fix adds the README edits and says what it changed and what it left in the PR body', () => {
    const d = driftDraftOf(report(DRAFT))!
    const counts = migrationCountEdits([{ path: 'README.md', text: '652 SQL migrations' }, { path: 'a/README.md', text: '9 SQL migrations' }], 652)
    const fix = driftFixOutput(d, { primary: 'supabase/migrations/0653_record_live_objects.sql', mirrors: [] }, { ...counts, from: 652 })
    expect(fix.files.map((f) => f.path)).toEqual(['supabase/migrations/0653_record_live_objects.sql', 'README.md'])
    expect(fix.files[1]).toMatchObject({ edits: [{ find: '652 SQL migrations', replace: '653 SQL migrations' }] })
    expect(fix.rationale).toContain('updates the migration count (652 to 653) in README.md:1')
    expect(fix.rationale).toContain('Not updated: a/README.md:1 (it says 9, but the folder has 652 migration files)')
  })
})

describe('a red fix PR on the Security page', () => {
  const jobs = [
    { pr_number: 7, head_sha: 'h2', job_name: 'Build & Test', conclusion: 'failure' },
    { pr_number: 7, head_sha: 'h1', job_name: 'Old run', conclusion: 'failure' },
    { pr_number: 8, head_sha: 'h2', job_name: 'Other PR', conclusion: 'failure' },
  ]
  const a = (over: Record<string, unknown> = {}) => ({ id: 'fa', report_id: 'r', status: 'completed', error: null, pr_number: 7, created_at: '2026-12-05T05:00:00Z', pr_state: 'open', check_run_conclusion: 'failure', commit_sha: 'h2', ...over })

  it('names the failing checks of the PR head, and nothing for a green, merged or PR-less fix', () => {
    expect(failingChecks(a(), jobs)).toEqual({ prNumber: 7, failing: ['Build & Test'] })
    expect(failingChecks(a({ check_run_conclusion: 'success' }), jobs)).toBeNull()
    expect(failingChecks(a({ pr_state: 'merged' }), jobs)).toBeNull()
    expect(failingChecks(a({ pr_number: null }), jobs)).toBeNull()
    expect(failingChecks(a(), [])).toEqual({ prNumber: 7, failing: [] })
  })
})

describe('a shared Supabase database gets no drift migration', () => {
  type Rows = Array<{ project_id: string; supabase_project_ref: string | null }>
  const reader = (rows: Rows, fail: 'mine' | 'others' | null = null) => ({
    from: () => ({
      select: () => ({
        eq: (col: string, v: string) => ({
          maybeSingle: async () => (fail === 'mine' ? { data: null, error: { message: 'down' } } : { data: rows.find((r) => r.project_id === v) ?? null, error: null }),
          neq: async (_c: string, me: string) => (fail === 'others' ? { data: null, error: { message: 'down' } } : { data: rows.filter((r) => (r as Record<string, unknown>)[col] === v && r.project_id !== me), error: null }),
        }),
      }),
    }),
  })

  const asDb = (...a: Parameters<typeof reader>) => reader(...a) as never

  it('refuses when another app uses the same database, or when it cannot tell', async () => {
    const rows: Rows = [{ project_id: 'lt', supabase_project_ref: 'shared' }, { project_id: 'yy', supabase_project_ref: 'shared' }, { project_id: 'mm', supabase_project_ref: 'own' }]
    expect(await driftSharedDbRefusal(asDb(rows), 'lt')).toContain('shares its Supabase database with another app')
    expect(await driftSharedDbRefusal(asDb(rows), 'mm')).toBeNull()
    expect(await driftSharedDbRefusal(asDb([{ project_id: 'x', supabase_project_ref: null }]), 'x')).toBeNull()
    expect(await driftSharedDbRefusal(asDb(rows, 'mine'), 'mm')).toContain('shares its Supabase database')
    expect(await driftSharedDbRefusal(asDb(rows, 'others'), 'mm')).toContain('shares its Supabase database')
  })
})

describe('only objects the scan attributed to this app are dropped', () => {
  const chosen = setDriftChoices(DRAFT, new Set(['public.execute_sql', 'public.projects.projects_owner_select']))
  const withOwned = (owned: unknown) => ({ source: 'security_check', environment: { securityCheck: { ruleId: 'live_only', migration: chosen, facts: { owned } } } })

  it('refuses a removal of an object that is not in the owned list, and names it', () => {
    const d = driftDraftOf(withOwned(['public.execute_sql', 'public.project_api_keys.api_keys_owner_select']))!
    expect(driftOwnershipRefusal(d)).toBe("public.projects.projects_owner_select is not this app's: Mushi Mushi drops only objects the scan found to be this app's own. Scan again, then choose.")
  })

  it('allows removals that are all owned, and a draft from before attribution', () => {
    expect(driftOwnershipRefusal(driftDraftOf(withOwned(['public.execute_sql', 'public.projects.projects_owner_select']))!)).toBeNull()
    expect(driftDraftOf(report(chosen))!.owned).toBeNull()
    expect(driftOwnershipRefusal(driftDraftOf(report(chosen))!)).toBeNull()
  })
})

describe('a removal plan nobody confirmed on the Security page never starts', () => {
  const row = (remove: unknown) => ({ environment: { securityCheck: { ruleId: 'live_only' } }, custom_metadata: { security_check: { remove } } })

  it('refuses saved removals without confirmed, with the same words as the Security page', () => {
    expect(driftConfirmRefusal(row({ objects: ['public.execute_sql', 'a', 'b', 'c'] }))).toBe(
      'Confirm these removals on the page "Is it safe to ship?" first: tick the objects to remove there and press Fix it. Waiting: public.execute_sql, a, b and 1 more.',
    )
  })

  it('allows a confirmed plan, a keep-only draft and any other report', () => {
    expect(driftConfirmRefusal(row({ objects: ['public.execute_sql'], confirmed: true }))).toBeNull()
    expect(driftConfirmRefusal(row({ objects: [] }))).toBeNull()
    expect(driftConfirmRefusal({ environment: { securityCheck: { ruleId: 'live_only' } }, custom_metadata: null })).toBeNull()
    expect(driftConfirmRefusal({ environment: { securityCheck: { ruleId: 'rls_off' } }, custom_metadata: { security_check: { remove: { objects: ['x'] } } } })).toBeNull()
  })
})
