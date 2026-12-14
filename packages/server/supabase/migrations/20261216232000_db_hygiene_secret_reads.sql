-- 20261216232000_db_hygiene_secret_reads
--
-- Security pass 2026-12-14, database hygiene. Live state checked read-only
-- the same day (pg_class/pg_attribute ACLs, pg_policies, pg_proc):
--
-- 1. byok_keys: `authenticated` holds table-level SELECT, so a signed-in
--    browser that passes a select policy (org member, project owner, key
--    owner) can read vault_secret_id, the pointer into Vault. Nothing in the
--    console reads byok_keys from the browser (every read goes through the
--    API with the service role). Table SELECT becomes column SELECT on every
--    column except vault_secret_id. Postgres ignores a column REVOKE while a
--    table-level grant exists, hence the swap. A column added later is not
--    readable by `authenticated` until a migration grants it.
-- 2. release_credits: policy end_user_read_own_credits (roles {public},
--    `end_user_id IS NOT NULL`) is inert today, because anon and
--    authenticated have no grant on the table, but it would expose every row
--    the day a grant appears. Dropped; service role bypasses RLS.
-- 3. billing_usage_unsynced_summary(text): EXECUTE was held by PUBLIC, anon
--    and authenticated. Only usage-aggregator calls it, as the service role.
--    Revoking from anon alone does nothing while PUBLIC holds it.
-- 4. vault_get_secret(text): SECURITY DEFINER with search_path = public.
--    Now search_path = '' and a schema-qualified body. Grants unchanged
--    (postgres, service_role), restated so a re-run converges.
--
-- Idempotent. Rollback:
--   grant select on public.byok_keys to authenticated;
--   create policy end_user_read_own_credits on public.release_credits
--     for select using (end_user_id is not null);
--   grant execute on function public.billing_usage_unsynced_summary(text) to public, anon, authenticated;
--   create or replace function public.vault_get_secret(secret_id text) returns text
--     language sql security definer set search_path to 'public'
--     as $$ select vault_lookup(secret_id); $$;
set lock_timeout = '3s';

-- 1. byok_keys.vault_secret_id is not readable by a signed-in browser.
do $$
declare
  v_cols text;
begin
  select string_agg(quote_ident(a.attname), ', ' order by a.attnum)
    into v_cols
    from pg_attribute a
   where a.attrelid = 'public.byok_keys'::regclass
     and a.attnum > 0
     and not a.attisdropped
     and a.attname <> 'vault_secret_id';
  revoke select on public.byok_keys from authenticated;
  revoke select (vault_secret_id) on public.byok_keys from authenticated;
  execute format('grant select (%s) on public.byok_keys to authenticated', v_cols);
end $$;

-- 2. The inert public read policy on release_credits.
drop policy if exists end_user_read_own_credits on public.release_credits;

-- 3. The billing meter summary is for the service role only.
revoke execute on function public.billing_usage_unsynced_summary(text) from public, anon, authenticated;
grant execute on function public.billing_usage_unsynced_summary(text) to service_role;

-- 4. vault_get_secret resolves nothing through the caller's search_path.
create or replace function public.vault_get_secret(secret_id text)
returns text
language sql
security definer
set search_path = ''
as $$
  select public.vault_lookup(secret_id);
$$;
revoke execute on function public.vault_get_secret(text) from public, anon, authenticated;
grant execute on function public.vault_get_secret(text) to service_role;

reset lock_timeout;
