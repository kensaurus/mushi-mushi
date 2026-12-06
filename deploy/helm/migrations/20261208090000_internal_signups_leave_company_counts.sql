-- ============================================================================
-- Internal sign-ups leave the company counts (adoption-research P0.1, D1)
-- ============================================================================
-- Problem: company_funnel_weekly() counted Mushi's own QA accounts as outside
-- customers. The only "activated" outside project ever (week 2026-11-30) was the
-- e2e writer team, which signed up through the public form with a QA-mailbox
-- address (ADR 0114). An operator's plus-alias address also counted as outside.
--
-- Rule (deterministic, no per-account list in this file):
--   an account is internal when its email
--   - is on Mushi's QA mail domain (mushi_runtime_config 'qa_mail_domain', the
--     mirror of the MUSHI_QA_MAIL_DOMAIN edge secret; '' = not set up here), or
--   - is a plus-alias of an operator's own address: same domain, and the part
--     before '+' equals the operator's (e.g. founder+test@ for founder@).
-- An internal account becomes a row in operator_users, the list every company
-- count (company_funnel_weekly, gtm_daily_scorecard, activation steps) and the
-- lifecycle emails already skip. Membership grants nothing (it is not the
-- operator gate, which reads the MUSHI_OPERATOR_USER_IDS secret).
--
-- Unlike synthetic_accounts (ADR 0053), this never deletes the account: the e2e
-- writer team keeps working.
--
-- Pieces:
--   public.is_internal_signup_email(text)   the rule, service role only
--   private.mark_internal_signup()          AFTER INSERT trigger on auth.users;
--                                            swallows errors so sign-up never fails
--   backfill                                 existing accounts, once, with a note
--
-- Set before applying on hosted (operator step, not in this file):
--   update public.mushi_runtime_config set value = '<MUSHI_QA_MAIL_DOMAIN>'
--    where key = 'qa_mail_domain';
-- Self-hosted installs leave it '' and only the alias rule applies.
--
-- Verify after apply:
--   select public.is_internal_signup_email('x@example.com');                -- f
--   select count(*) from public.operator_users where note like 'internal sign-up%';
--   select tgname from pg_trigger where tgname = 'on_auth_user_created_internal';
--   select has_function_privilege('authenticated',
--     'public.is_internal_signup_email(text)', 'execute');                   -- f
-- Test: packages/server/supabase/tests/internal_signups.test.sql
-- ============================================================================

insert into public.mushi_runtime_config (key, value)
values ('qa_mail_domain', '')
on conflict (key) do nothing;

create or replace function public.is_internal_signup_email(p_email text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  v_email  text := lower(trim(coalesce(p_email, '')));
  v_local  text;
  v_domain text;
  v_qa     text;
begin
  if position('@' in v_email) = 0 then
    return false;
  end if;
  v_local  := split_part(v_email, '@', 1);
  v_domain := split_part(v_email, '@', 2);
  if v_local = '' or v_domain = '' then
    return false;
  end if;

  select lower(trim(value)) into v_qa
    from public.mushi_runtime_config
   where key = 'qa_mail_domain';
  if coalesce(v_qa, '') <> '' and (v_domain = v_qa or v_domain like '%.' || v_qa) then
    return true;
  end if;

  -- Plus-alias of an operator: only when the address really carries a '+'.
  if position('+' in v_local) > 0 then
    return exists (
      select 1
        from public.operator_users o
        join auth.users u on u.id = o.user_id
       where lower(split_part(u.email, '@', 2)) = v_domain
         and split_part(lower(split_part(u.email, '@', 1)), '+', 1) = split_part(v_local, '+', 1)
    );
  end if;
  return false;
end;
$fn$;

comment on function public.is_internal_signup_email(text) is
  'True for Mushi''s own sign-ups: the QA mail domain (mushi_runtime_config qa_mail_domain) or a plus-alias of an operator''s address. Such accounts go to operator_users so company counts skip them. Service role only.';

revoke all on function public.is_internal_signup_email(text) from public, anon, authenticated;

create or replace function private.mark_internal_signup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  begin
    if public.is_internal_signup_email(new.email) then
      insert into public.operator_users (user_id, note)
      values (new.id, 'internal sign-up: QA mailbox or operator alias')
      on conflict (user_id) do nothing;
    end if;
  exception when others then
    -- Never block a sign-up over a count.
    null;
  end;
  return new;
end;
$fn$;

revoke all on function private.mark_internal_signup() from public, anon, authenticated;

drop trigger if exists on_auth_user_created_internal on auth.users;
create trigger on_auth_user_created_internal
  after insert on auth.users
  for each row execute function private.mark_internal_signup();

-- Backfill once. The note says when and why, so the change is auditable.
insert into public.operator_users (user_id, note)
select u.id, 'internal sign-up: QA mailbox or operator alias (backfill 2026-12-08)'
  from auth.users u
 where public.is_internal_signup_email(u.email)
on conflict (user_id) do nothing;
