-- =============================================================================
-- Advisor lint rls_enabled_no_policy ("RLS Enabled No Policy").
--
-- These public tables are created in this repo with row level security and
-- no policy. Clients already receive no rows. service_role bypasses row
-- level security and is unchanged. One permissive policy for anon and
-- authenticated that allows nothing (using false) gives the advisor a policy
-- to see and keeps that denial. It is permissive, not restrictive: a
-- restrictive false would silently cancel any policy a later migration adds
-- (an owner read, say), and the table would stay closed with no error.
--
-- The names are the tables this schema leaves in that state. This is not a
-- catalog sweep: a table the migration role does not own is skipped, so one
-- custom table cannot roll the batch back. A table that already has a
-- policy is left as it is.
-- =============================================================================

do $$
declare
  t text;
  targets text[] := array[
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
    'wallet_debit_dead_letters'
  ];
  rel oid;
  owner oid;
begin
  foreach t in array targets loop
    rel := null;
    owner := null;
    select c.oid, c.relowner into rel, owner
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = t
       and c.relkind = 'r';
    if rel is null then
      continue;
    end if;
    if exists (select 1 from pg_catalog.pg_policy p where p.polrelid = rel) then
      continue;
    end if;
    if not pg_catalog.pg_has_role(current_user, owner, 'member') then
      raise notice 'rls_enabled_no_policy: skipped % (migration role does not own it)', t;
      continue;
    end if;
    begin
      execute format(
        'create policy rls_no_policy_deny on public.%I as permissive for all to anon, authenticated using (false) with check (false)',
        t
      );
    exception
      when insufficient_privilege then
        raise notice 'rls_enabled_no_policy: skipped % (%)', t, sqlerrm;
    end;
  end loop;
end
$$;
