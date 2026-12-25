-- 20261224200000_codebase_index_files
--
-- The codebase index follows GitHub's file list.
--
-- 1. project_codebase_index_files: one row per file the index has read, with
--    the blob id its parts were made from. A sweep compares that id with the
--    tree and reads only files that differ. Starts empty: a file without a row
--    is read once and compared with its stored parts, without a new embedding
--    when nothing changed. `repo_id` null marks a file sent with `mushi index`.
-- 2. project_repos gets what a run leaves for the next one.
-- 3. codebase_index_state: everything a run needs to know about an app's
--    files, in one answer (the paths alone were 28 pages for a large app).
-- 4. A second schedule goes on with unfinished repos every 10 minutes. The
--    hourly sweep (:17) stays as it is.
--
-- Service role only. Additive and idempotent: apply before the functions.
-- Rollback: select cron.unschedule('mushi-repo-indexer-continue');
--   drop function public.codebase_index_state(uuid, uuid);
--   drop table public.project_codebase_index_files;
--   alter table public.project_repos drop column index_files_behind,
--   drop column index_continue, drop column index_gone_held;

create table if not exists public.project_codebase_index_files (
  project_id uuid not null references public.projects(id) on delete cascade,
  repo_id uuid references public.project_repos(id) on delete cascade,
  file_path text not null,
  blob_sha text,
  parts integer,
  indexed_at timestamptz,
  failed_at timestamptz,
  constraint project_codebase_index_files_key unique nulls not distinct (project_id, repo_id, file_path)
);

comment on table public.project_codebase_index_files is
  'Which version (git blob id) of each file the codebase index holds. repo_id null: sent with `mushi index`. Service role only.';
comment on column public.project_codebase_index_files.parts is
  'Parts made from that version; 0 for a file that has none (empty, too large).';
comment on column public.project_codebase_index_files.failed_at is
  'The last attempt that failed, cleared by the next one that works. Such files are read last.';

-- By path: files that leave the index, and the date an excerpt was read.
create index if not exists idx_codebase_index_files_path
  on public.project_codebase_index_files (project_id, file_path);
-- Deleting a repo removes its rows.
create index if not exists idx_codebase_index_files_repo
  on public.project_codebase_index_files (repo_id);

alter table public.project_codebase_index_files enable row level security;
select public.require_second_step('public.project_codebase_index_files');
revoke all on table public.project_codebase_index_files from public, anon, authenticated;
grant select, insert, update, delete on table public.project_codebase_index_files to service_role;

alter table public.project_repos
  add column if not exists index_files_behind integer,
  add column if not exists index_continue boolean not null default false,
  add column if not exists index_gone_held jsonb;

comment on column public.project_repos.index_files_behind is
  'Files the index still has to read (new, changed or never compared), without those over the plan limit. Null until a sweep has counted.';
comment on column public.project_repos.index_continue is
  'The last run left files over and got further: the next run in 10 minutes goes on.';
comment on column public.project_repos.index_gone_held is
  '{files, of}: so many indexed files are missing from the repository that a sweep removed none. Null otherwise.';

create or replace function public.codebase_index_state(p_project uuid, p_repo uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $fn$
  with live as (
    select f.file_path, max(coalesce(f.last_modified, f.indexed_at, f.created_at)) as written_at
    from public.project_codebase_files f
    where f.project_id = p_project and f.tombstoned_at is null
    group by f.file_path
  ),
  held as (
    select s.file_path,
           max(s.blob_sha) filter (where s.repo_id = p_repo) as blob_sha,
           max(s.parts) filter (where s.repo_id = p_repo) as parts,
           max(s.failed_at) filter (where s.repo_id = p_repo) as failed_at,
           bool_or(s.repo_id is null) as uploaded
    from public.project_codebase_index_files s
    where s.project_id = p_project and (s.repo_id = p_repo or s.repo_id is null)
    group by s.file_path
  )
  -- One array per file: path, written_at (null: no live part), blob id, parts, failed_at, uploaded.
  select coalesce(jsonb_agg(jsonb_build_array(
    coalesce(l.file_path, h.file_path), l.written_at, h.blob_sha, h.parts, h.failed_at, coalesce(h.uploaded, false)
  )), '[]'::jsonb)
  from live l
  full join held h on h.file_path = l.file_path;
$fn$;

comment on function public.codebase_index_state(uuid, uuid) is
  'Per file of the app: what the codebase index holds, for one of its repos. Service role only.';

revoke all on function public.codebase_index_state(uuid, uuid) from public, anon, authenticated;
grant execute on function public.codebase_index_state(uuid, uuid) to service_role;

do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'cron') then
    raise notice 'pg_cron not installed; skipping mushi-repo-indexer-continue';
    return;
  end if;
  perform cron.unschedule(jobname) from cron.job where jobname = 'mushi-repo-indexer-continue';
  perform cron.schedule(
    'mushi-repo-indexer-continue',
    '3-53/10 * * * *',
    $cmd$select mushi.edge_function_post('webhooks-github-indexer', jsonb_build_object('mode', 'sweep', 'only', 'unfinished'));$cmd$
  );
end $$;

notify pgrst, 'reload schema';
