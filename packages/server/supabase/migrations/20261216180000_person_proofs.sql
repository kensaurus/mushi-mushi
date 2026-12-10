-- =============================================================================
-- Migration: 20261216180000_person_proofs
-- Purpose:   Tell a person's decision apart from an agent driving the owner's
--            signed-in console (review r4 R4-2; ADR 0124 known gap; lead, on
--            the owner's delegation, 2026-12-10).
--
--            On 2026-12-09 four "Person" rejections (#1417, #1444, #1445,
--            #1447) were made by an agent through the owner's stored console
--            profile and recorded as console_session. navigator.webdriver did
--            not catch it. A console session alone is not proof of a person.
--
--            Proof is now a fresh Supabase Auth MFA verification in the same
--            browser: a passkey (WebAuthn, amr 'mfa/webauthn') or an
--            authenticator-app code (amr 'totp'), at most 120 s old, used once.
--            Method strings: supabase/auth internal/models/factor.go
--            AuthenticationMethod.String().
--
--   person_proofs           one row per verification used as proof: who, the
--                           auth session, the factor, the amr method and time,
--                           what it was used for and the items it covered
--                           (one decision, or one batch the person saw listed).
--                           unique (user_id, method, amr_at): one verification
--                           proves one decision or one batch. Service role only.
--   person_factor_trust     a new passkey or authenticator app counts as proof
--                           only 24 h after Mushi Mushi alerted the person
--                           about it (email + console notice), or once the
--                           person confirmed it from the emailed link (an
--                           agent could enrol a virtual authenticator before
--                           the owner has a factor, then wait). A factor nobody
--                           was alerted about never counts. Service role only.
--   claim_person_proof()    the one writer of person_proofs: checks the
--                           session's factor (auth.sessions.factor_id, set on
--                           each MFA verify), its age or confirmation, and for
--                           a passkey the user-verification flag Supabase
--                           stored with its last assertion when it is readable.
--   person_proof_uses, use_person_proof_item()
--                           one check for a listed batch of separate requests
--                           (bulk merge): each item spent once, within 10 min.
--   fix_verified_reads      a person's verified decision on a fix's head: what
--                           a service merge of a high-risk fix needs (ADR 0132
--                           amended; views stay attention signals).
--   fix_merge_queue.queued_proof_id
--                           queued with the check: the merge is that person's.
--   agent accounts          a user listed in the secret MUSHI_AGENT_USER_IDS (the
--                           MUSHI_OPERATOR_USER_IDS pattern) is an AI agent's
--                           account: every decision it writes is decided_by_kind
--                           'agent', actor_evidence 'agent_account', even with a
--                           proof (an agent can compute authenticator codes); it
--                           is refused the person gates (owner's decision,
--                           2026-12-10).
--   person_factors()        the caller's factors and where each stands, for the
--                           console's Security page and the alert.
--   note_person_factor_alert(), mark_person_factor_alerted(), confirm_person_factor()
--                           the alert's bookkeeping (the clock starts only once
--                           the email was sent) and the emailed link.
--
--   fix_decisions           actor_evidence 'person_verified' (+ person_proof_id).
--                           record_fix_decision takes p_proof_id. New console
--                           decisions without proof are 'console_unverified';
--                           'console_session' is no longer written, and every
--                           reader treats it as unverified (all of it predates
--                           this migration).
--   fix_hold_decisions      evidence 'person_verified' | 'console_unverified'
--                           (+ proof_id). Only a verified "fine" clears a hold.
--                           record_hold_decision takes p_evidence, p_proof_id.
--   breakdown_person_labels evidence (+ proof_id): only verified labels count
--                           toward ADR 0138's 200.
--   reports                 category_confirmed_evidence: a Judge disagreement
--                           is reviewed only by a verified Accept or Keep.
--   fix_outcome_baseline    person_counted needs 'person_verified' (or a human
--                           GitHub review before the decision, as before).
--
-- Production (2026-12-10, read before writing): 0 MFA factors, 0 hold
-- decisions, 0 blind labels, 0 overrides, 6 console_session rejections.
--
-- Rollback (only the edge functions read these objects):
--   drop function if exists public.claim_person_proof(uuid, uuid, text, timestamptz, text, jsonb);
--   drop function if exists public.person_factors(uuid);
--   drop function if exists public.use_person_proof_item(uuid, uuid, text, text);
--   drop table if exists public.person_proof_uses;
--   drop table if exists public.fix_verified_reads;
--   alter table public.fix_merge_queue drop column if exists queued_proof_id;
--   drop function if exists public.note_person_factor_alert(uuid, uuid, text);
--   drop function if exists public.mark_person_factor_alerted(uuid, uuid);
--   drop function if exists public.confirm_person_factor(uuid, text);
--   (restore record_fix_decision / record_hold_decision from 20261207100000 / 20261216150000)
--   alter table public.fix_decisions drop column if exists person_proof_id;
--   alter table public.fix_hold_decisions drop column if exists proof_id;
--   alter table public.breakdown_person_labels drop column if exists evidence, drop column if exists proof_id;
--   alter table public.reports drop column if exists category_confirmed_evidence;
--   drop table if exists public.person_factor_trust;
--   drop table if exists public.person_proofs;
-- =============================================================================

