-- =============================================================================
-- 20261222100000_project_videos
--
-- App videos (ADR 0074, note of 2026-12-22): a finished video of an app, kept with the
-- app and not inside one release's kit, so the console can show it without a release.
-- ADDITIVE and idempotent: apply BEFORE deploying `api` and `api-loop`. Until it is
-- applied the routes answer MIGRATION_PENDING (409), never a 500.
--
--   project_videos   one MP4 made outside Mushi (Lazycow Studio on the person's own
--                    computer, or an upload). `ref` groups the takes of one video.
--   videos:write     a new value project_api_keys.scopes may hold: the key "Connect Lazycow"
--                    makes. It opens the app video routes only, and mcp:write does not imply it.
--                    Every value the CHECK allowed before (20261202200000) is kept, and
--                    api_key_has_scope already needs a scope other than mcp:read verbatim.
--
-- Files: the existing private `release-kits` bucket (100 MB per object, video/mp4 allowed),
-- under <project_id>/videos/<id>.mp4. A kit's folder is <project_id>/<kit uuid>/, so the two
-- never meet, and deleting a project already empties <project_id>/ (_shared/project-files.ts).
-- No new bucket, no storage policy: files are read and written through links the api signs.
--
-- RLS: members SELECT through private.is_project_member, with the second step where the
-- person needs it (ADR 0093); writes go through the service client only.
--
-- Rollback:
--   drop table if exists public.project_videos;
--   (then remove the objects under <project_id>/videos/ in the release-kits bucket)
--   The scope may stay: revoke the keys that hold it.
--
-- Verification (after apply):
--   select policyname, permissive, cmd from pg_policies where tablename = 'project_videos';
--   select indexname from pg_indexes where tablename = 'project_videos';
--   select pg_get_constraintdef(oid) from pg_constraint where conname = 'project_api_keys_scopes_valid'; -- lists videos:write
-- =============================================================================
set lock_timeout = '3s';

create table if not exists public.project_videos (
  id            uuid primary key default gen_random_uuid(),
  project_id    uuid not null references public.projects (id) on delete cascade,
  title         text not null check (char_length(title) between 1 and 120),
  -- The name of the app the video is about, as the maker wrote it.
  app           text not null check (char_length(app) between 1 and 80),
  format        text not null check (format in ('tall', 'wide', 'square', 'store')),
  source        text not null check (source in ('lazycow', 'upload')),
  -- The takes of one video share a ref (cheezu/social-9x16); take counts up within it when the maker counts.
  ref           text not null check (char_length(ref) between 1 and 120),
  take          integer check (take is null or take >= 0),
  storage_path  text not null unique check (char_length(storage_path) between 10 and 200),
  bytes         bigint not null check (bytes > 0 and bytes <= 104857600),
  sha256        text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  -- Declared by the maker: Mushi does not read video containers.
  width         integer not null check (width between 1 and 8192),
  height        integer not null check (height between 1 and 8192),
  duration_ms   integer not null check (duration_ms between 1 and 120000),
  -- pending: reserved, the file is not checked yet · ready: stored, its size and hash checked.
  status        text not null default 'pending' check (status in ('pending', 'ready')),
  created_at    timestamptz not null default now(),
  -- One row per file in an app: sending the same file twice changes nothing. Also covers the project_id key.
  constraint project_videos_once unique (project_id, sha256)
);

comment on table public.project_videos is
  'ADR 0074: finished videos of an app (Lazycow Studio or an upload), kept with the app, no release needed. Files are in the private release-kits bucket under <project_id>/videos/.';

create index if not exists project_videos_ready
  on public.project_videos (project_id, created_at desc) where status = 'ready';

alter table public.project_videos enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'project_videos' and policyname = 'project_videos_member_select') then
    create policy project_videos_member_select on public.project_videos
      for select to authenticated using ((select private.is_project_member(project_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'project_videos' and policyname = 'project_videos_service_write') then
    create policy project_videos_service_write on public.project_videos
      for all to service_role using (true) with check (true);
  end if;
end $$;

revoke all on table public.project_videos from anon, authenticated;
grant select on table public.project_videos to authenticated;
select public.require_second_step('public.project_videos');

alter table public.project_api_keys
  drop constraint if exists project_api_keys_scopes_valid;

alter table public.project_api_keys
  add constraint project_api_keys_scopes_valid
  check (
    scopes <@ array['report:write', 'mcp:read', 'mcp:write', 'activity:write', 'rewards:read', 'voice:write', 'runner:write', 'worker:run', 'ops:write', 'fixes:merge', 'fixes:dispatch', 'videos:write']::text[]
    and cardinality(scopes) > 0
  );

comment on function public.api_key_has_scope(text[], text) is
  'True iff p_scopes grants p_required. mcp:write implies mcp:read. Other scopes (activity:write, rewards:read, voice:write, runner:write, worker:run, ops:write, fixes:merge, fixes:dispatch, videos:write) must be present verbatim.';

notify pgrst, 'reload schema';
