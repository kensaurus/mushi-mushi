-- ============================================================================
-- 20261202310000_break_even
--
-- ADDITIVE: apply BEFORE deploying the api-loop function that reads and
-- writes these tables (/v1/admin/orgs/:orgId/break-even…). ADR 0098.
--
-- The break-even card: how many paying customers each app needs to cover
-- what it costs. The cost is a set of lines (component, formula, inputs,
-- source, confidence, as-of). Most lines are derived on read from what Mushi
-- already stores (metered AI, the spend ledger, connector snapshots); what is
-- new is the place to keep:
--
--   break_even_app_inputs   the prices an owner enters for an app (used only
--                           when no bound connector reads one), its channel
--                           mix (App Store / Google Play / Stripe), its
--                           category for the conversion benchmark, an owner's
--                           own conversion figure, and the table prefixes
--                           that are the app's on a shared Supabase project.
--   break_even_org_inputs   the team's own estimate of what it pays a month,
--                           so the card shows how much no imported bill
--                           explains yet ("not yet imported") instead of
--                           forcing the sum. It is the owner's figure, not a
--                           bill.
--   cost_model_lines        measured lines posted by the cost importer
--                           (scripts/cost-import.mjs): usage × list price,
--                           with the share of a shared resource and its basis.
--   cost_model_overrides    an owner's or admin's own figure for a component;
--                           it wins over every other line and is labelled.
--
-- RLS: team members read; only the service role (api-loop) writes, after the
-- route checked that the caller is a team owner or admin.
--
-- Verify after apply:
--   select count(*) from information_schema.tables where table_schema = 'public'
--     and table_name in ('break_even_app_inputs','break_even_org_inputs','cost_model_lines','cost_model_overrides'); -- 4
--   select relname, relrowsecurity from pg_class
--    where relname in ('break_even_app_inputs','break_even_org_inputs','cost_model_lines','cost_model_overrides'); -- t ×4
--   select tablename, policyname, roles, cmd from pg_policies
--    where tablename in ('break_even_app_inputs','break_even_org_inputs','cost_model_lines','cost_model_overrides');
-- ============================================================================

create table if not exists public.break_even_app_inputs (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null primary key references public.projects(id) on delete cascade,
  -- The prices entered on the card: [{ amount, currency: USD|JPY, period: month|year|lifetime|pack }].
  -- The API validates each entry; a connector's prices (RevenueCat, Stripe) win over these.
  prices jsonb not null default '[]'::jsonb check (jsonb_typeof(prices) = 'array' and jsonb_array_length(prices) <= 12 and pg_column_size(prices) <= 4096),
  -- Table-name prefixes that are this app's on a shared Supabase project (the split of its cost).
  table_prefixes text[] not null default '{}' check (cardinality(table_prefixes) <= 10),
  -- Channel mix as weights; null means "guess from the stores the app is in".
  mix_app_store numeric(6, 4) check (mix_app_store is null or mix_app_store between 0 and 1),
  mix_play numeric(6, 4) check (mix_play is null or mix_play between 0 and 1),
  mix_stripe numeric(6, 4) check (mix_stripe is null or mix_stripe between 0 and 1),
  -- Share of Stripe payments needing a currency conversion (+2% on stripe.com/jp/pricing).
  stripe_fx_share numeric(6, 4) not null default 0 check (stripe_fx_share between 0 and 1),
  category text not null default 'overall' check (category in (
    'overall', 'business', 'education', 'gaming', 'health_fitness', 'media_entertainment',
    'photo_video', 'productivity', 'shopping', 'social_lifestyle', 'travel', 'utilities')),
  conversion_override numeric(6, 5) check (conversion_override is null or (conversion_override > 0 and conversion_override <= 1)),
  updated_by uuid,
  updated_at timestamptz not null default now()
);
create index if not exists break_even_app_inputs_org on public.break_even_app_inputs (organization_id);

create table if not exists public.break_even_org_inputs (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  -- The owner's own estimate of what the team pays a month, across every app.
  -- Not a bill: the card labels it "your figure (estimate)".
  known_monthly_total_usd numeric(12, 2) check (known_monthly_total_usd is null or known_monthly_total_usd >= 0),
  known_as_of date,
  note text check (note is null or char_length(note) <= 500),
  updated_by uuid,
  updated_at timestamptz not null default now()
);