-- ── 1. Proofs ───────────────────────────────────────────────────────────────

create table if not exists public.person_proofs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid,
  factor_id uuid,
  method text not null check (method in ('mfa/webauthn', 'totp')),
  -- The amr entry's timestamp: when Supabase Auth verified the factor.
  amr_at timestamptz not null,
  -- For a passkey: the authenticator's user-verification flag (PIN, fingerprint, face); always
  -- true for a passkey proof (one without it is refused). Null for a code.
  user_verified boolean,
  purpose text not null check (char_length(purpose) between 1 and 64),
  -- The items it covered (fix attempt, report or approval ids), at most 50.
  items jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) <= 50),
  created_at timestamptz not null default now(),
  constraint person_proofs_once unique (user_id, method, amr_at)
);

create index if not exists person_proofs_user_created on public.person_proofs (user_id, created_at desc);

alter table public.person_proofs enable row level security;
revoke all on public.person_proofs from anon, authenticated;

comment on table public.person_proofs is
  'R4-2 (lead, on the owner''s delegation, 2026-12-10): one fresh Supabase Auth MFA verification (passkey or authenticator code, <= 120 s old) used as proof that a person made a console decision. One verification proves one decision or one batch the person saw listed (items). Service role only; written by claim_person_proof.';

create table if not exists public.person_factor_trust (
  factor_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  factor_type text not null check (factor_type in ('webauthn', 'totp')),
  factor_created_at timestamptz not null,
  alerted_at timestamptz,
  -- sha256 hex of the emailed confirmation token; the token itself is never stored.
  confirm_token_hash text,
  confirmed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists person_factor_trust_user on public.person_factor_trust (user_id);

alter table public.person_factor_trust enable row level security;
revoke all on public.person_factor_trust from anon, authenticated;

comment on table public.person_factor_trust is
  'R4-2: a new passkey or authenticator app counts as proof only 24 h after its alert (email + console notice), or once the person confirmed it from the emailed link (alerted_at, confirmed_at). Service role only.';

-- The caller's verified passkeys and authenticator apps, with whether each counts as proof now.
create or replace function public.person_factors(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', f.id,
           'type', f.factor_type,
           'name', f.friendly_name,
           'created_at', f.created_at,
           'alerted_at', t.alerted_at,
           'confirmed_at', t.confirmed_at,
           'counts', (t.confirmed_at is not null or (t.alerted_at is not null and t.alerted_at <= now() - interval '24 hours'))
         ) order by f.created_at), '[]'::jsonb)
    from auth.mfa_factors f
    left join public.person_factor_trust t on t.factor_id = f.id
   where f.user_id = p_user
     and f.status = 'verified'
     and f.factor_type::text in ('webauthn', 'totp');
