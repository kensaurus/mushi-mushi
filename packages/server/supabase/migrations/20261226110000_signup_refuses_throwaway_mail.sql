-- Refuse throwaway mail when a new account is created.
--
-- For the Supabase Auth hook "Before User Created" (Authentication > Hooks). It does nothing
-- until it is chosen there, and it never runs for an account that exists. Guests have no email
-- and always pass; so does every domain that is not in the list or below a listed domain.
-- To add a domain: insert a row.
-- Rollback: turn the hook OFF first. With the hook on and this function gone, nobody can sign up.
begin;
set local lock_timeout = '5s';

create table if not exists public.signup_blocked_domains (
  domain text primary key check (domain = lower(btrim(domain)) and domain <> '' and domain not like '%@%'),
  created_at timestamptz not null default now()
);
comment on table public.signup_blocked_domains is
  'Throwaway mail domains that may not open an account. Read by hook_block_throwaway_mail.';

alter table public.signup_blocked_domains enable row level security;
select public.require_second_step('public.signup_blocked_domains');
revoke all on table public.signup_blocked_domains from anon, authenticated;

insert into public.signup_blocked_domains (domain) values
  ('10minutemail.com'), ('10minutemail.net'), ('20minutemail.com'), ('33mail.com'),
  ('burnermail.io'), ('byom.de'), ('discard.email'), ('discardmail.com'), ('dispostable.com'),
  ('dropmail.me'), ('emailondeck.com'), ('fakeinbox.com'), ('fakemail.net'), ('getairmail.com'),
  ('getnada.com'), ('grr.la'), ('guerrillamail.biz'), ('guerrillamail.com'), ('guerrillamail.de'),
  ('guerrillamail.info'), ('guerrillamail.net'), ('guerrillamail.org'), ('guerrillamailblock.com'),
  ('inboxkitten.com'), ('mail-temp.com'), ('mail.tm'), ('mailcatch.com'), ('maildrop.cc'),
  ('mailinator.com'), ('mailinator.net'), ('mailnesia.com'), ('mailnull.com'), ('mailsac.com'),
  ('mintemail.com'), ('minutemail.com'), ('moakt.com'), ('mohmal.com'), ('mytemp.email'),
  ('nada.email'), ('sharklasers.com'), ('spam4.me'), ('spamgourmet.com'), ('temp-mail.io'),
  ('temp-mail.org'), ('tempail.com'), ('tempmail.com'), ('tempmail.net'), ('tempmailo.com'),
  ('tempr.email'), ('throwawaymail.com'), ('trashmail.com'), ('trashmail.de'), ('trashmail.net'),
  ('yopmail.com'), ('yopmail.fr'), ('yopmail.net')
on conflict (domain) do nothing;

create or replace function public.hook_block_throwaway_mail(event jsonb)
returns jsonb
language plpgsql
stable
set search_path to ''
set lock_timeout to '300ms'
as $function$
declare
  -- The last part: a quoted name may hold an @ of its own.
  v_domain text := split_part(lower(btrim(coalesce(event->'user'->>'email', ''))), '@', -1);
begin
  if v_domain <> '' and exists (
    select 1 from public.signup_blocked_domains b
    where v_domain = b.domain or right(v_domain, length(b.domain) + 1) = '.' || b.domain
  ) then
    return jsonb_build_object(
      'error', jsonb_build_object('http_code', 403, 'message', 'Please sign up with a permanent email address.')
    );
  end if;
  return '{}'::jsonb;
exception when query_canceled or others then
  -- A fault in this rule must never stop people from signing up: a locked list gives up after
  -- 300 ms (lock_timeout above), and "others" alone does not catch a cancelled query.
  raise warning 'hook_block_throwaway_mail: %', sqlstate;
  return '{}'::jsonb;
end;
$function$;

revoke all on function public.hook_block_throwaway_mail(jsonb) from public, anon, authenticated;
grant usage on schema public to supabase_auth_admin;
grant select on table public.signup_blocked_domains to supabase_auth_admin;
grant execute on function public.hook_block_throwaway_mail(jsonb) to supabase_auth_admin;
drop policy if exists signup_blocked_domains_auth_server_select on public.signup_blocked_domains;
create policy signup_blocked_domains_auth_server_select on public.signup_blocked_domains
  for select to supabase_auth_admin using (true);

commit;
