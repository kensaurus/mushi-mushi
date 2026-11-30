-- 2026-11-30: the local follow-up list's rows in one call (DB-load pass; BL-260 in docs/BACKLOG.md).
--
-- Its own file: 20261130120000 (project_access_roles, project_latest_reports)
-- was already applied when this function was added.
--
-- Additive and service-role only. api/routes/local-followups.ts falls back to
-- the table-by-table reads on any RPC error, so an edge deploy may land
-- before this migration.

set lock_timeout = '5s';

-- local_followup_inputs(project, agents[], since, limit): GET
--    /v1/admin/projects/:id/local-followups, which every `mushi work --daemon`
--    lane polls each 15 min (~1.1k lists a day), read fix_attempts, then
--    fix_reviews, fix_review_followups and fix_events three times: ~6
--    PostgREST calls a list (3,408 for 561 lists in 12 h). This returns the
--    same rows in one call; every rule stays in TypeScript. `live` mirrors the
--    route's own filter (not merged, not closed), a superset of the attempts
--    it offers; rows for the others are ignored there.

create or replace function public.local_followup_inputs(
  p_project_id uuid,
  p_agents text[],
  p_since timestamptz,
  p_limit integer
)
returns jsonb
language sql
stable
set search_path = public
as $$
  with a as (
    select fa.id, fa.project_id, fa.report_id, fa.agent, fa.pr_url, fa.pr_number, fa.pr_state,
           fa.merged_at, fa.repo_id, fa.commit_sha, fa.ci_infra, fa.created_at
    from public.fix_attempts fa
    where fa.project_id = p_project_id
      and fa.agent = any(p_agents)
      and fa.pr_url is not null
      and fa.merged_at is null
      and fa.created_at >= p_since
    order by fa.created_at desc
    limit p_limit
  ),
  live as (
    select a.id from a
    where a.pr_state is distinct from 'merged' and a.pr_state is distinct from 'closed'
  )
  select jsonb_build_object(
    'attempts', coalesce((select jsonb_agg(to_jsonb(a) - 'created_at' order by a.created_at desc) from a), '[]'::jsonb),
    'reviews', coalesce((
      select jsonb_agg(jsonb_build_object('fix_attempt_id', r.fix_attempt_id, 'status', r.status, 'verdict', r.verdict, 'head_sha', r.head_sha, 'findings', r.findings))
      from public.fix_reviews r
      where r.fix_attempt_id in (select id from live)
    ), '[]'::jsonb),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object('fix_attempt_id', e.fix_attempt_id, 'kind', e.kind, 'dedupe_key', e.dedupe_key))
      from public.fix_events e
      where e.fix_attempt_id in (select id from live)
        and (e.dedupe_key like 'local-followup:%' or e.dedupe_key like 'local-followup-skip:%' or e.dedupe_key like 'local-ci-repair-request:%')
    ), '[]'::jsonb),
    'cloud_rounds', coalesce((
      select jsonb_agg(jsonb_build_object('fix_attempt_id', f.fix_attempt_id, 'head_sha_before', f.head_sha_before))
      from public.fix_review_followups f
      where f.fix_attempt_id in (select id from live) and f.cursor_agent_id is not null
    ), '[]'::jsonb)
  )
$$;

comment on function public.local_followup_inputs(uuid, text[], timestamptz, integer) is
  'The rows GET /v1/admin/projects/:id/local-followups reads (attempts, their reviews, local round / skip / CI-repair-request events, cloud rounds) in one call. api/routes/local-followups.ts listInputs.';

revoke all on function public.local_followup_inputs(uuid, text[], timestamptz, integer) from public, anon, authenticated;
grant execute on function public.local_followup_inputs(uuid, text[], timestamptz, integer) to service_role;
