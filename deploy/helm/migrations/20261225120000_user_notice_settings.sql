-- Notices on phones and browsers follow the bug (ADR 0159, docs/execplans/console-on-the-phone.md items 1 to 3).
--
-- To undo, in this order (every person's switches, quiet hours and time zone are lost with the table):
--   select cron.unschedule('mushi-phone-notices');
--   drop table public.user_notice_settings;
--
-- One row per person who signed up a device: which of the three notices they want, whether critical bugs may
-- come in quiet hours, those hours in their own time zone, when the last notice went out, and what they were
-- told already. Written by the server only (PUT /v1/push/settings, _shared/bug-notices-run.ts); a person may
-- read their own row. Rows are made by that route alone, and the job calls the server only while a person
-- with a row has a device and a switch on: so the table can be there before the functions are.
--
-- Idempotent: safe to re-run.

create table if not exists public.user_notice_settings (
  user_id           uuid primary key references auth.users(id) on delete cascade,
  serious           boolean not null default true,
  ready             boolean not null default true,
  stuck             boolean not null default true,
  critical_at_night boolean not null default false,
  time_zone         text not null check (char_length(time_zone) between 1 and 64),
  quiet_from        smallint not null default 22 check (quiet_from between 0 and 23),
  quiet_to          smallint not null default 8 check (quiet_to between 0 and 23),
  last_sent_at      timestamptz,
  told              jsonb check (told is null or jsonb_typeof(told) = 'object'),
  round_at          timestamptz not null default now()
);

comment on table public.user_notice_settings is
  'Notices on phones and browsers, per person: the switches, quiet hours, and what was told. Written by the server only.';
comment on column public.user_notice_settings.critical_at_night is
  'Critical bugs are told in quiet hours too. Off: quiet hours hold every notice, and the first round after them sends one for all that waited.';
comment on column public.user_notice_settings.time_zone is
  'IANA name from the person''s browser. The server refuses one it does not know.';
comment on column public.user_notice_settings.quiet_from is
  'Local hour in which quiet hours start; they end when quiet_to starts. The same number twice: no quiet hours.';
comment on column public.user_notice_settings.last_sent_at is
  'The last try to send a notice; the next one waits two hours, ten minutes for a critical bug.';
comment on column public.user_notice_settings.told is
  'Bug keys this person was told, each with the day it was last in Needs you; forgotten after two days outside it, at most 500. Null = nothing was looked at yet: the first round learns what is there and sends nothing. Used for nothing else.';
comment on column public.user_notice_settings.round_at is
  'When a round last took this row. The next round starts with whoever waited longest, and of two rounds at once only one saves and sends.';

alter table public.user_notice_settings enable row level security;
select public.require_second_step('public.user_notice_settings');

drop policy if exists user_notice_settings_owner_select on public.user_notice_settings;
create policy user_notice_settings_owner_select on public.user_notice_settings
  for select to authenticated
  using ((select auth.uid()) = user_id);

revoke all on public.user_notice_settings from public, anon, authenticated;
grant select on public.user_notice_settings to authenticated;
grant all on public.user_notice_settings to service_role;

do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'cron') then
    raise notice 'pg_cron not installed; skipping mushi-phone-notices';
    return;
  end if;
  perform cron.unschedule(jobname) from cron.job where jobname = 'mushi-phone-notices';
  perform cron.schedule(
    'mushi-phone-notices',
    '*/5 * * * *',
    $cmd$select mushi.cron_http_post('api-repo/v1/internal/notices/tick', jsonb_build_object('trigger', 'cron')) where exists (select 1 from public.user_notice_settings s join public.user_push_subscriptions d on d.user_id = s.user_id where s.serious or s.ready or s.stuck);$cmd$
  );
end $$;

notify pgrst, 'reload schema';
