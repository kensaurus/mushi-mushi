-- =============================================================================
-- 20261227140000_repo_identity
--
-- An app keeps its GitHub repository when the repository is renamed (ADR 0165).
--
-- 1. project_repos keeps GitHub's number of the repository, which stays the same
--    through a rename, and what the console says about a rename.
-- 2. move_renamed_repository() moves the name in every table that decides
--    something, for the apps the caller proved, in one transaction with its
--    audit row.
--
-- Additive: four nullable columns, one index, two functions for the service
-- role. No row changes here; the numbers fill in with the next GitHub delivery.
--
-- Order: before the functions webhooks-github-indexer, api and api-*.
--
-- Way back: deploy the old functions first, then
--   drop function public.move_renamed_repository(bigint, bigint, text, text, uuid, uuid);
--   drop function public.github_repo_name(text);
-- The columns may stay: nothing else reads them.
-- =============================================================================
set local lock_timeout = '5s';

alter table public.project_repos
  add column if not exists github_repo_id bigint,
  add column if not exists former_names text[],
  add column if not exists renamed_at timestamptz,
  add column if not exists reconnect_needed_at timestamptz;

comment on column public.project_repos.github_repo_id is
  'GitHub''s number of the repository. Filled by a signed delivery of the installation in this row, or by the connect flow. Once it is set, the name alone never matches a delivery (ADR 0165).';
comment on column public.project_repos.former_names is
  'Earlier names (owner/repo, lower case), oldest first, at most ten.';
comment on column public.project_repos.renamed_at is 'When the latest rename was taken over.';
comment on column public.project_repos.reconnect_needed_at is
  'Since when GitHub delivers for this repository under another installation, or for another repository under this name. A person connects it again.';

create index if not exists idx_project_repos_github_repo_id
  on public.project_repos (github_repo_id) where github_repo_id is not null;

-- owner/repo in lower case out of a GitHub address. Any other text comes back
-- in lower case and so equals no repository name.
create or replace function public.github_repo_name(p_url text)
returns text
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.regexp_replace(
    pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.btrim(p_url)), '^https?://(www\.)?github\.com/', ''),
    '(\.git)?/?$', '')
$$;

-- The caller proved with GitHub that repository p_github_repo_id is now called
-- p_new. Which rows of project_repos move:
--   * p_project_id null (a signed delivery): rows of installation
--     p_installation_id with this number, or without a number and named p_old.
--   * p_project_id set (a person connects the repository again): rows of that
--     app with this number.
-- Two installations never touch each other's rows.
create or replace function public.move_renamed_repository(
  p_github_repo_id bigint,
  p_installation_id bigint,
  p_old text,
  p_new text,
  p_project_id uuid default null,
  p_actor_id uuid default null
)
returns table (moved_project_id uuid, old_name text)
language plpgsql
set search_path = public
as $$
declare
  r         record;
  v_new     text := lower(p_new);
  v_url     text := 'https://github.com/' || p_new;
  v_old     text;
  v_from    text;   -- address of a pull request under the old name, up to its number
  v_to      text;
  v_twin    uuid;
  v_former  text[];
  v_renamed boolean;
