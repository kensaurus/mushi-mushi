/**
 * FILE: packages/server/src/__tests__/viewer-rows-cannot-write.test.ts
 * PURPOSE: Review r5 (lead, on the owner's delegation, 2026-12-10). A viewer's project_members
 *          row reads and never writes. Migration 20261216190000 closed the write policies that
 *          let "any project_members row" insert, update or delete. This guard reads every
 *          migration and fails when a policy's last definition writes through project_members
 *          without a role condition, so a new policy cannot reopen it.
 *
 * The behaviour on Postgres is proved in viewer-rows-cannot-write.runtime.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { finalPolicies, writesThroughAnyProjectMember } from './__fixtures__/migration-policies.ts'

/**
 * Write policies that may stay keyed on any project_members row: each writes only the caller's
 * own row and changes none of the app's data.
 */
const OWN_ROW_ONLY = new Map<string, string>([
  ['report_presence.members_upsert_own_report_presence', 'who is looking at a report: the caller\'s own presence row'],
  ['support_tickets.support_tickets_owner_insert', 'the caller\'s own support ticket to Mushi Mushi'],
])

describe('no write policy lets a viewer row write', () => {
  const policies = finalPolicies()

  it('reads the migrations (sanity: the parser finds the policies it guards)', () => {
    expect(policies.size).toBeGreaterThan(300)
    expect(policies.get('fix_dispatch_jobs.fix_dispatch_insert_member')?.command).toBe('insert')
    expect(policies.get('inventory_proposals.inventory_proposals_admin_all')?.command).toBe('all')
  })

  it('every insert / update / delete / all policy through project_members checks the role', () => {
    const open = [...policies.values()]
      .filter(writesThroughAnyProjectMember)
      .map((p) => `${p.table}.${p.name}`)
      .filter((key) => !OWN_ROW_ONLY.has(key))
    expect(open, 'add `and pm.role <> \'viewer\'` (or a role list) to these policies\' project_members read').toEqual([])
  })

  it('the own-row allowlist names only policies that still exist and still need it', () => {
    for (const key of OWN_ROW_ONLY.keys()) {
      const p = policies.get(key)
      expect(p, key).toBeDefined()
      expect(writesThroughAnyProjectMember(p!), key).toBe(true)
    }
  })

  it('the policies migration 20261216190000 changed now carry the role condition', () => {
    for (const key of [
      'report_comments.members_insert_report_comments',
      'feature_request_comments.members_insert_frc',
      'feature_request_votes.members_vote_frv',
      'fix_dispatch_jobs.fix_dispatch_insert_member',
      'inventory_proposals.inventory_proposals_admin_all',
      'qa_story_runs.qa_story_runs_insert',
      'skill_pipeline_runs.Members can create pipeline runs',
      'skill_pipeline_runs.Members can update pipeline runs they created',
      'skill_pipeline_step_runs.Members can update step runs via run access',
      'skill_sources.Members can insert their project skill sources',
      'skill_sources.Members can update their project skill sources',
      'skill_sources.Members can delete their project skill sources',
    ]) {
      const p = policies.get(key)
      expect(p?.file, key).toBe('20261216190000_viewer_rows_cannot_write.sql')
      expect(p?.text, key).toMatch(/role\s*<>\s*'viewer'/)
    }
    // Reads do not change: the ALL policy's read for any member moved to a SELECT policy.
    expect(policies.get('inventory_proposals.inventory_proposals_member_read')?.command).toBe('select')
  })

  it('the parser sees through ALTER and the role check (unit)', () => {
    expect(writesThroughAnyProjectMember({ table: 't', name: 'p', command: 'insert', file: 'f', text: `with check (project_id in (select pm.project_id from public.project_members pm where pm.user_id = (select auth.uid())))` })).toBe(true)
    expect(writesThroughAnyProjectMember({ table: 't', name: 'p', command: 'insert', file: 'f', text: `with check (project_id in (select pm.project_id from public.project_members pm where pm.user_id = (select auth.uid()) and pm.role <> 'viewer'))` })).toBe(false)
    expect(writesThroughAnyProjectMember({ table: 't', name: 'p', command: 'all', file: 'f', text: `using (exists (select 1 from project_members pm where pm.role in ('owner','admin')))` })).toBe(false)
    // auth.role() and has_project_role(...) are not a check on the project_members row's role.
    expect(writesThroughAnyProjectMember({ table: 't', name: 'p', command: 'update', file: 'f', text: `using ((select auth.role()) = 'service_role' or project_id in (select project_id from project_members where user_id = auth.uid()) or private.has_project_role(project_id, array['owner']))` })).toBe(true)
    expect(writesThroughAnyProjectMember({ table: 't', name: 'p', command: 'select', file: 'f', text: `using (project_id in (select project_id from project_members))` })).toBe(false)
  })
})