$function$;

revoke all on function public.person_factors(uuid) from public, anon, authenticated;
grant execute on function public.person_factors(uuid) to service_role;

-- Before an alert email: store the hash of its confirmation token. Returns true when an email may go
-- out (no alert sent yet, nothing confirmed); a retry after a failed send replaces the hash. The
-- 24 h clock does not start here: only mark_person_factor_alerted, after the send succeeded, starts
-- it, so a failed email never lets a factor count unannounced.
create or replace function public.note_person_factor_alert(p_user uuid, p_factor uuid, p_token_hash text)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_type text;
  v_created timestamptz;
  v_id uuid;
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'note_person_factor_alert: token hash must be sha256 hex';
  end if;
  select f.factor_type::text, f.created_at into v_type, v_created
    from auth.mfa_factors f
   where f.id = p_factor and f.user_id = p_user and f.status = 'verified';
  if not found or v_type not in ('webauthn', 'totp') then
    return false;
  end if;
  insert into public.person_factor_trust as t (factor_id, user_id, factor_type, factor_created_at, confirm_token_hash)
  values (p_factor, p_user, v_type, v_created, p_token_hash)
  on conflict (factor_id) do update
    set confirm_token_hash = excluded.confirm_token_hash
    where t.alerted_at is null and t.confirmed_at is null
  returning t.factor_id into v_id;
  return v_id is not null;
end;
$function$;

