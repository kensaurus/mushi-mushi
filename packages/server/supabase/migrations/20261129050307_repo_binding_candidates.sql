-- 2026-11-29: the projects bound to a GitHub repository, in one call.
--
-- webhooks-github-indexer/repo-projects.ts scopes every GitHub delivery to
-- the projects that bound `repository.full_name`. It ran four ILIKE reads per
-- delivery (project_repos.repo_url, project_settings.github_repo_url and
-- codebase_repo_url, organization_integration_settings.github_repo_url):
-- ~240-320 PostgREST calls an hour on 2026-11-29. This function returns the
-- same candidate rows from one call. It does not decide anything: the caller
-- still keeps only exact repository matches (isRepoUrl) and expands an
-- organization default to its projects, exactly as before. Nothing is cached.
--
-- `p_pattern` is the caller's ILIKE pattern, wildcards in the name already
-- escaped with backslashes (Postgres' default ILIKE escape), as PostgREST got
-- it. Additive and service-role only; the caller falls back to the four reads
-- while this function is missing (PGRST202).

set lock_timeout = '5s';

create or replace function public.repo_binding_candidates(p_pattern text)
returns table (source text, project_id uuid, organization_id uuid, url text)
language sql
stable
set search_path = public
as $$
  select 'project_repos.repo_url', r.project_id, null::uuid, r.repo_url
    from public.project_repos r
   where r.repo_url ilike p_pattern
  union all
  select 'project_settings.github_repo_url', s.project_id, null::uuid, s.github_repo_url
    from public.project_settings s
   where s.github_repo_url ilike p_pattern
  union all
  select 'project_settings.codebase_repo_url', s.project_id, null::uuid, s.codebase_repo_url
    from public.project_settings s
   where s.codebase_repo_url ilike p_pattern
  union all
  select 'organization_integration_settings.github_repo_url', null::uuid, o.organization_id, o.github_repo_url
    from public.organization_integration_settings o
   where o.github_repo_url ilike p_pattern
$$;

comment on function public.repo_binding_candidates(text) is
  'Candidate repository bindings (project_repos, project_settings, organization defaults) matching an ILIKE pattern, in one call for webhooks-github-indexer/repo-projects.ts. The caller filters exact matches.';

revoke all on function public.repo_binding_candidates(text) from public, anon, authenticated;
grant execute on function public.repo_binding_candidates(text) to service_role;
