-- =============================================================================
-- Migration: 20261218330000_payment_exceptions
-- Purpose:   A paid Stripe event whose plan could not be switched on is never answered 200 and
--            forgotten.
--            1. public.payment_exceptions: one row per payment taken and not fulfilled, written by
--               stripe-webhooks before it acknowledges the event. Ids and codes only: never a name,
--               an email, an address or card data.
--            2. stripe_processed_events.completed_at: the row is written before the work, so a run
--               that died part-way left a row that made Stripe's retry look like a duplicate. Null
--               now means "started, not finished"; a retry picks it up again. The default covers
--               rows from code that does not know the column: they count as finished, as before.
--
-- Rollback: redeploy the older stripe-webhooks first (it ignores both; this one needs both), then
--   alter table public.stripe_processed_events drop column if exists completed_at;
--   drop table if exists public.payment_exceptions;   -- export open rows first
-- =============================================================================
set lock_timeout = '3s';

create table if not exists public.payment_exceptions (
  id                uuid        primary key default gen_random_uuid(),
  created_at        timestamptz not null default now(),
  app               text        not null,
  provider          text        not null default 'stripe',
  provider_event_id text        not null,
  session_ref       text,
  reason            text        not null,
  amount_minor      bigint,
  currency          text,
  livemode          boolean     not null default true,
  resolved_at       timestamptz,
  resolved_note     text,
  constraint payment_exceptions_event_key unique (provider, provider_event_id)
);

-- Stripe sends several events for one subscription. One open row (and so one alert) per problem;
-- a problem that returns after it was resolved gets a new row.
create unique index if not exists payment_exceptions_open_ref_reason
  on public.payment_exceptions (provider, session_ref, reason)
  where resolved_at is null;

alter table public.payment_exceptions enable row level security;
revoke all on table public.payment_exceptions from public, anon, authenticated;
grant select, insert, update, delete on table public.payment_exceptions to service_role;

comment on table public.payment_exceptions is
  'Payments taken and not fulfilled (stripe-webhooks). Service role only. session_ref is the cs_/sub_/in_ id, reason a short code. No personal data. Set resolved_at and resolved_note once handled.';

alter table public.stripe_processed_events add column if not exists completed_at timestamptz default now();

comment on column public.stripe_processed_events.completed_at is
  'When the handler finished. Null = started and not finished: a retry of the event runs it again.';

do $$
declare
  r text;
  p text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    foreach p in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE'] loop
      if has_table_privilege(r, 'public.payment_exceptions', p) then
        raise exception '% still has % on payment_exceptions', r, p;
      end if;
    end loop;
  end loop;
  if not has_table_privilege('service_role', 'public.payment_exceptions', 'INSERT') then
    raise exception 'service_role cannot write payment_exceptions';
  end if;
end $$;
