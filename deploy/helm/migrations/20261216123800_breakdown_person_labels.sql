-- =============================================================================
-- Migration: 20261216123800_breakdown_person_labels
-- Purpose:   ADR 0138's promotion condition for the System One model (Jev)
--            needs 200 reports labelled by a person who sees neither Jev's nor
--            Stage 2's answer. The Judge page's "Label blind" queue shows one
--            report at a time (Stage 1's extract only, what Stage 2 reads) and
--            stores the person's breakdown here.
--
--   code          one of the 13 breakdown codes, 'none' (no experience impact),
--                 'unlisted' ("None of these") or 'cant_tell' ("Can't tell",
--                 left out of the 200).
--   queue_reason  why the queue showed it: 'split' (Stage 1's first read and
--                 Stage 2 disagreed, shown first) or 'sample' (newest of the
--                 rest). Kept so agreement can be measured on the unbiased
--                 'sample' part alone, or weighted: a queue that puts
--                 disagreements first is not ADR 0138's random sample.
--
-- One label per person per report. Members of the project read its labels and
-- write their own; the API writes through the service role after the same check.
--
-- Verify:
--   select count(*) from public.breakdown_person_labels;   -- 0 right after apply
--   select policyname from pg_policies where tablename = 'breakdown_person_labels';
--     -- breakdown_person_labels_member_select, breakdown_person_labels_own_insert, breakdown_person_labels_service_write
--
-- Rollback (nothing else reads it):
--   drop table if exists public.breakdown_person_labels;
-- =============================================================================

create table if not exists public.breakdown_person_labels (
  id            uuid primary key default gen_random_uuid(),
  project_id    uuid not null references public.projects(id) on delete cascade,
  report_id     uuid not null references public.reports(id) on delete cascade,
  labeller_id   uuid not null references auth.users(id) on delete cascade,
  code          text not null check (code in (
                  'ack', 'wait', 'con', 'reg', 'dup', 'exp', 'mis', 'dead', 'void', 'lang', 'hab', 'body', 'other', 'none',
                  'unlisted', 'cant_tell')),
  queue_reason  text not null check (queue_reason in ('split', 'sample')),
  created_at    timestamptz not null default now(),
  constraint breakdown_person_labels_one_per_person unique (report_id, labeller_id)
);

comment on table public.breakdown_person_labels is
  'ADR 0138: breakdown labels a person made blind to the System One model and Stage 2, from Stage 1''s extract only. One per person per report. cant_tell is not a label for agreement.';

create index if not exists idx_breakdown_person_labels_project_created
  on public.breakdown_person_labels (project_id, created_at desc);
create index if not exists idx_breakdown_person_labels_labeller
  on public.breakdown_person_labels (labeller_id, created_at desc);

alter table public.breakdown_person_labels enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'breakdown_person_labels' and policyname = 'breakdown_person_labels_member_select') then
    create policy breakdown_person_labels_member_select on public.breakdown_person_labels for select to authenticated
      using ((select private.is_project_member(project_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'breakdown_person_labels' and policyname = 'breakdown_person_labels_own_insert') then
    create policy breakdown_person_labels_own_insert on public.breakdown_person_labels for insert to authenticated
      with check (labeller_id = (select auth.uid()) and (select private.is_project_member(project_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'breakdown_person_labels' and policyname = 'breakdown_person_labels_service_write') then
    create policy breakdown_person_labels_service_write on public.breakdown_person_labels for all to service_role using (true) with check (true);
  end if;
end $$;

revoke all on table public.breakdown_person_labels from anon;
revoke update, delete, truncate on table public.breakdown_person_labels from authenticated;
grant select, insert on table public.breakdown_person_labels to authenticated;
