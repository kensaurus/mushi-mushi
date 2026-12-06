-- =============================================================================
-- An organization's AI key changes are audited without an app (lead 2026-12-05)
--
-- byok_audit_log rows were per app (project_id NOT NULL). A company
-- organization with no apps can now remove its keys in the console
-- (GET/DELETE /v1/org/:id/byok/keys, org-byok-keys.ts), and an owner or admin
-- can remove another owner's dead key for all apps there. Each removal writes
-- its audit row first, so the row needs an organization when there is no app.
--
-- Additive: organization_id is new and nullable; project_id becomes nullable,
-- and every row still names an app or an organization (check constraint).
-- Existing rows are untouched. Apply BEFORE deploying api-loop (the route falls
-- back to the organization's first app until then, and refuses without one).
-- Down: delete rows with project_id null, then
--   alter table public.byok_audit_log drop constraint byok_audit_log_scope_check;
--   alter table public.byok_audit_log alter column project_id set not null;
--   alter table public.byok_audit_log drop column organization_id;
-- =============================================================================

alter table public.byok_audit_log
  add column if not exists organization_id uuid references public.organizations(id) on delete cascade;

alter table public.byok_audit_log alter column project_id drop not null;

alter table public.byok_audit_log drop constraint if exists byok_audit_log_scope_check;
alter table public.byok_audit_log
  add constraint byok_audit_log_scope_check check (project_id is not null or organization_id is not null);

create index if not exists byok_audit_log_organization_idx
  on public.byok_audit_log (organization_id, ts desc) where organization_id is not null;

comment on column public.byok_audit_log.organization_id is
  'Set for a change made on the organization''s AI keys page, where there may be no app (org-byok-keys.ts). project_id is then null.';