revoke all on function public.note_person_factor_alert(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.note_person_factor_alert(uuid, uuid, text) to service_role;

-- After the alert email was sent: the 24 h clock starts now. Returns true the first time only.
create or replace function public.mark_person_factor_alerted(p_user uuid, p_factor uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_id uuid;
begin
  update public.person_factor_trust t
     set alerted_at = now()
   where t.factor_id = p_factor and t.user_id = p_user and t.alerted_at is null
  returning t.factor_id into v_id;
  return v_id is not null;
end;
$function$;

revoke all on function public.mark_person_factor_alerted(uuid, uuid) from public, anon, authenticated;
grant execute on function public.mark_person_factor_alerted(uuid, uuid) to service_role;

-- The emailed link: the signed-in person confirms their own new factor. Returns the factor id, or null.
create or replace function public.confirm_person_factor(p_user uuid, p_token_hash text)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_id uuid;
begin
  update public.person_factor_trust t
     set confirmed_at = now()
   where t.user_id = p_user
     and t.confirm_token_hash = p_token_hash
     and t.confirmed_at is null
     -- The factor must still exist and be verified.
     and exists (select 1 from auth.mfa_factors f where f.id = t.factor_id and f.user_id = p_user and f.status = 'verified')
  returning t.factor_id into v_id;
  return v_id;
end;
$function$;

revoke all on function public.confirm_person_factor(uuid, text) from public, anon, authenticated;
grant execute on function public.confirm_person_factor(uuid, text) to service_role;

-- Claim one verification as proof. The edge API reads the amr entry from the verified access token
-- (method and timestamp, <= 120 s old) and passes the token's session id; this checks the rest:
--   no_factor             the session has no verified factor of that method (auth.sessions.factor_id)
--   factor_new            the factor is not confirmed from the email and its alert is
--                         missing or younger than 24 h
--   no_user_verification  the passkey's last assertion, as Supabase stored it, does not show the
--                         user-verification flag (0x04) set: off, missing or unreadable. Fail
--                         closed (lead, 2026-12-10): an unreadable flag never counts.
--   not_fresh             the amr time is older than 130 s (the API checks 120 s first)
--   proof_used            this verification already proved something
create or replace function public.claim_person_proof(
  p_user uuid,
  p_session uuid,
  p_method text,
  p_amr_at timestamptz,
  p_purpose text,
  p_items jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_factor uuid;
  v_type text;
  v_created timestamptz;
  v_last jsonb;
  v_confirmed timestamptz;
  v_alerted timestamptz;
  v_flags_raw jsonb;
  v_flags integer;
  v_uv boolean;
  v_id uuid;
begin
  if p_user is null or p_session is null or p_amr_at is null then
    return jsonb_build_object('ok', false, 'code', 'no_factor');
  end if;
  if p_method is null or p_method not in ('mfa/webauthn', 'totp') then
    return jsonb_build_object('ok', false, 'code', 'no_factor');
  end if;
  if p_amr_at < now() - interval '130 seconds' or p_amr_at > now() + interval '30 seconds' then
    return jsonb_build_object('ok', false, 'code', 'not_fresh');
  end if;

  select s.factor_id into v_factor
    from auth.sessions s
   where s.id = p_session and s.user_id = p_user;
  if v_factor is null then
    return jsonb_build_object('ok', false, 'code', 'no_factor');
  end if;

  select f.factor_type::text, f.created_at, f.last_webauthn_challenge_data
    into v_type, v_created, v_last
    from auth.mfa_factors f
   where f.id = v_factor and f.user_id = p_user and f.status = 'verified';
  if not found or (p_method = 'mfa/webauthn' and v_type <> 'webauthn') or (p_method = 'totp' and v_type <> 'totp') then
    return jsonb_build_object('ok', false, 'code', 'no_factor');
  end if;

  -- Counts once confirmed from the email, or 24 h after the alert went out. A factor nobody was
  -- alerted about never counts on age alone: an agent could enrol one and wait.
  select t.confirmed_at, t.alerted_at into v_confirmed, v_alerted from public.person_factor_trust t where t.factor_id = v_factor;
  if v_confirmed is null and (v_alerted is null or v_alerted > now() - interval '24 hours') then
    return jsonb_build_object('ok', false, 'code', 'factor_new', 'factor_id', v_factor, 'factor_created_at', v_created, 'alerted_at', v_alerted);
  end if;

  if v_type = 'webauthn' then
    -- The parsed assertion Supabase keeps (models.Factor.UpdateLastWebAuthnChallenge marshals
    -- go-webauthn's ParsedCredentialAssertionData: credential_response.Response.AuthenticatorData
    -- .flags, a byte; bit 0x04 = user verified). Anything else found or nothing found: not verified.
    begin
      v_flags_raw := coalesce(
        v_last #> '{credential_response,Response,AuthenticatorData,flags}',
        jsonb_path_query_first(v_last, 'lax $.credential_response.**.flags'));
      if v_flags_raw is not null and jsonb_typeof(v_flags_raw) = 'number' then
        v_flags := (v_flags_raw #>> '{}')::integer;
        v_uv := (v_flags & 4) = 4;
      end if;
    exception when others then
      v_uv := null;
    end;
    -- Fail closed: an unreadable or missing flag is not a verified user.
    if v_uv is distinct from true then
      return jsonb_build_object('ok', false, 'code', 'no_user_verification');
    end if;
  end if;

  insert into public.person_proofs (user_id, session_id, factor_id, method, amr_at, user_verified, purpose, items)
  values (
    p_user, p_session, v_factor, p_method, p_amr_at, v_uv, left(coalesce(nullif(btrim(p_purpose), ''), 'decision'), 64),
    case when jsonb_typeof(p_items) = 'array' and jsonb_array_length(p_items) <= 50 then p_items else '[]'::jsonb end
  )
  on conflict (user_id, method, amr_at) do nothing
  returning id into v_id;
  if v_id is null then
    return jsonb_build_object('ok', false, 'code', 'proof_used');
  end if;
  return jsonb_build_object('ok', true, 'proof_id', v_id, 'method', p_method, 'user_verified', v_uv);
end;
$function$;

revoke all on function public.claim_person_proof(uuid, uuid, text, timestamptz, text, jsonb) from public, anon, authenticated;
grant execute on function public.claim_person_proof(uuid, uuid, text, timestamptz, text, jsonb) to service_role;

-- ── 1b. One check for a listed batch of separate requests ────────────────────
-- A bulk action that runs one request per item (the Fixes page's "Merge now") claims one proof for
-- the batch the person saw listed (claim_person_proof, items), then each request spends it for its
-- own item, once, within 10 minutes. An item not listed, a second use, another person's proof, or
-- an older one is refused.

create table if not exists public.person_proof_uses (
  proof_id uuid not null references public.person_proofs(id) on delete cascade,
  item text not null check (char_length(item) between 1 and 200),
  used_at timestamptz not null default now(),
  primary key (proof_id, item)
);

alter table public.person_proof_uses enable row level security;
revoke all on public.person_proof_uses from anon, authenticated;

comment on table public.person_proof_uses is
  'R4-2: each item of a proved batch spent once (person_proofs.items); service role only.';

create or replace function public.use_person_proof_item(p_user uuid, p_proof uuid, p_item text, p_purpose text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_ok boolean;
begin
  select true into v_ok
    from public.person_proofs p
   where p.id = p_proof
     and p.user_id = p_user
     and p.purpose = p_purpose
     and p.created_at > now() - interval '10 minutes'
     and p.items ? p_item;
  if v_ok is null then
    return jsonb_build_object('ok', false, 'code', 'not_fresh');
  end if;
  insert into public.person_proof_uses (proof_id, item) values (p_proof, p_item)
  on conflict (proof_id, item) do nothing;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'proof_used');
  end if;
  return jsonb_build_object('ok', true, 'proof_id', p_proof);
end;
$function$;

revoke all on function public.use_person_proof_item(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.use_person_proof_item(uuid, uuid, text, text) to service_role;

-- ── 1c. Verified reads: what a service merge of a high-risk fix needs ────────
-- The merge queue, release trains and the verified merge act on their own (ADR 0132 §3). For a
-- fix that needs a person's read, a console view of a minute is not enough for them (an agent in
-- the owner's browser can make one; lead, on the owner's delegation, 2026-12-10): they need a
-- person's verified decision on that fix's head: "I read it: fine", a console merge or approval
-- with the check, or queueing it with the check. Views stay attention signals.

create table if not exists public.fix_verified_reads (
  fix_attempt_id uuid not null references public.fix_attempts(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  head_sha text not null check (char_length(head_sha) between 1 and 100),
  proof_id uuid not null references public.person_proofs(id) on delete cascade,
  user_id uuid not null,
  via text not null check (via in ('hold_fine', 'merge', 'approve', 'queue')),
  created_at timestamptz not null default now(),
  primary key (fix_attempt_id, head_sha, proof_id)
);

create index if not exists fix_verified_reads_project on public.fix_verified_reads (project_id, created_at desc);

alter table public.fix_verified_reads enable row level security;
revoke all on public.fix_verified_reads from anon, authenticated;

comment on table public.fix_verified_reads is
  'R4-2: a person''s verified decision on a fix''s head (passkey or authenticator proof): the only read a service merge (merge queue, release train, verified merge) of a high-risk fix accepts (ADR 0132 amended). Service role only.';

do $$
begin
  if to_regclass('public.fix_merge_queue') is not null then
    alter table public.fix_merge_queue add column if not exists queued_proof_id uuid references public.person_proofs(id) on delete set null;
    comment on column public.fix_merge_queue.queued_proof_id is
      'R4-2: the proof of the person who queued it with "Verify it''s you"; the merge is then recorded as their verified decision. Null: queued without the check (recorded unverified).';
  end if;
end $$;

-- ── 2. fix_decisions: person_verified with its proof ────────────────────────

do $$
begin
  if to_regclass('public.fix_decisions') is null then
    return;
  end if;
  alter table public.fix_decisions add column if not exists person_proof_id uuid references public.person_proofs(id) on delete set null;
  alter table public.fix_decisions drop constraint if exists fix_decisions_actor_evidence_check;
  alter table public.fix_decisions add constraint fix_decisions_actor_evidence_check
    check (actor_evidence in ('person_verified', 'agent_account', 'console_session', 'console_automation', 'console_unverified', 'github_login', 'github_bot', 'mushi_app', 'fold_listing', 'none'));
  alter table public.fix_decisions drop constraint if exists fix_decisions_decided_by_kind_check;
  alter table public.fix_decisions add constraint fix_decisions_decided_by_kind_check
    check (decided_by_kind in ('person', 'agent', 'fold_agent', 'mushi_policy', 'external'));
  comment on column public.fix_decisions.decided_by_kind is
    'person (a verified person or a GitHub account), agent (an AI agent''s own account, MUSHI_AGENT_USER_IDS: never a person), fold_agent, mushi_policy, external.';
  comment on column public.fix_decisions.actor_evidence is
    'person_verified (a console decision with a fresh passkey or authenticator proof, person_proof_id; the only console evidence that counts as a person), agent_account (written by an AI agent''s own account, listed in MUSHI_AGENT_USER_IDS; decided_by_kind agent, never a person, proof or not), console_unverified (a console decision without proof, or with conflicting automation signals: never a person), console_session (written before 20261216180000; read as unverified), console_automation (the console under a driven browser), github_login (a human GitHub account: may be an agent using that account''s token), github_bot, mushi_app, fold_listing (closed into or shipped in a batch PR), none (seen by a sweep that could not tell).';
  comment on column public.fix_decisions.person_proof_id is
    'R4-2: the person_proofs row that proved a person_verified decision.';
end $$;

drop function if exists public.record_fix_decision(uuid, text, text, text, text, timestamptz, text, uuid, integer, boolean);

create or replace function public.record_fix_decision(
  p_fix_attempt_id uuid,
  p_decision text,
  p_kind text,
  p_evidence text,
  p_source text,
  p_decided_at timestamptz default now(),
  p_login text default null,
  p_user uuid default null,
  p_pr_number integer default null,
  p_upgrade_only boolean default false,
  p_proof_id uuid default null
)
returns text
language plpgsql
set search_path = pg_catalog, public
as $function$
declare
  v_project uuid;
  v_head text;
  v_bucket text;
  v_old record;
  v_rank_new integer := case when p_decision in ('merged', 'folded') then 2 else 1 end;
  v_rank_old integer;
  v_proof uuid := case when p_evidence = 'person_verified' then p_proof_id else null end;
begin
  -- A verified person's decision always names its proof; an agent account's is never a person's.
  if p_evidence = 'person_verified' and p_proof_id is null then
    raise exception 'record_fix_decision: person_verified needs a proof';
  end if;
  if (p_evidence = 'agent_account') <> (p_kind = 'agent') then
    raise exception 'record_fix_decision: agent_account goes with kind agent, and only it';
  end if;

  select a.project_id, a.commit_sha, a.expectation ->> 'bucket'
    into v_project, v_head, v_bucket
    from public.fix_attempts a
   where a.id = p_fix_attempt_id;
  if not found then
    return 'no_attempt';
  end if;
  if v_bucket is not null and v_bucket not in ('le2', 'le10', 'le30', 'gt30') then
    v_bucket := null;
  end if;

  select d.decision, d.actor_evidence into v_old
    from public.fix_decisions d
   where d.fix_attempt_id = p_fix_attempt_id
   for update;

  if not found then
    if p_upgrade_only then
      return 'kept';
    end if;
    insert into public.fix_decisions (
      project_id, fix_attempt_id, decision, decided_by_kind, actor_evidence,
      decided_by_user, decided_by_login, decided_at, head_sha, pr_number, promised_bucket, source, person_proof_id
    ) values (
      v_project, p_fix_attempt_id, p_decision, p_kind, p_evidence,
      p_user, left(p_login, 100), coalesce(p_decided_at, now()), v_head, p_pr_number, v_bucket, p_source, v_proof
    )
    on conflict (fix_attempt_id) do nothing;
    if found then
      return 'inserted';
    end if;
    select d.decision, d.actor_evidence into v_old
      from public.fix_decisions d
     where d.fix_attempt_id = p_fix_attempt_id
     for update;
  end if;

  v_rank_old := case when v_old.decision in ('merged', 'folded') then 2 else 1 end;
  if v_rank_new > v_rank_old
     or (v_rank_new = v_rank_old and v_old.actor_evidence = 'none' and p_evidence <> 'none')
     -- A verified person's decision of the same rank replaces an unverified console one.
     or (v_rank_new = v_rank_old and p_evidence = 'person_verified'
         and v_old.actor_evidence in ('console_session', 'console_unverified', 'console_automation')) then
    update public.fix_decisions
       set decision = p_decision,
           decided_by_kind = p_kind,
           actor_evidence = p_evidence,
           decided_by_user = p_user,
           decided_by_login = left(p_login, 100),
           decided_at = coalesce(p_decided_at, decided_at),
           head_sha = coalesce(v_head, head_sha),
           pr_number = coalesce(p_pr_number, pr_number),
           promised_bucket = coalesce(v_bucket, promised_bucket),
           source = p_source,
           person_proof_id = v_proof,
           updated_at = now()
     where fix_attempt_id = p_fix_attempt_id;
    return 'upgraded';
  end if;
  return 'kept';
end;
$function$;

revoke all on function public.record_fix_decision(uuid, text, text, text, text, timestamptz, text, uuid, integer, boolean, uuid)
  from public, anon, authenticated;
grant execute on function public.record_fix_decision(uuid, text, text, text, text, timestamptz, text, uuid, integer, boolean, uuid)
  to service_role;

-- ── 3. Hold decisions: only a verified "fine" clears a hold ─────────────────

alter table public.fix_hold_decisions add column if not exists proof_id uuid references public.person_proofs(id) on delete set null;
alter table public.fix_hold_decisions alter column evidence set default 'console_unverified';
alter table public.fix_hold_decisions drop constraint if exists fix_hold_decisions_evidence_check;
alter table public.fix_hold_decisions add constraint fix_hold_decisions_evidence_check
  check (evidence in ('person_verified', 'console_unverified', 'agent_account', 'console_session'));

comment on table public.fix_hold_decisions is
  'D22 (review r3 P0-2), R4-2: a decision on the AI review''s hold of a fix attempt, fine or needs_fix, pinned to the attempt''s head. Clears the hold only with evidence person_verified (a fresh passkey or authenticator proof, proof_id) on the head being shipped (fold-holds.ts personClearedHold). console_unverified: recorded, never a person''s. agent_account: an AI agent''s own account (needs_fix only), never a person''s. console_session: written before 20261216180000, read as unverified. Service role only. Separate from fix_decisions (ADR 0124), which it never writes.';

drop function if exists public.record_hold_decision(uuid, text, uuid, text);

create or replace function public.record_hold_decision(
  p_fix_attempt_id uuid,
  p_outcome text,
  p_user uuid,
  p_note text default null,
  p_evidence text default 'console_unverified',
  p_proof_id uuid default null
)
returns text
language plpgsql
set search_path = pg_catalog, public
as $function$
declare
  v_project uuid;
  v_head text;
  v_note text := nullif(left(btrim(coalesce(p_note, '')), 2000), '');
  v_inserted boolean;
begin
  if p_outcome is null or p_outcome not in ('fine', 'needs_fix') then
    raise exception 'record_hold_decision: outcome must be fine or needs_fix';
  end if;
  if p_user is null then
    raise exception 'record_hold_decision: a person decides (user required)';
  end if;
  if p_evidence is null or p_evidence not in ('person_verified', 'console_unverified', 'agent_account') then
    raise exception 'record_hold_decision: evidence must be person_verified, console_unverified or agent_account';
  end if;
  if p_evidence = 'person_verified' and p_proof_id is null then
    raise exception 'record_hold_decision: person_verified needs a proof';
  end if;
  -- "Fine" lets a held fix ship: only a verified person says it.
  if p_outcome = 'fine' and p_evidence <> 'person_verified' then
    raise exception 'record_hold_decision: fine needs a verified person';
  end if;

  select a.project_id, a.commit_sha into v_project, v_head
    from public.fix_attempts a
   where a.id = p_fix_attempt_id;
  if not found then
    return 'no_attempt';
  end if;

  insert into public.fix_hold_decisions (fix_attempt_id, project_id, outcome, note, decided_by, decided_at, evidence, head_sha, proof_id)
  values (p_fix_attempt_id, v_project, p_outcome, v_note, p_user, now(), p_evidence, v_head,
          case when p_evidence = 'person_verified' then p_proof_id else null end)
  on conflict (fix_attempt_id) do update
    set outcome = excluded.outcome,
        note = excluded.note,
        decided_by = excluded.decided_by,
        decided_at = excluded.decided_at,
        evidence = excluded.evidence,
        head_sha = excluded.head_sha,
        proof_id = excluded.proof_id,
        updated_at = now()
  returning (xmax = 0) into v_inserted;
  return case when v_inserted then 'inserted' else 'updated' end;
end;
$function$;

revoke all on function public.record_hold_decision(uuid, text, uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.record_hold_decision(uuid, text, uuid, text, text, uuid) to service_role;

comment on column public.fix_decisions.override is
  'merge_over_review: a person merged this fix past the AI review''s hold or "fix first" from the console (Merge anyway, D22), with override_reason. Only on a person_verified merge decision (R4-2).';

-- ── 4. Blind labels and Judge reviews ───────────────────────────────────────

do $$
begin
  if to_regclass('public.breakdown_person_labels') is not null then
    alter table public.breakdown_person_labels
      add column if not exists evidence text not null default 'console_unverified' check (evidence in ('person_verified', 'console_unverified', 'agent_account')),
      add column if not exists proof_id uuid references public.person_proofs(id) on delete set null;
    comment on column public.breakdown_person_labels.evidence is
      'R4-2: person_verified (a fresh passkey or authenticator proof, proof_id) counts toward ADR 0138''s 200; console_unverified is kept and never counted. The same person may relabel an unverified report with proof.';
  end if;
end $$;

alter table public.reports add column if not exists category_confirmed_evidence text
  check (category_confirmed_evidence is null or category_confirmed_evidence in ('person_verified', 'console_unverified', 'agent_account'));

comment on column public.reports.category_confirmed_evidence is
  'R4-2: how the person who set the category (category_confirmed_at) was known. Only person_verified marks a Judge disagreement reviewed; null (before 20261216180000) reads as unverified.';

-- ── 5. The baseline counts a verified person only ───────────────────────────

create or replace view public.fix_outcome_baseline
with (security_invoker = true) as
select d.project_id,
       date_trunc('week', d.decided_at)::date as week,
       d.decided_by_kind,
       d.decision,
       d.actor_evidence,
       count(*)::integer as decisions,
       count(*) filter (
         where d.decided_by_kind = 'person'
           and (
             d.actor_evidence = 'person_verified'
             or exists (
               select 1 from public.fix_attention_events e
                where e.fix_attempt_id = d.fix_attempt_id
                  and e.source = 'github_review'
                  and e.actor_kind = 'person'
                  and e.at <= d.decided_at
             )
           )
       )::integer as person_counted,
       count(*) filter (where d.promised_bucket is not null)::integer as with_promise
  from public.fix_decisions d
 group by 1, 2, 3, 4, 5;

revoke all on public.fix_outcome_baseline from anon, authenticated;

comment on view public.fix_outcome_baseline is
  'ADR 0124, R4-2: weekly decision counts for the 2-week baseline. person_counted counts a person''s decision only with evidence a person was there: a verified console decision (person_verified: a fresh passkey or authenticator proof), or a human GitHub review before the decision. console_session (before 20261216180000) is unverified.';

notify pgrst, 'reload schema';
