-- ADR 0090: a tamper-evident, append-only audit trail.
--
-- 1. audit_logs and mcp_tool_invocations outlive their project. The project
--    foreign keys are dropped (a cascade removed the project's own
--    `project.deleted` row; SET NULL is an UPDATE, which step 3 refuses).
--    Each row keeps a copy of the project name and organization id, taken at
--    insert time, so a deleted project's rows stay readable and attributable.
-- 2. Every audit_logs row is sealed in a per-project hash chain, computed in
--    the database: chain_seq, prev_hash and row_hash (sha256 over a fixed
--    encoding, hash_version 1). One row per project in audit_chain_heads is
--    locked while a row is sealed, so concurrent writers to one project queue
--    up and the chain never forks; the unique (project_id, chain_seq) index
--    backs that up. A per-project chain (not one global chain) keeps writers
--    to different projects from waiting on each other, and lets a customer
--    verify and export their own chain without anyone else's rows.
-- 3. UPDATE, DELETE and TRUNCATE are refused for every role, service_role
--    included. Two narrow, service-only functions may delete old rows:
--    audit_log_prune (a customer's own retention policy, never under 365
--    days, never under legal hold) and prune_mcp_tool_invocations (MCP call
--    log, default 400 days per organization). Each leaves a checkpoint and
--    writes an audit row saying what it removed.
-- 4. Project owners and admins (and organization owners and admins, for a
--    deleted project) can read their audit log and MCP call log under RLS.
-- 5. Every local agent run leaves an audit row when it starts and ends.
--
-- Limit, on purpose and documented: a database superuser can disable
-- triggers and rebuild a chain. Export the chain head (every NDJSON export
-- ends with it) into a system Mushi does not control to detect that too.

-- Explicit transaction: Supabase CLI 3.x adds none, and this file needs one (LOCK TABLE).
begin;

set lock_timeout = '10s';

lock table public.audit_logs in share row exclusive mode;
lock table public.mcp_tool_invocations in share row exclusive mode;

-- ─── 1. Rows outlive their project ─────────────────────────────────────────

alter table public.audit_logs drop constraint if exists audit_logs_project_id_fkey;
alter table public.mcp_tool_invocations drop constraint if exists mcp_tool_invocations_project_id_fkey;
-- Deleting a project cascades to project_api_keys; SET NULL on this key would
-- then try to UPDATE an append-only row and block the project delete.
alter table public.mcp_tool_invocations drop constraint if exists mcp_tool_invocations_api_key_id_fkey;

alter table public.audit_logs
  add column if not exists organization_id uuid,
  add column if not exists project_name text,
  add column if not exists chain_seq bigint,
  add column if not exists prev_hash text,
  add column if not exists row_hash text,
  add column if not exists hash_version smallint;

alter table public.mcp_tool_invocations
  add column if not exists organization_id uuid,
  add column if not exists project_name text,
  add column if not exists key_owner_user_id uuid;

alter table public.organizations
  add column if not exists mcp_log_retention_days integer not null default 400;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'organizations_mcp_log_retention_days_check') then
    alter table public.organizations
      add constraint organizations_mcp_log_retention_days_check
      check (mcp_log_retention_days between 30 and 3650);
  end if;
end $$;

comment on column public.organizations.mcp_log_retention_days is
  'ADR 0090: days the MCP tool call log is kept (30-3650, default 400). prune_mcp_tool_invocations is the only deleter.';

-- ─── 2. Chain state ────────────────────────────────────────────────────────

