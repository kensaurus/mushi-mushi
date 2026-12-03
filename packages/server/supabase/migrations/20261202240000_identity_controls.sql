-- ============================================================================
-- 20261202240000_identity_controls.sql — ADR 0093 (identity controls)
--
-- ADDITIVE. Apply BEFORE deploying `api` and the new `sso-domain-check`
-- function. Until it is applied the API reads "no team requires two-step
-- sign-in" (user_requires_mfa missing) and SSO domain routes answer
-- NOT_SET_UP.
--
--   1. organizations.require_mfa: a team setting "require two-step sign-in".
--      The API refuses one-step (aal1) console sessions of every member of
--      such a team. Only the service role may change it: owners and admins
--      change it through the API, which also checks their own session is
--      two-step. A trigger refuses the change from a browser session, since
--      `orgs_update_owner_admin` lets owners and admins update the row.
--   2. user_requires_mfa(uuid): one call for the API's check.
--      org_members_without_mfa(uuid): how many members have no verified
--      second factor, shown before an admin turns the rule on.
--   3. sso_domain_verifications: an SSO email domain routes sign-in only
--      after a DNS TXT record proves the team controls it. One token per
--      team and domain; a domain is verified for at most one team; re-checked
--      daily and lapsed after three failed checks in a row.
--   4. Existing SSO config domains become pending (unverified) rows, so the
--      console asks for the TXT record. The daily check removes unverified
--      domains from Supabase Auth on its first run.
--   5. The Enterprise plan no longer lists SCIM: Mushi does not offer it.
--   6. Daily cron: mushi-sso-domain-check (04:52 UTC).
--   7. slack_user_links + slack_link_requests: a Slack button acts only for a
--      Slack user linked to a Mushi member (one-time link confirmed in the
--      console), and runs as that member. Service role only.
-- ============================================================================

set lock_timeout = '5s';

-- ── 1. Team setting: require two-step sign-in ──────────────────────────────
alter table public.organizations
  add column if not exists require_mfa boolean not null default false,
  add column if not exists require_mfa_changed_at timestamptz,
  add column if not exists require_mfa_changed_by uuid;

comment on column public.organizations.require_mfa is
  'ADR 0093: when true, the API refuses one-step (aal1) console sessions of every member. Changed only through PATCH /v1/org/:id/security (service role).';

create or replace function public.organizations_guard_require_mfa()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if (new.require_mfa is distinct from old.require_mfa
      or new.require_mfa_changed_at is distinct from old.require_mfa_changed_at
      or new.require_mfa_changed_by is distinct from old.require_mfa_changed_by)
     and current_user in ('authenticated', 'anon') then
    raise exception 'require_mfa is changed through the Mushi API only'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_organizations_guard_require_mfa on public.organizations;
create trigger trg_organizations_guard_require_mfa
  before update on public.organizations
  for each row execute function public.organizations_guard_require_mfa();

-- ── 2. One call for the API's check ────────────────────────────────────────
create or replace function public.user_requires_mfa(p_user_id uuid)
returns boolean
language sql
stable
set search_path = public
as $$
  select exists (
    select 1
      from public.organization_members om
      join public.organizations o on o.id = om.organization_id
     where om.user_id = p_user_id
       and o.require_mfa
  )
$$;

comment on function public.user_requires_mfa(uuid) is
  'ADR 0093: true when the user belongs to a team that requires two-step sign-in. Called by _shared/mfa-policy.ts with the service key.';

revoke all on function public.user_requires_mfa(uuid) from public, anon, authenticated;
grant execute on function public.user_requires_mfa(uuid) to service_role;

-- How many members have no verified second factor yet (shown to owners and
-- admins before they turn the rule on). Reads auth.mfa_factors, so it runs
-- as its owner; service role only.
create or replace function public.org_members_without_mfa(p_organization_id uuid)
returns integer
language sql
stable
security definer
set search_path = public, auth
as $$
  select count(*)::integer
    from public.organization_members om
   where om.organization_id = p_organization_id
     and not exists (
       select 1 from auth.mfa_factors f
        where f.user_id = om.user_id
          and f.status = 'verified'
     )
$$;

revoke all on function public.org_members_without_mfa(uuid) from public, anon, authenticated;
grant execute on function public.org_members_without_mfa(uuid) to service_role;

-- ── 3. SSO domain ownership ────────────────────────────────────────────────
create table if not exists public.sso_domain_verifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  domain text not null,
  token text not null,
  status text not null default 'pending',
  verified_at timestamptz,
  last_checked_at timestamptz,
  last_check_error text,
  consecutive_failures integer not null default 0,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sso_domain_verifications_status_check
    check (status in ('pending', 'verified', 'lapsed')),
  constraint sso_domain_verifications_domain_check
    check (
      domain = lower(domain)
      and length(domain) <= 253
      and domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$'
    ),
  constraint sso_domain_verifications_token_check check (length(token) between 32 and 128),
  constraint sso_domain_verifications_org_domain_key unique (organization_id, domain)
);

