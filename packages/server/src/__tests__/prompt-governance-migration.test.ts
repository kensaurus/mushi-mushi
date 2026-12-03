/**
 * FILE: prompt-governance-migration.test.ts
 * PURPOSE: 20261202210000_prompt_governance (ADR 0089), read as text. The
 *          behaviour itself is exercised on a real Postgres in
 *          scripts/sql-tests (bare-Postgres run); this pins the shape so a
 *          later edit cannot quietly drop a control:
 *            - prompt_versions content is immutable, and exposure rises only
 *              inside approve_prompt_rollout;
 *            - approval needs owner/admin, a passing golden-set run of the
 *              same text, or an owner's written reason, and writes an audit row;
 *            - automatic promotion is gone;
 *            - scores are keyed per stage and row; the judge never scores itself.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const sql = readFileSync(resolve(__dirname, '../../supabase/migrations/20261202210000_prompt_governance.sql'), 'utf8')
  .replace(/--[^\n]*/g, '')

function fn(name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`)
  expect(start, name).toBeGreaterThan(-1)
  const body = sql.slice(start)
  const tag = /as (\$[a-z_]*\$)/.exec(body)![1]!
  const open = body.indexOf(tag)
  return body.slice(0, body.indexOf(tag, open + tag.length) + tag.length)
}

describe('prompt_versions guard', () => {
  const guard = fn('prompt_versions_guard')

  it('treats API sessions as untrusted and hashes every insert', () => {
    expect(guard).toMatch(/v_trusted boolean := session_user <> 'authenticator'/)
    expect(guard).toMatch(/new\.content_hash := public\.prompt_version_content_hash\(new\.prompt_template, new\.judge_rubric\)/)
  })

  it('never lets content change, for anyone', () => {
    for (const col of ['prompt_template', 'judge_rubric', 'stage', 'project_id', 'version']) {
      expect(guard).toContain(`new.${col} is distinct from old.${col}`)
    }
    // The immutability check comes before the trusted-session early return.
    expect(guard.indexOf('new.prompt_template is distinct from old.prompt_template')).toBeLessThan(guard.indexOf('if v_trusted then'))
  })

  it('needs the approval setting for any rise in exposure', () => {
    expect(guard).toMatch(/v_approved := coalesce\(current_setting\('mushi\.prompt_rollout_approval', true\), ''\) = new\.id::text/)
    for (const rise of [
      /coalesce\(new\.is_active, false\) and not coalesce\(old\.is_active, false\)/,
      /coalesce\(new\.traffic_percentage, 0\) > coalesce\(old\.traffic_percentage, 0\)/,
      /coalesce\(new\.rollout_canary_pct, 0\) > coalesce\(old\.rollout_canary_pct, 0\)/,
      /old\.archived_at is not null and new\.archived_at is null/,
    ]) expect(guard).toMatch(rise)
    expect(guard).toMatch(/if v_raises and not v_approved then\s+raise exception/)
  })

  it('runs before every insert, update and delete, and API roles cannot write the table', () => {
    expect(sql).toMatch(/create trigger trg_prompt_versions_guard\s+before insert or update or delete on public\.prompt_versions/)
    expect(sql).toMatch(/revoke insert, update, delete, truncate, references, trigger on public\.prompt_versions from anon, authenticated;/)
  })
})

describe('approve_prompt_rollout', () => {
  const approve = fn('approve_prompt_rollout')

  it('is service-role only and refuses global rows and non-admins', () => {
    expect(approve).toMatch(/security definer/)
    expect(sql).toMatch(/revoke execute on function public\.approve_prompt_rollout\([^)]*\) from public, anon, authenticated;/)
    expect(sql).toMatch(/grant execute on function public\.approve_prompt_rollout\([^)]*\) to service_role;/)
    expect(approve).toMatch(/Global default prompts change only through a reviewed release/)
    expect(approve).toMatch(/v_role not in \('owner', 'admin'\)/)
  })

  it('ties the golden-set run to the same text and the current baseline', () => {
    expect(approve).toMatch(/v_run\.content_hash <> v_pv\.content_hash/)
    expect(approve).toMatch(/v_run\.baseline_content_hash is distinct from v_active\.content_hash/)
    expect(approve).toMatch(/interval '30 days'/)
  })

  it('without a passing run, only an owner with a reason may approve', () => {
    expect(approve).toMatch(/if p_eval_run_id is null or not v_run\.passed then[\s\S]+length\(v_reason\) < 10[\s\S]+if v_role <> 'owner' then/)
  })

  it('sets the approval for this row only and writes an audit row with the evidence', () => {
    expect(approve).toMatch(/set_config\('mushi\.prompt_rollout_approval', v_pv\.id::text, true\)/)
    expect(approve).toMatch(/insert into audit_logs \(project_id, actor_id, actor_type, action, resource_type, resource_id, metadata\)/)
    for (const key of ['actor_role', 'from_version', 'to_version', 'to_content_hash', 'eval_run_id', 'eval_score', 'eval_baseline_score', 'override_reason']) {
      expect(approve).toContain(`'${key}'`)
    }
  })
})

describe('no automatic promotion, no self-grading', () => {
  it('promote_prompt_candidate refuses and nobody may call it', () => {
    expect(fn('promote_prompt_candidate')).toMatch(/raise exception/)
    expect(sql).toMatch(/revoke execute on function public\.promote_prompt_candidate\(uuid, text, text\) from public, anon, authenticated, service_role;/)
  })

  it('the judge stage takes no traffic split and is never scored', () => {
    expect(sql).toMatch(/add constraint prompt_versions_judge_no_split/)
    expect(fn('record_prompt_judge_score')).toMatch(/if p_stage = 'judge' then\s+return 0;/)
    expect(fn('record_prompt_judge_score_by_id')).toMatch(/stage in \('stage1', 'stage2'\)/)
    expect(fn('reconcile_prompt_version_scores')).toMatch(/pv\.stage in \('stage1', 'stage2'\)/)
  })

  it('the nightly rebuild matches stage as well as version', () => {
    const rebuild = fn('reconcile_prompt_version_scores')
    expect(rebuild).toMatch(/pv\.stage = s\.stage/)
    expect(rebuild).toMatch(/where pv\.id = a\.prompt_version_id/)
  })

  it('golden-set runs cannot be changed once written', () => {
    expect(fn('prompt_eval_runs_immutable')).toMatch(/raise exception/)
    expect(sql).toMatch(/revoke all on public\.prompt_eval_runs from public, anon, authenticated;/)
  })
})