begin
  if p_github_repo_id is null or p_github_repo_id <= 0
     or p_new is null or p_new !~ '^[A-Za-z0-9._-]{1,100}/[A-Za-z0-9._-]{1,100}$'
     or (p_project_id is null and p_installation_id is null) then
    raise exception 'move_renamed_repository: a repository number, a name and an installation or app are needed'
      using errcode = '22023';
  end if;

  for r in
    select pr.id, pr.project_id, pr.repo_url, pr.is_primary, pr.indexing_enabled, pr.github_repo_id, pr.former_names
      from public.project_repos pr
     where pr.repo_url is distinct from v_url
       and case when p_project_id is null
             then pr.github_app_installation_id = p_installation_id
                  and (pr.github_repo_id = p_github_repo_id
                       or (pr.github_repo_id is null and p_old is not null
                           and public.github_repo_name(pr.repo_url) = lower(p_old)))
             else pr.project_id = p_project_id and pr.github_repo_id = p_github_repo_id
           end
     -- The row in use first: a retired one (below) must find it, not take its place.
     order by pr.is_primary desc, pr.indexing_enabled desc nulls last, pr.id
       for update
  loop
    v_old := public.github_repo_name(r.repo_url);
    v_renamed := v_old <> v_new;

    -- Somebody already added the new name by hand: that row goes on, and this
    -- one stays as a retired row, because the index and older runs point at it.
    select pr.id into v_twin
      from public.project_repos pr
     where pr.project_id = r.project_id and pr.id <> r.id
       and public.github_repo_name(pr.repo_url) = v_new
     order by (pr.repo_url = v_url) desc, pr.id
     limit 1;

    -- Every name before this one, once each, the latest last. A name it has again is no former name.
    select array_agg(x.name order by x.pos) into v_former
      from (select n.name, max(n.pos) as pos
              from unnest(coalesce((select t.former_names from public.project_repos t where t.id = v_twin), '{}')
                          || coalesce(r.former_names, '{}') || v_old) with ordinality as n(name, pos)
             where n.name <> v_new
             group by n.name) x;
    v_former := v_former[greatest(1, cardinality(v_former) - 9):];

    if v_twin is not null then
      -- Done before: a repeated delivery changes nothing.
      if exists (select 1 from public.project_repos pr
                  where pr.id = v_twin and pr.github_repo_id = p_github_repo_id)
         and r.github_repo_id = p_github_repo_id and not r.is_primary then
        continue;
      end if;
      update public.project_repos
         set is_primary = false, indexing_enabled = false, index_files_indexed = null, github_repo_id = p_github_repo_id
       where id = r.id;
      update public.project_repos
         set github_repo_id = p_github_repo_id, is_primary = is_primary or r.is_primary, reconnect_needed_at = null,
             indexing_enabled = coalesce(indexing_enabled, false) or coalesce(r.indexing_enabled, false),
             former_names = v_former,
             renamed_at = case when v_renamed then now() else renamed_at end,
             -- Added by hand it has no installation, and without one no delivery reaches the app.
             github_app_installation_id = case when p_project_id is null
               then coalesce(github_app_installation_id, p_installation_id) else github_app_installation_id end
       where id = v_twin;
      -- What the index read from it belongs to the row in use: the retired one reads nothing any more.
      update public.project_codebase_index_files f set repo_id = v_twin
       where f.repo_id = r.id and not exists (
               select 1 from public.project_codebase_index_files o where o.repo_id = v_twin and o.file_path = f.file_path);
      delete from public.project_codebase_index_files f where f.repo_id = r.id;
    else
      update public.project_repos
         set repo_url = v_url, github_repo_id = p_github_repo_id, reconnect_needed_at = null,
             former_names = v_former,
             renamed_at = case when v_renamed then now() else renamed_at end
       where id = r.id;
    end if;

    update public.project_settings s set github_repo_url = v_url
     where s.project_id = r.project_id and public.github_repo_name(s.github_repo_url) = v_old;
    update public.project_settings s set codebase_repo_url = v_url
     where s.project_id = r.project_id and public.github_repo_name(s.codebase_repo_url) = v_old;
    update public.organization_integration_settings o set github_repo_url = v_url
     where o.organization_id = (select p.organization_id from public.projects p where p.id = r.project_id)
       and public.github_repo_name(o.github_repo_url) = v_old;
    update public.project_integrations i
       set config = i.config || jsonb_build_object('owner', split_part(p_new, '/', 1), 'repo', split_part(p_new, '/', 2))
     where i.project_id = r.project_id and i.integration_type = 'github'
       and lower((i.config ->> 'owner') || '/' || (i.config ->> 'repo')) = v_old;
    update public.project_integrations i set config = i.config || jsonb_build_object('repo_url', v_url)
     where i.project_id = r.project_id and i.integration_type = 'github'
       and public.github_repo_name(i.config ->> 'repo_url') = v_old;

    -- The tables below hold the name in lower case: a change of case alone stops here.
    if v_renamed then
      update public.fix_merge_gates g set repo = v_new where g.project_id = r.project_id and lower(g.repo) = v_old;
      update public.fix_merge_queue q set repo = v_new where q.project_id = r.project_id and lower(q.repo) = v_old;
      update public.release_rollbacks b set repo = v_new where b.project_id = r.project_id and lower(b.repo) = v_old;
      update public.fix_reviews f set repo = v_new where f.project_id = r.project_id and lower(f.repo) = v_old;
      update public.ci_placement_watches w set repo = v_new where w.project_id = r.project_id and lower(w.repo) = v_old;
      update public.repo_housekeeping_items h set repo = v_new where h.project_id = r.project_id and lower(h.repo) = v_old;

      -- Unique per name: a row that already stands under the new name wins, the old one stays history.
      update public.release_trains t set repo = v_new
       where t.project_id = r.project_id and t.repo = v_old
         and not (t.state in ('building', 'testing') and exists (
               select 1 from public.release_trains o where o.repo = v_new and o.state in ('building', 'testing')));
      update public.bug_guards b set repo = v_new
       where b.project_id = r.project_id and b.repo = v_old
         and not exists (select 1 from public.bug_guards o
                          where o.project_id = b.project_id and o.repo = v_new and o.test_path = b.test_path
                            and o.test_name = b.test_name and o.report_id = b.report_id);
      update public.pr_checks c set repo = v_new
       where c.project_id = r.project_id and c.repo = v_old
         and not exists (select 1 from public.pr_checks o
                          where o.project_id = c.project_id and o.repo = v_new
                            and o.pr_number = c.pr_number and o.head_sha = c.head_sha);
      update public.ci_pull_requests c set repo = v_new
       where c.project_id = r.project_id and c.repo = v_old
         and not exists (select 1 from public.ci_pull_requests o
                          where o.project_id = c.project_id and o.repo = v_new and o.number = c.number);
      update public.ci_cost_fix_jobs c set repo = v_new
       where c.project_id = r.project_id and c.repo = v_old
         and not (c.status in ('queued', 'running') and exists (
               select 1 from public.ci_cost_fix_jobs o
                where o.project_id = c.project_id and lower(o.repo) = v_new and o.status in ('queued', 'running')
                  and o.workflow_path is not distinct from c.workflow_path and o.kind is not distinct from c.kind));

      -- Pull requests are matched by their address. Merged ones stay as they are: GitHub forwards the link,
      -- and a touched row would look like new work.
      v_from := 'https://github.com/' || v_old || '/pull/';
      v_to   := 'https://github.com/' || v_new || '/pull/';
      update public.fix_attempts f set pr_url = v_to || substr(f.pr_url, length(v_from) + 1)
       where f.project_id = r.project_id and starts_with(lower(f.pr_url), v_from)
         and f.merged_at is null and f.pr_state is distinct from 'merged'
         and (f.combined_into is not null or (
               not exists (select 1 from public.fix_attempts o
                            where o.combined_into is null and o.pr_url = v_to || substr(f.pr_url, length(v_from) + 1))
               -- Two spellings of one address would end as one: the newer row takes it.
               and not exists (select 1 from public.fix_attempts o
                                where o.project_id = f.project_id and o.combined_into is null
                                  and lower(o.pr_url) = lower(f.pr_url) and (o.created_at, o.id) > (f.created_at, f.id))));
      -- An open report's link is compared with its fix's.
      update public.reports f set fix_pr_url = v_to || substr(f.fix_pr_url, length(v_from) + 1)
       where f.project_id = r.project_id and f.status = 'fixing' and starts_with(lower(f.fix_pr_url), v_from);
      update public.fix_change_requests f set pr_url = v_to || substr(f.pr_url, length(v_from) + 1)
       where f.project_id = r.project_id and starts_with(lower(f.pr_url), v_from)
         and not (f.status in ('queued', 'dispatched', 'running') and exists (
               select 1 from public.fix_change_requests o
                where o.status in ('queued', 'dispatched', 'running')
                  and o.pr_url = v_to || substr(f.pr_url, length(v_from) + 1)));
      update public.fix_review_followups f set pr_url = v_to || substr(f.pr_url, length(v_from) + 1)
       where f.project_id = r.project_id and starts_with(lower(f.pr_url), v_from);
      update public.sdk_upgrade_jobs f set pr_url = v_to || substr(f.pr_url, length(v_from) + 1)
       where f.project_id = r.project_id and starts_with(lower(f.pr_url), v_from);
      update public.fix_regressions f set revert_pr_url = v_to || substr(f.revert_pr_url, length(v_from) + 1)
       where f.project_id = r.project_id and starts_with(lower(f.revert_pr_url), v_from);
      update public.release_rollbacks f set revert_pr_url = v_to || substr(f.revert_pr_url, length(v_from) + 1)
       where f.project_id = r.project_id and starts_with(lower(f.revert_pr_url), v_from);
    end if;

    if v_renamed or v_twin is not null then
    insert into public.audit_logs (project_id, actor_id, actor_email, actor_type, action, resource_type, resource_id, metadata)
    values (r.project_id, coalesce(p_actor_id, '00000000-0000-0000-0000-000000000000'),
            case when p_actor_id is null then 'github@mushi-mushi' end,
            case when p_actor_id is null then 'system' else 'user' end,
            'repo.renamed', 'github_repo', r.id::text,
            jsonb_build_object('github_repo_id', p_github_repo_id, 'from', v_old, 'to', p_new,
                               'already_connected', v_twin is not null));
    end if;

    moved_project_id := r.project_id;
    old_name := v_old;
    return next;
  end loop;
end;
$$;

comment on function public.move_renamed_repository(bigint, bigint, text, text, uuid, uuid) is
  'Moves a renamed GitHub repository in every table that decides something, with one audit row per app, in one transaction. The caller proves the new name with GitHub first (ADR 0165).';

revoke all on function public.github_repo_name(text) from public, anon, authenticated;
revoke all on function public.move_renamed_repository(bigint, bigint, text, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.github_repo_name(text) to service_role;
grant execute on function public.move_renamed_repository(bigint, bigint, text, text, uuid, uuid) to service_role;
