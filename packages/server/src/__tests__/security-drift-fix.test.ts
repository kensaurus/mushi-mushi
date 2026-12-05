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
  driftRetryBlock,
} from '../../supabase/functions/_shared/security-check/drift-fix.ts'
import { fixSchema } from '../../supabase/functions/_shared/fix-schema.ts'
import { findingView, stoppedFix } from '../../supabase/functions/_shared/security-check/read.ts'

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