create table if not exists public.audit_chain_heads (
  project_id uuid primary key,
  last_seq bigint not null,
  last_hash text not null,
  -- Rows up to this seq existed before ADR 0090 and were sealed in one pass
  -- by this migration: the chain proves nothing changed after that moment.
  backfilled_through_seq bigint not null default 0,
  backfilled_at timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.audit_chain_checkpoints (
  id bigint generated always as identity primary key,
  project_id uuid not null,
  through_seq bigint not null,
  anchor_hash text not null,
  rows_removed bigint not null,
  reason text not null,
  created_at timestamptz not null default now()
);
create index if not exists audit_chain_checkpoints_project_idx
  on public.audit_chain_checkpoints (project_id, through_seq desc);

alter table public.audit_chain_heads enable row level security;
alter table public.audit_chain_checkpoints enable row level security;
revoke all on table public.audit_chain_heads from public, anon, authenticated, service_role;
revoke all on table public.audit_chain_checkpoints from public, anon, authenticated, service_role;
grant select on table public.audit_chain_heads to service_role;
grant select on table public.audit_chain_checkpoints to service_role;

-- The canonical encoding, version 1. Fixed field order; created_at in UTC
-- with microseconds so the session TimeZone/DateStyle never changes a hash.
create or replace function public.audit_log_row_hash(r public.audit_logs)
returns text
language sql
stable
set search_path = public
as $$
  select encode(sha256(convert_to(jsonb_build_array(
    1,
    r.chain_seq,
    r.prev_hash,
    r.id,
    r.project_id,
    r.organization_id,
    r.project_name,
    r.actor_id,
    r.actor_email,
    r.actor_type,
    r.action,
    r.resource_type,
    r.resource_id,
    r.metadata,
    r.ip_address,
    r.user_agent,
    to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  )::text, 'UTF8')), 'hex')
$$;

-- ─── 3. Backfill existing rows (one pass, oldest first per project) ────────

update public.audit_logs a
   set organization_id = p.organization_id,
       project_name = p.name
  from public.projects p
 where p.id = a.project_id
   and a.chain_seq is null;

do $$
declare
  r public.audit_logs;
  v_project uuid := null;
  v_seq bigint := 0;
  v_prev text;
  v_hash text;
begin
  for r in
    select * from public.audit_logs where chain_seq is null order by project_id, created_at, id
  loop
    if v_project is distinct from r.project_id then
      if v_project is not null then
        insert into public.audit_chain_heads (project_id, last_seq, last_hash, backfilled_through_seq, backfilled_at)
        values (v_project, v_seq, v_prev, v_seq, now());
      end if;
      v_project := r.project_id;
      v_seq := 0;
      v_prev := repeat('0', 64);
    end if;
    v_seq := v_seq + 1;
    r.chain_seq := v_seq;
    r.prev_hash := v_prev;
    r.hash_version := 1;
    v_hash := public.audit_log_row_hash(r);
    update public.audit_logs
       set chain_seq = v_seq, prev_hash = v_prev, row_hash = v_hash, hash_version = 1
     where id = r.id;
    v_prev := v_hash;
  end loop;
  if v_project is not null then
    insert into public.audit_chain_heads (project_id, last_seq, last_hash, backfilled_through_seq, backfilled_at)
    values (v_project, v_seq, v_prev, v_seq, now());
  end if;
end $$;

alter table public.audit_logs
  alter column chain_seq set not null,
  alter column prev_hash set not null,
  alter column row_hash set not null,
  alter column hash_version set not null;

create unique index if not exists audit_logs_project_chain_uidx
  on public.audit_logs (project_id, chain_seq);
create index if not exists audit_logs_org_created_idx
  on public.audit_logs (organization_id, created_at desc);

-- MCP log: attribute rows written before this migration.
update public.mcp_tool_invocations m
   set key_owner_user_id = k.owner_user_id,
       project_id = coalesce(m.project_id, k.project_id)
  from public.project_api_keys k
 where k.id = m.api_key_id;

update public.mcp_tool_invocations m
   set organization_id = p.organization_id,
       project_name = p.name
  from public.projects p
 where p.id = m.project_id;

create index if not exists mcp_tool_invocations_key_owner_idx
  on public.mcp_tool_invocations (key_owner_user_id, created_at desc);
create index if not exists mcp_tool_invocations_org_created_idx
  on public.mcp_tool_invocations (organization_id, created_at desc);

-- ─── 4. Sealing on insert ──────────────────────────────────────────────────

-- Named zz_ so it runs after any other BEFORE INSERT trigger: nothing may
-- change the row once it is hashed.
create or replace function public.audit_logs_seal()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_head record;
  v_name text;
  v_org uuid;
begin
  -- Server time, always: a writer cannot backdate a row.
  new.created_at := now();
  if new.id is null then
    new.id := gen_random_uuid();
  end if;

  select p.name, p.organization_id into v_name, v_org from public.projects p where p.id = new.project_id;
  if found then
    new.project_name := v_name;
    new.organization_id := v_org;
  end if;

  insert into public.audit_chain_heads (project_id, last_seq, last_hash)
  values (new.project_id, 0, repeat('0', 64))
  on conflict (project_id) do nothing;

  -- The row lock serializes writers to this project until they commit.
  select h.last_seq, h.last_hash into v_head
    from public.audit_chain_heads h
   where h.project_id = new.project_id
   for update;

  new.chain_seq := v_head.last_seq + 1;
  new.prev_hash := v_head.last_hash;
  new.hash_version := 1;
  new.row_hash := public.audit_log_row_hash(new);

  update public.audit_chain_heads
     set last_seq = new.chain_seq, last_hash = new.row_hash, updated_at = now()
   where project_id = new.project_id;
  return new;
end;
$$;

drop trigger if exists zz_audit_logs_seal on public.audit_logs;
create trigger zz_audit_logs_seal
  before insert on public.audit_logs
  for each row execute function public.audit_logs_seal();

create or replace function public.mcp_tool_invocations_attribute()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key_project uuid;
  v_key_owner uuid;
  v_name text;
  v_org uuid;
begin
  new.created_at := now();
  if new.api_key_id is not null then
    select k.project_id, k.owner_user_id into v_key_project, v_key_owner
      from public.project_api_keys k where k.id = new.api_key_id;
    new.key_owner_user_id := v_key_owner;
    -- A project-bound key can only act on its project.
    if new.project_id is null then
      new.project_id := v_key_project;
    end if;
  end if;
  if new.project_id is not null then
    select p.name, p.organization_id into v_name, v_org from public.projects p where p.id = new.project_id;
    if found then
      new.project_name := v_name;
      new.organization_id := v_org;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists zz_mcp_tool_invocations_attribute on public.mcp_tool_invocations;
create trigger zz_mcp_tool_invocations_attribute
  before insert on public.mcp_tool_invocations
  for each row execute function public.mcp_tool_invocations_attribute();

-- ─── 5. Append-only, for every role ────────────────────────────────────────

-- The only way past it is the transaction-local flag that audit_log_prune and
-- prune_mcp_tool_invocations set for their own DELETE. Neither PostgREST nor
-- service_role can set it (and both lack DELETE on these tables anyway).
create or replace function public.audit_append_only_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' and current_setting('mushi.audit_prune', true) = 'on' then
    return old;
  end if;
  raise exception 'append_only: % on %.% is not allowed. Audit records cannot be changed or removed.',
    tg_op, tg_table_schema, tg_table_name
    using errcode = '42501';
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array['audit_logs', 'mcp_tool_invocations', 'audit_chain_checkpoints'] loop
    execute format('drop trigger if exists audit_append_only on public.%I', t);
    execute format(
      'create trigger audit_append_only before update or delete on public.%I for each row execute function public.audit_append_only_guard()', t);
    execute format('drop trigger if exists audit_no_truncate on public.%I', t);
    execute format(
      'create trigger audit_no_truncate before truncate on public.%I for each statement execute function public.audit_append_only_guard()', t);
  end loop;
end $$;

-- The chain head may only move forward through the seal trigger.
drop trigger if exists audit_no_truncate on public.audit_chain_heads;
create trigger audit_no_truncate before truncate on public.audit_chain_heads
  for each statement execute function public.audit_append_only_guard();
create or replace function public.audit_chain_heads_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'append_only: a chain head cannot be removed' using errcode = '42501';
  end if;
  if new.last_seq <> old.last_seq + 1 then
    raise exception 'append_only: a chain head only moves forward one row at a time' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists audit_chain_heads_forward on public.audit_chain_heads;
create trigger audit_chain_heads_forward before update or delete on public.audit_chain_heads
  for each row execute function public.audit_chain_heads_guard();

-- Grants: readers read, writers insert, nobody edits.
revoke all on table public.audit_logs from public, anon, authenticated, service_role;
revoke all on table public.mcp_tool_invocations from public, anon, authenticated, service_role;
grant select on table public.audit_logs to authenticated;
grant select on table public.mcp_tool_invocations to authenticated;
grant select, insert on table public.audit_logs to service_role;
grant select, insert on table public.mcp_tool_invocations to service_role;

-- ─── 6. Who can read ───────────────────────────────────────────────────────

-- True when the signed-in user is an owner or admin of the project, or of
-- the organization a (possibly deleted) project belonged to. Reads auth.uid()
-- itself: it only ever answers for the caller.
create or replace function public.audit_reader_can_see(p_project_id uuid, p_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and (
    coalesce(public.project_access_role(auth.uid(), p_project_id), '') in ('owner', 'admin')
    or exists (
      select 1 from public.organization_members om
       where om.organization_id = p_organization_id
         and om.user_id = auth.uid()
         and om.role in ('owner', 'admin')
    )
  )
$$;
revoke all on function public.audit_reader_can_see(uuid, uuid) from public, anon;
grant execute on function public.audit_reader_can_see(uuid, uuid) to authenticated, service_role;

drop policy if exists owner_select_audit_logs on public.audit_logs;
drop policy if exists audit_logs_admin_read on public.audit_logs;
create policy audit_logs_admin_read on public.audit_logs
  for select to authenticated
  using (public.audit_reader_can_see(project_id, organization_id));

drop policy if exists mcp_tool_invocations_admin_read on public.mcp_tool_invocations;
create policy mcp_tool_invocations_admin_read on public.mcp_tool_invocations
  for select to authenticated
  using (
    (project_id is not null and public.audit_reader_can_see(project_id, organization_id))
    or key_owner_user_id = (select auth.uid())
  );

-- ─── 7. Verify ─────────────────────────────────────────────────────────────

create or replace function public.audit_log_verify(p_project_id uuid)
returns table (
  intact boolean,
  rows_checked bigint,
  first_seq bigint,
  last_seq bigint,
  first_at timestamptz,
  last_at timestamptz,
  head_hash text,
  backfilled_through_seq bigint,
  backfilled_at timestamptz,
  pruned_through_seq bigint,
  problem text,
  problem_seq bigint
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  r public.audit_logs;
  v_head public.audit_chain_heads;
  v_cp public.audit_chain_checkpoints;
  v_expect_seq bigint;
  v_expect_prev text;
begin
  select * into v_head from public.audit_chain_heads h where h.project_id = p_project_id;
  select * into v_cp from public.audit_chain_checkpoints c
   where c.project_id = p_project_id order by c.through_seq desc limit 1;

  v_expect_seq := coalesce(v_cp.through_seq, 0) + 1;
  v_expect_prev := coalesce(v_cp.anchor_hash, repeat('0', 64));
  rows_checked := 0;
  pruned_through_seq := v_cp.through_seq;
  backfilled_through_seq := v_head.backfilled_through_seq;
  backfilled_at := v_head.backfilled_at;

  for r in select * from public.audit_logs a where a.project_id = p_project_id order by a.chain_seq loop
    if r.chain_seq <> v_expect_seq then
      problem := case when r.chain_seq > v_expect_seq then 'missing_rows' else 'duplicate_seq' end;
      problem_seq := v_expect_seq;
      exit;
    end if;
    if r.prev_hash <> v_expect_prev then
      problem := 'broken_link';
      problem_seq := r.chain_seq;
      exit;
    end if;
    if public.audit_log_row_hash(r) <> r.row_hash then
      problem := 'row_changed';
      problem_seq := r.chain_seq;
      exit;
    end if;
    rows_checked := rows_checked + 1;
    if rows_checked = 1 then
      first_seq := r.chain_seq;
      first_at := r.created_at;
    end if;
    last_seq := r.chain_seq;
    last_at := r.created_at;
    v_expect_prev := r.row_hash;
    v_expect_seq := v_expect_seq + 1;
  end loop;

  -- Rows removed from the end of the chain leave the head ahead of the table.
  if problem is null and v_head.project_id is not null
     and (v_head.last_seq <> v_expect_seq - 1 or v_head.last_hash <> v_expect_prev) then
    problem := 'missing_latest_rows';
    problem_seq := v_expect_seq;
  end if;
  if problem is null and v_head.project_id is null and rows_checked > 0 then
    problem := 'no_chain_head';
  end if;

  head_hash := v_head.last_hash;
  intact := problem is null;
  return next;
end;
$$;

-- ─── 8. The only deleters ──────────────────────────────────────────────────

create or replace function public.audit_log_prune(p_project_id uuid, p_before timestamptz, p_reason text)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_through bigint;
  v_anchor text;
  v_removed bigint;
begin
  if coalesce(btrim(p_reason), '') = '' then
    raise exception 'audit_log_prune: a reason is required';
  end if;
  if p_before > now() - interval '365 days' then
    raise exception 'audit_log_prune: audit records are kept at least 365 days';
  end if;
  if exists (select 1 from public.project_retention_policies prp
              where prp.project_id = p_project_id and prp.legal_hold) then
    return 0;
  end if;

  -- Only a prefix of the chain: verification then starts at the checkpoint.
  select max(a.chain_seq) into v_through
    from public.audit_logs a
   where a.project_id = p_project_id and a.created_at < p_before;
  if v_through is null then
    return 0;
  end if;
  select a.row_hash into v_anchor
    from public.audit_logs a
   where a.project_id = p_project_id and a.chain_seq = v_through;

  perform set_config('mushi.audit_prune', 'on', true);
  delete from public.audit_logs a where a.project_id = p_project_id and a.chain_seq <= v_through;
  get diagnostics v_removed = row_count;
  perform set_config('mushi.audit_prune', 'off', true);

  insert into public.audit_chain_checkpoints (project_id, through_seq, anchor_hash, rows_removed, reason)
  values (p_project_id, v_through, v_anchor, v_removed, p_reason);

  insert into public.audit_logs (project_id, actor_id, actor_email, actor_type, action, resource_type, resource_id, metadata)
  values (p_project_id, '00000000-0000-0000-0000-000000000000', 'retention@mushi-mushi', 'system',
          'audit.pruned', 'audit_log', null,
          jsonb_build_object('through_seq', v_through, 'anchor_hash', v_anchor, 'rows_removed', v_removed,
                             'before', p_before, 'reason', p_reason));
  return v_removed;
end;
$$;

create or replace function public.prune_mcp_tool_invocations()
returns table (pruned_project_id uuid, deleted_rows bigint)
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
begin
  perform set_config('mushi.audit_prune', 'on', true);
  for r in
    with del as (
      delete from public.mcp_tool_invocations m
       where m.created_at < now() - make_interval(days => coalesce(
               (select o.mcp_log_retention_days from public.organizations o where o.id = m.organization_id), 400))
         and not exists (select 1 from public.project_retention_policies prp
                          where prp.project_id = m.project_id and prp.legal_hold)
      returning m.project_id
    )
    select d.project_id as pid, count(*) as n from del d group by d.project_id
  loop
    pruned_project_id := r.pid;
    deleted_rows := r.n;
    return next;
  end loop;
  perform set_config('mushi.audit_prune', 'off', true);
end;
$$;

-- One audit row per project the MCP prune touched.
create or replace function public.prune_mcp_tool_invocations_audited()
returns table (pruned_project_id uuid, deleted_rows bigint)
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
begin
  for r in select * from public.prune_mcp_tool_invocations() loop
    if r.pruned_project_id is not null then
      insert into public.audit_logs (project_id, actor_id, actor_email, actor_type, action, resource_type, resource_id, metadata)
      values (r.pruned_project_id, '00000000-0000-0000-0000-000000000000', 'retention@mushi-mushi', 'system',
              'mcp_log.pruned', 'mcp_tool_invocations', null,
              jsonb_build_object('rows_removed', r.deleted_rows));
    end if;
    pruned_project_id := r.pruned_project_id;
    deleted_rows := r.deleted_rows;
    return next;
  end loop;
end;
$$;

-- The daily retention cron (mushi-soc2-retention-sweep, 03:30 UTC) now prunes
-- audit_logs only through audit_log_prune (floor 365 days, checkpoint, audit
-- row) and also runs the MCP log prune.
create or replace function public.mushi_apply_retention()
 returns table(project_id uuid, table_name text, deleted_rows bigint)
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  policy record;
  cutoff timestamptz;
  removed bigint;
  m record;
begin
  for policy in
    select prp.*, p.id as pid
    from project_retention_policies prp
    join projects p on p.id = prp.project_id
    where prp.legal_hold = false
  loop
    cutoff := now() - make_interval(days => policy.reports_retention_days);
    delete from reports where reports.project_id = policy.pid and created_at < cutoff;
    get diagnostics removed = row_count;
    project_id := policy.pid; table_name := 'reports'; deleted_rows := removed; return next;

    removed := public.audit_log_prune(
      policy.pid,
      now() - make_interval(days => greatest(policy.audit_retention_days, 365)),
      'retention_policy');
    project_id := policy.pid; table_name := 'audit_logs'; deleted_rows := removed; return next;

    if exists (select 1 from information_schema.tables where information_schema.tables.table_name = 'byok_audit_log') then
      cutoff := now() - make_interval(days => policy.byok_audit_retention_days);
      execute format(
        'DELETE FROM byok_audit_log WHERE project_id = $1 AND ts < $2'
      ) using policy.pid, cutoff;
      get diagnostics removed = row_count;
      project_id := policy.pid; table_name := 'byok_audit_log'; deleted_rows := removed; return next;
    end if;
  end loop;

  for m in select * from public.prune_mcp_tool_invocations_audited() loop
    project_id := m.pruned_project_id; table_name := 'mcp_tool_invocations'; deleted_rows := m.deleted_rows; return next;
  end loop;
end;
$function$;

-- Service only. Supabase grants EXECUTE on new public functions to anon and
-- authenticated by default; none of these may be reachable from a browser.
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.audit_log_row_hash(public.audit_logs)',
    'public.audit_logs_seal()',
    'public.mcp_tool_invocations_attribute()',
    'public.audit_append_only_guard()',
    'public.audit_chain_heads_guard()',
    'public.audit_log_verify(uuid)',
    'public.audit_log_prune(uuid, timestamptz, text)',
    'public.prune_mcp_tool_invocations()',
    'public.prune_mcp_tool_invocations_audited()',
    'public.mushi_apply_retention()'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;
grant execute on function public.audit_log_verify(uuid) to service_role;
revoke all on function public.audit_log_prune(uuid, timestamptz, text) from service_role;
revoke all on function public.prune_mcp_tool_invocations() from service_role;
revoke all on function public.prune_mcp_tool_invocations_audited() from service_role;

-- ─── 9. Local agent runs: a record of every run, kept in the audit trail ───

-- Each local agent run is a work_claims row. That table changes as the run
-- goes on, so it is not the record. This trigger writes one audit row when
-- a run starts and one when it ends (done, or the lease expired), on every
-- claim path, sealed in the hash chain. It stores who, where, which agent and
-- how it ended; never the agent's transcript or the worker's free-text detail.
-- A run cannot start without its row (the claim insert fails with it). The
-- end row is best effort: refusing it would only leave the claim stuck.
create or replace function public.work_claims_audit_run()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_host record;
  v_lane record;
  v_action text;
  v_meta jsonb;
begin
  if tg_op = 'INSERT' then
    v_action := 'agent_run.started';
  elsif new.status is distinct from old.status and new.status <> 'active' then
    v_action := 'agent_run.finished';
  else
    return new;
  end if;

  select h.owner_user_id, h.hostname, h.platform, h.mushi_version into v_host
    from public.work_hosts h where h.id = new.host_id;
  select l.name, l.mode, l.agent, l.model into v_lane
    from public.work_lanes l where l.id = new.lane_id;

  v_meta := jsonb_strip_nulls(jsonb_build_object(
    'claim_id', new.id,
    'kind', new.kind,
    'lane', v_lane.name,
    'lane_mode', v_lane.mode,
    'agent', v_lane.agent,
    'model', v_lane.model,
    'host', v_host.hostname,
    'platform', v_host.platform,
    'mushi_version', v_host.mushi_version,
    'report_id', new.report_id,
    'merge_queue_id', new.merge_queue_id,
    'ux_run_id', new.ux_run_id,
    'claimed_at', new.claimed_at
  ));
  if v_action = 'agent_run.finished' then
    v_meta := v_meta || jsonb_strip_nulls(jsonb_build_object(
      'status', new.status,
      'outcome', new.outcome,
      'failure_kind', new.failure_kind,
      'fix_attempt_id', new.fix_attempt_id,
      'pr_url', new.pr_url,
      'finished_at', coalesce(new.finished_at, now()),
      'duration_seconds', floor(extract(epoch from coalesce(new.finished_at, now()) - new.claimed_at))::bigint
    ));
  end if;

  if v_action = 'agent_run.started' then
    insert into public.audit_logs (project_id, actor_id, actor_type, action, resource_type, resource_id, metadata)
    values (new.project_id, coalesce(v_host.owner_user_id, '00000000-0000-0000-0000-000000000000'), 'api_key',
            v_action, 'work_claim', new.id::text, v_meta);
  else
    begin
      insert into public.audit_logs (project_id, actor_id, actor_type, action, resource_type, resource_id, metadata)
      values (new.project_id, coalesce(v_host.owner_user_id, '00000000-0000-0000-0000-000000000000'), 'api_key',
              v_action, 'work_claim', new.id::text, v_meta);
    exception when others then
      raise warning 'work_claims_audit_run: end-of-run audit row not written for claim %: %', new.id, sqlerrm;
    end;
  end if;
  return new;
end;
$$;
revoke all on function public.work_claims_audit_run() from public, anon, authenticated;

drop trigger if exists work_claims_audit_run on public.work_claims;
create trigger work_claims_audit_run
  after insert or update of status on public.work_claims
  for each row execute function public.work_claims_audit_run();

comment on table public.audit_logs is
  'ADR 0090: append-only, per-project hash chain (chain_seq, prev_hash, row_hash; audit_log_verify). Kept for the life of the account, after project deletion too; only audit_log_prune removes rows.';
comment on table public.mcp_tool_invocations is
  'ADR 0090: append-only MCP tool call log; kept organizations.mcp_log_retention_days (default 400); only prune_mcp_tool_invocations removes rows.';

commit;