create table if not exists public.cost_model_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  -- Null: a cost of the team that belongs to no one app (shown as unattributed).
  project_id uuid references public.projects(id) on delete cascade,
  component text not null check (component ~ '^[a-z0-9_.-]{2,80}$'),
  vendor text not null check (vendor ~ '^[a-z0-9_-]{2,40}$'),
  label text not null check (char_length(label) between 1 and 120),
  -- Fixed lines: USD a month. Variable lines (component variable.*): USD per payer a month (the median).
  monthly_usd numeric(14, 4) not null check (monthly_usd >= 0),
  p90_usd numeric(14, 4) check (p90_usd is null or p90_usd >= 0),
  formula text not null check (char_length(formula) between 1 and 500),
  inputs jsonb not null default '{}'::jsonb check (jsonb_typeof(inputs) = 'object' and pg_column_size(inputs) <= 4096),
  source text not null check (source in ('measured', 'repo_derived', 'list_price', 'assumption')),
  confidence text not null check (confidence in ('high', 'medium', 'low')),
  as_of timestamptz not null,
  share_key text check (share_key is null or char_length(share_key) <= 120),
  share_fraction numeric(7, 6) check (share_fraction is null or share_fraction between 0 and 1),
  share_basis text check (share_basis is null or char_length(share_basis) <= 200),
  share_total_usd numeric(14, 4) check (share_total_usd is null or share_total_usd >= 0),
  posted_by uuid,
  updated_at timestamptz not null default now(),
  unique nulls not distinct (organization_id, project_id, component)
);
create index if not exists cost_model_lines_org on public.cost_model_lines (organization_id);

create table if not exists public.cost_model_overrides (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid references public.projects(id) on delete cascade,
  component text not null check (component ~ '^[a-z0-9_.-]{2,80}$'),
  vendor text not null default 'override' check (vendor ~ '^[a-z0-9_-]{2,40}$'),
  monthly_usd numeric(14, 4) not null check (monthly_usd >= 0),
  note text check (note is null or char_length(note) <= 300),
  set_by uuid,
  updated_at timestamptz not null default now(),
  unique nulls not distinct (organization_id, project_id, component)
);
create index if not exists cost_model_overrides_org on public.cost_model_overrides (organization_id);

alter table public.break_even_app_inputs enable row level security;
alter table public.break_even_org_inputs enable row level security;
alter table public.cost_model_lines enable row level security;
alter table public.cost_model_overrides enable row level security;

do $$
declare t text;
begin
  foreach t in array array['break_even_app_inputs', 'break_even_org_inputs', 'cost_model_lines', 'cost_model_overrides'] loop
    execute format('drop policy if exists %I on public.%I', t || '_member_select', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using ((select private.is_org_member(organization_id)))',
      t || '_member_select', t);
    execute format('drop policy if exists %I on public.%I', t || '_service_write', t);
    execute format('create policy %I on public.%I for all to service_role using (true) with check (true)', t || '_service_write', t);
    execute format('revoke all on table public.%I from anon', t);
    execute format('revoke all on table public.%I from authenticated', t);
    execute format('grant select on table public.%I to authenticated', t);
  end loop;
end $$;

comment on table public.break_even_app_inputs is
  'ADR 0098: an app''s entered prices, channel mix, benchmark category, conversion figure and Supabase table prefixes. Written only by api-loop for team owners and admins.';
comment on table public.break_even_org_inputs is
  'ADR 0098: the owner''s own estimate of the team''s monthly total (not a bill), for the not-yet-imported residual. Written only by api-loop for team owners and admins.';
comment on table public.cost_model_lines is
  'ADR 0098: measured cost lines posted by the cost importer (formula, inputs, source, confidence, share). Written only by api-loop.';
comment on table public.cost_model_overrides is
  'ADR 0098: an owner''s or admin''s own figure for a cost component; it wins over every other line. Written only by api-loop.';
