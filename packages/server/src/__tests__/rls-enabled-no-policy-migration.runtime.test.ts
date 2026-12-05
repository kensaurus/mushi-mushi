/**
 * Migration 20261205090000_rls_enabled_no_policy.
 *
 * Supabase's "RLS Enabled No Policy" advisor flags public tables that have
 * row level security and zero policies. This repo leaves a fixed set of
 * server-only tables in that state. The migration adds one permissive
 * policy that allows nothing (using false) for anon and authenticated on
 * those names only. Permissive, so a policy a later migration adds still
 * works; a restrictive false would cancel it with no error.
 *
 * A catalog sweep is the bug the previous attempt shipped: CREATE POLICY
 * on one table the migration role does not own rolls the whole batch back.
 * This test builds that case. One named table is owned by someone else,
 * one named table already has a policy, and one table is not on the list.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const FILE = '20261205090000_rls_enabled_no_policy.sql'
const MIGRATIONS = resolve(__dirname, '../../supabase/migrations')
const HELM = resolve(__dirname, '../../../../deploy/helm/migrations', FILE)

/** Tables this schema leaves with RLS on and no policy. */
const TARGETS = [
  'agent_behaviour_daily',
  'ai_probe_runs',
  'ai_probe_targets',
  'ai_scan_runs',
  'ai_scan_settings',
  'approvals',
  'audit_chain_checkpoints',
  'audit_chain_heads',
  'automation_switches',
  'ci_job_explanations',
  'console_knowledge_chunks',
  'integration_health_daily',
  'landing_page_views_daily',
  'lifecycle_email_optout',
  'lifecycle_email_sends',
  'linear_oauth_states',
  'llm_cost_reconciliations',
  'native_plugin_facts',
  'operator_users',
  'project_api_key_origins',
  'project_api_keys',
  'prompt_eval_runs',
  'prompt_promotion_proposals',
  'prompt_versions',
  'repo_digest_cache',
  'reporter_notifications_archive',
  'safety_events',
  'safety_stops',
  'security_check_leases',
  'security_check_runs',
  'security_check_settings',
  'sentry_intake_counts',
  'sentry_verdict_notes',
  'site_structure_scans',
  'slack_link_requests',
  'slack_user_links',
  'sso_domain_verifications',
  'ux_cause_marks',
  'wallet_debit_dead_letters',
] as const

const sql = readFileSync(resolve(MIGRATIONS, FILE), 'utf8')

let db: PGlite

const policies = async (table: string) => {
  const r = await db.query<{ polname: string; polpermissive: boolean; qual: string | null; chk: string | null }>(
    `select p.polname, p.polpermissive, pg_get_expr(p.polqual, p.polrelid) as qual,
            pg_get_expr(p.polwithcheck, p.polrelid) as chk
       from pg_policy p
      where p.polrelid = ('public.' || $1)::regclass
      order by p.polname`,
    [table],
  )
  return r.rows
}

const countAs = async (role: string, table: string) => {
  await db.exec(`set role ${role}`)
  try {
    const r = await db.query<{ n: number }>(`select count(*)::int as n from public.${table}`)
    return r.rows[0]!.n
  } finally {
    await db.exec('reset role')
  }
}

describe('migration 20261205090000_rls_enabled_no_policy on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin bypassrls;
      create role migrator nologin;
      create role other_owner nologin;
      grant migrator to current_user;
      grant other_owner to current_user;

      create table public.landing_page_views_daily (id int primary key);
      alter table public.landing_page_views_daily owner to migrator;
      alter table public.landing_page_views_daily enable row level security;
      grant select, insert on public.landing_page_views_daily to anon, authenticated;
      grant select on public.landing_page_views_daily to service_role;
      insert into public.landing_page_views_daily values (1);

      create table public.console_knowledge_chunks (id int primary key);
      alter table public.console_knowledge_chunks owner to other_owner;
      alter table public.console_knowledge_chunks enable row level security;
      insert into public.console_knowledge_chunks values (1);

      create table public.project_api_keys (id int primary key);
      alter table public.project_api_keys owner to migrator;
      alter table public.project_api_keys enable row level security;
      create policy api_keys_owner_select on public.project_api_keys
        for select to authenticated using (true);
      grant select on public.project_api_keys to authenticated;
      insert into public.project_api_keys values (1);

      create table public.advisor_unrelated (id int primary key);
      alter table public.advisor_unrelated owner to migrator;
      alter table public.advisor_unrelated enable row level security;
      insert into public.advisor_unrelated values (1);
    `)
    await db.exec('set role migrator')
    await db.exec(sql)
    await db.exec(sql)
    await db.exec('reset role')
  }, 30_000)

  afterAll(async () => {
    await db?.close()
  })

  it('names the confirmed tables and does not discover targets from the catalog', () => {
    for (const name of TARGETS) expect(sql, name).toContain(`'${name}'`)
    expect(sql).not.toMatch(/relrowsecurity/i)
    expect(readFileSync(HELM, 'utf8')).toBe(sql)
  })

  it('adds one permissive policy that allows nothing on a named table that had none', async () => {
    expect(await policies('landing_page_views_daily')).toEqual([
      { polname: 'rls_no_policy_deny', polpermissive: true, qual: 'false', chk: 'false' },
    ])
    const roles = await db.query<{ rolname: string }>(
      `select r.rolname
         from pg_policy p
         join pg_roles r on r.oid = any (p.polroles)
        where p.polrelid = 'public.landing_page_views_daily'::regclass
        order by r.rolname`,
    )
    expect(roles.rows.map((r) => r.rolname)).toEqual(['anon', 'authenticated'])
    expect(await countAs('anon', 'landing_page_views_daily')).toBe(0)
    await expect(db.exec(`
      set role anon;
      insert into public.landing_page_views_daily values (2);
    `)).rejects.toThrow(/row-level security policy/)
    await db.exec('reset role')
    expect(await countAs('service_role', 'landing_page_views_daily')).toBe(1)
  })

  it('skips a named table owned by another role and leaves an existing policy alone', async () => {
    expect(await policies('console_knowledge_chunks')).toEqual([])
    expect(await policies('project_api_keys')).toEqual([
      { polname: 'api_keys_owner_select', polpermissive: true, qual: 'true', chk: null },
    ])
    expect(await countAs('authenticated', 'project_api_keys')).toBe(1)
  })

  it('leaves room for a policy a later migration adds', async () => {
    await db.exec(`create policy later_owner_read on public.landing_page_views_daily for select to authenticated using (true)`)
    try {
      expect(await countAs('authenticated', 'landing_page_views_daily')).toBe(1)
      expect(await countAs('anon', 'landing_page_views_daily')).toBe(0)
    } finally {
      await db.exec(`drop policy later_owner_read on public.landing_page_views_daily`)
    }
  })

  it('does not touch a table that is not on the list', async () => {
    expect(await policies('advisor_unrelated')).toEqual([])
  })
})
