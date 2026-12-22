-- =============================================================================
-- 20261222140000_project_video_voices
--
-- App videos, "Compare voices" (ADR 0074, second note of 2026-12-22): one line of a video read
-- by several voices, and the voice a person picked. Lazycow Studio sends the samples and reads
-- the pick back when it makes that video again. Mushi makes no audio.
-- ADDITIVE and idempotent: apply BEFORE deploying `api` and `api-loop`. Until it is applied the
-- routes answer MIGRATION_PENDING (409), never a 500, and the console hides the button.
--
--   project_video_voices   one set per video (`ref`, the same as project_videos.ref). `options` is
--                          [{ id, name, group, paid, audio }], audio a base64 MP3 of at most
--                          90,000 bytes: 16 of them fit the 2 MiB check. No storage bucket, no
--                          signed links: the row goes with its project.
--
-- RLS: members SELECT through private.is_project_member, with the second step where the
-- person needs it (ADR 0093); writes go through the service client only.
--
-- Rollback:
--   drop table if exists public.project_video_voices;
--
-- Verification (after apply):
--   select policyname, permissive, cmd from pg_policies where tablename = 'project_video_voices';
-- =============================================================================
set lock_timeout = '3s';

create table if not exists public.project_video_voices (
  project_id  uuid not null references public.projects (id) on delete cascade,
  ref         text not null check (char_length(ref) between 1 and 120),
  app         text not null check (char_length(app) between 1 and 80),
  lang        text not null check (lang in ('ja', 'en')),
  line        text not null check (char_length(line) between 1 and 300),
  -- The voice the video has now, as its maker names it; null when it has none.
  current     text check (char_length(current) between 1 and 300),
  options     jsonb not null check (
    jsonb_typeof(options) = 'array'
    and jsonb_array_length(options) between 2 and 16
    and octet_length(options::text) <= 2097152
  ),
  -- The id of one of `options`; a new set clears it.
  pick        text check (char_length(pick) between 1 and 300),
  picked_at   timestamptz,
  -- When the set was sent. A pick does not change it.
  updated_at  timestamptz not null default now(),
  primary key (project_id, ref),
  constraint project_video_voices_picked check ((pick is null) = (picked_at is null))
);

comment on table public.project_video_voices is
  'ADR 0074: voices to compare for a video (one line read by each, from Lazycow Studio) and the one a person picked.';

alter table public.project_video_voices enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'project_video_voices' and policyname = 'project_video_voices_member_select') then
    create policy project_video_voices_member_select on public.project_video_voices
      for select to authenticated using ((select private.is_project_member(project_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'project_video_voices' and policyname = 'project_video_voices_service_write') then
    create policy project_video_voices_service_write on public.project_video_voices
      for all to service_role using (true) with check (true);
  end if;
end $$;

revoke all on table public.project_video_voices from anon, authenticated;
grant select on table public.project_video_voices to authenticated;
select public.require_second_step('public.project_video_voices');

notify pgrst, 'reload schema';
