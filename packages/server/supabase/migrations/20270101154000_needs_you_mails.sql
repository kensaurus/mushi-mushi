-- A mail when a bug needs somebody who set up no phone and no team channel (ADR 0159, amended 2027-01-01).
--
-- To undo, in this order:
--   select cron.unschedule('mushi-needs-you-mails');
--   drop table public.needs_you_mails;
--   delete from public.mushi_runtime_config where key = 'needs_you_emails_enabled';
--
-- It is OFF until somebody switches it on. To switch it on (and 'false' to switch it off again):
--   update public.mushi_runtime_config set value = 'true', updated_at = now() where key = 'needs_you_emails_enabled';
--
-- One row per person the job looked at: which bugs wait to be mailed, which were mailed or seen, when the last
-- mail went out. Why not user_notice_settings: a row there means "this person set up notices on a device". The
-- console asks for a time zone only while there is none, and a finished voice report stays quiet when there is
-- one. A person without a device must not get such a row.
--
-- Written and read by the server only. Idempotent: safe to re-run.

create table if not exists public.needs_you_mails (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  waiting      jsonb not null default '{}'::jsonb check (jsonb_typeof(waiting) = 'object'),
  told         jsonb check (told is null or jsonb_typeof(told) = 'object'),
  last_mail_at timestamptz,
  round_at     timestamptz not null default now()
);

comment on table public.needs_you_mails is
  'Mails about bugs that need a person without a phone notice or team channel: what waits, what was told, and when the last mail went out. Server only.';
comment on column public.needs_you_mails.waiting is
  'Bug keys not mailed yet, each with the time since when it needs this person. A visit to the console after that time takes it out.';
comment on column public.needs_you_mails.told is
  'Bug keys this person was mailed about or saw in the console, each with the day it was last in Needs you; forgotten after two days outside it, at most 500. Null = nothing was looked at yet.';
comment on column public.needs_you_mails.last_mail_at is
  'The last mail. The next one waits at least 24 hours.';
comment on column public.needs_you_mails.round_at is
  'When a round last took this row. Whoever waited longest is first in the next round, and of two rounds at once only one saves and sends.';

alter table public.needs_you_mails enable row level security;
select public.require_second_step('public.needs_you_mails');
revoke all on public.needs_you_mails from public, anon, authenticated;
grant all on public.needs_you_mails to service_role;

insert into public.mushi_runtime_config (key, value)
values ('needs_you_emails_enabled', 'false')
on conflict (key) do nothing;

do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'cron') then
    raise notice 'pg_cron not installed; skipping mushi-needs-you-mails';
    return;
  end if;
  perform cron.unschedule(jobname) from cron.job where jobname = 'mushi-needs-you-mails';
  perform cron.schedule(
    'mushi-needs-you-mails',
    '52 * * * *',
    $cmd$select mushi.cron_http_post('api-repo/v1/internal/notices/tick', jsonb_build_object('trigger', 'cron', 'way', 'email')) where exists (select 1 from public.mushi_runtime_config where key = 'needs_you_emails_enabled' and value = 'true');$cmd$
  );
end $$;

notify pgrst, 'reload schema';
