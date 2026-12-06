-- =============================================================================
-- Code work without a sandbox needs its owner's recorded decision (2026-12-06, release 8).
--
-- Since release 5 a worker whose config says "sandbox": "off" kept taking code work, with only a
-- warning in the console (work-lanes.ts hostMayRunCode). Its coding agents can read every file and
-- key on that machine. From release 8 "off" counts as "none" (captures only) until the machine's
-- owner allows it on the Workers page, with a reason; that decision is written to audit_logs
-- (ADR 0090) and stored here. A machine that reports "off" and has no decision shows a one-time
-- prompt on its Workers card.
--
--   unsandboxed_decision     'allowed' | 'refused' | NULL (not decided yet)
--   unsandboxed_reason       the owner's reason, as typed (1-500 characters)
--   unsandboxed_decided_by   auth.users id of who decided
--   unsandboxed_decided_at   when
--
-- Additive: nullable columns only. Apply BEFORE the edge deploy: the edge reads these columns with
-- every work_hosts read (HOST_COLUMNS).
-- ROLLBACK:
--   alter table public.work_hosts
--     drop column if exists unsandboxed_decision, drop column if exists unsandboxed_reason,
--     drop column if exists unsandboxed_decided_by, drop column if exists unsandboxed_decided_at;
-- =============================================================================

alter table public.work_hosts
  add column if not exists unsandboxed_decision text,
  add column if not exists unsandboxed_reason text,
  add column if not exists unsandboxed_decided_by uuid,
  add column if not exists unsandboxed_decided_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'work_hosts_unsandboxed_decision_check') then
    alter table public.work_hosts
      add constraint work_hosts_unsandboxed_decision_check
      check (unsandboxed_decision is null or unsandboxed_decision in ('allowed', 'refused'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'work_hosts_unsandboxed_reason_len') then
    alter table public.work_hosts
      add constraint work_hosts_unsandboxed_reason_len
      check (unsandboxed_reason is null or char_length(unsandboxed_reason) between 1 and 500);
  end if;
end $$;

comment on column public.work_hosts.unsandboxed_decision is
  'The owner''s recorded decision on code work without a sandbox ("sandbox": "off"): allowed, refused, '
  'or NULL (not decided: off counts as none, captures only). Set only through '
  'POST /v1/admin/work/hosts/:id/unsandboxed, which writes an audit row first.';