-- A domain is verified for at most one team.
create unique index if not exists sso_domain_verifications_verified_domain_key
  on public.sso_domain_verifications (domain)
  where status = 'verified';

create index if not exists sso_domain_verifications_check_idx
  on public.sso_domain_verifications (status, last_checked_at);

comment on table public.sso_domain_verifications is
  'ADR 0093: proof (DNS TXT at _mushi-verification.<domain>) that a team controls an SSO email domain. Only verified domains are sent to Supabase Auth. Service role only; the API serves it.';

alter table public.sso_domain_verifications enable row level security;
revoke all on table public.sso_domain_verifications from anon, authenticated;
grant all on table public.sso_domain_verifications to service_role;

drop trigger if exists trg_sso_domain_verifications_updated_at on public.sso_domain_verifications;
create trigger trg_sso_domain_verifications_updated_at
  before update on public.sso_domain_verifications
  for each row execute function public.set_updated_at();

-- ── 4. Existing SSO config domains start unverified ────────────────────────
insert into public.sso_domain_verifications (organization_id, domain, token, status)
select distinct p.organization_id,
       lower(trim(trailing '.' from trim(d.domain))),
       encode(extensions.gen_random_bytes(24), 'hex'),
       'pending'
  from public.enterprise_sso_configs c
  join public.projects p on p.id = c.project_id
  cross join lateral unnest(c.domains) as d(domain)
 where p.organization_id is not null
   and lower(trim(trailing '.' from trim(d.domain)))
       ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$'
on conflict (organization_id, domain) do nothing;

-- ── 5. SCIM is not offered ─────────────────────────────────────────────────
update public.pricing_plans
   set feature_flags = feature_flags - 'scim'
 where feature_flags ? 'scim';

comment on column public.organization_members.joined_via is
  'How this user got access. invitation = accepted a /v1/invitations link. sso = signed in through the team''s SAML provider (reserved; Mushi does not offer SCIM provisioning, ADR 0093). personal_backfill = auto-created personal-org membership. founding_owner = created the org via /v1/org. direct_admin = direct INSERT, typically from a legacy admin tool.';

-- ── 6. Daily domain re-check ───────────────────────────────────────────────
do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'cron') then
    raise notice 'pg_cron not installed; skipping mushi-sso-domain-check schedule';
    return;
  end if;

  perform cron.unschedule(jobname)
     from cron.job
    where jobname = 'mushi-sso-domain-check';

  perform cron.schedule(
    'mushi-sso-domain-check',
    '52 4 * * *',
    $cron$select mushi.cron_http_post('sso-domain-check', jsonb_build_object('trigger', 'cron'));$cron$
  );
end $$;

-- ── 7. Slack users linked to Mushi members ─────────────────────────────────
-- A button in Slack (Dispatch fix, Resolve, Dismiss, Approve, …) acts only
-- for a Slack user linked to a Mushi member, and runs as that member.
-- The Slack user starts the link: an unlinked click answers with a one-time
-- link (15 minutes, shown only to them); a signed-in member opens it in the
-- console and confirms. Only a hash of the link's token is stored.
create table if not exists public.slack_user_links (
  id            uuid primary key default gen_random_uuid(),
  slack_team_id text not null check (slack_team_id ~ '^[A-Z][A-Z0-9]{2,30}$'),
  slack_user_id text not null check (slack_user_id ~ '^[A-Z][A-Z0-9]{2,30}$'),
  user_id       uuid not null references auth.users(id) on delete cascade,
  linked_at     timestamptz not null default now(),
  constraint slack_user_links_one_member unique (slack_team_id, slack_user_id)
);

create index if not exists slack_user_links_user on public.slack_user_links (user_id);

comment on table public.slack_user_links is
  'ADR 0093: which Mushi member a Slack user acts as. One member per Slack user and workspace. Written only by the API after the member confirmed a one-time link in the console. Service role only.';

alter table public.slack_user_links enable row level security;
revoke all on table public.slack_user_links from anon, authenticated;
grant all on table public.slack_user_links to service_role;

create table if not exists public.slack_link_requests (
  id            uuid primary key default gen_random_uuid(),
  token_hash    text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  slack_team_id text not null check (slack_team_id ~ '^[A-Z][A-Z0-9]{2,30}$'),
  slack_user_id text not null check (slack_user_id ~ '^[A-Z][A-Z0-9]{2,30}$'),
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  used_at       timestamptz,
  used_by       uuid references auth.users(id) on delete set null,
  constraint slack_link_requests_token unique (token_hash),
  constraint slack_link_requests_expiry check (expires_at > created_at),
  constraint slack_link_requests_used check (used_by is null or used_at is not null)
);

create index if not exists slack_link_requests_slack_user
  on public.slack_link_requests (slack_team_id, slack_user_id, created_at desc);

comment on table public.slack_link_requests is
  'ADR 0093: one-time links that let a Slack user link to a Mushi member. sha256 of the token only; used once; expire after 15 minutes. Service role only.';

alter table public.slack_link_requests enable row level security;
revoke all on table public.slack_link_requests from anon, authenticated;
grant all on table public.slack_link_requests to service_role;
