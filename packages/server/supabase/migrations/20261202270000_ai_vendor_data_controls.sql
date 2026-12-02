-- AI vendor data controls (ADR 0097). Three project settings, each off by
-- default, read only by edge functions (project_settings is service_role
-- only; the console writes through the API, which audits every change).
--
-- openrouter_privacy: which model providers a project's own OpenRouter key
--   may reach. 'off' adds nothing; 'no_training' sends OpenRouter's
--   provider.data_collection = 'deny'; 'zero_retention' also sends
--   provider.zdr = true, and the project never runs on Mushi's own AI keys,
--   which cannot promise zero retention. Mushi's own OpenRouter calls always
--   ask for providers that don't train, whatever this says.
--
-- firecrawl_zdr: ask Firecrawl to keep nothing (zeroDataRetention on
--   scrapes, enterprise zdr on search). Firecrawl refuses the request when
--   the team has no ZDR (an Enterprise feature), so it stays off unless the
--   team turns it on.
--
-- assistant_use_platform_key: the in-app assistant (POST /v1/sdk/assistant)
--   answers end users on the project's own AI key. On, Mushi's own key may
--   answer when the project has none; the questions then go to Mushi's AI
--   vendors under Mushi's terms.

alter table public.project_settings
  add column if not exists openrouter_privacy text not null default 'off',
  add column if not exists firecrawl_zdr boolean not null default false,
  add column if not exists assistant_use_platform_key boolean not null default false;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'project_settings_openrouter_privacy_check'
      and conrelid = 'public.project_settings'::regclass
  ) then
    alter table public.project_settings
      add constraint project_settings_openrouter_privacy_check
      check (openrouter_privacy in ('off', 'no_training', 'zero_retention'));
  end if;
end $$;

comment on column public.project_settings.openrouter_privacy is
  'Which providers the project''s own OpenRouter key may reach: off | no_training (data_collection deny) | zero_retention (+ zdr; Mushi''s own keys are never used). ADR 0097.';
comment on column public.project_settings.firecrawl_zdr is
  'Send Firecrawl zero data retention (needs a Firecrawl team with ZDR). ADR 0097.';
comment on column public.project_settings.assistant_use_platform_key is
  'Let Mushi''s own AI key answer the in-app assistant when the project has no AI key of its own. Off by default. ADR 0097.';

-- Before this setting existed, the in-app assistant fell back to Mushi's own
-- key for every project. Projects that already have the assistant on keep
-- that behaviour, so their end users see no change; every other project
-- starts with it off. (On 2026-12-02 that is one project.)
update public.project_settings
  set assistant_use_platform_key = true
  where assistant_enabled is true
    and assistant_use_platform_key is false;
