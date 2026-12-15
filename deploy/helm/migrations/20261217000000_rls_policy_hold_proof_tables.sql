-- =============================================================================
-- Migration: 20261217000000_rls_policy_hold_proof_tables
-- Purpose:   Supabase advisor rls_enabled_no_policy (0008) on the five tables
--            20261216150000 and 20261216180000 created service role only:
--            row level security on, anon and authenticated revoked, no policy.
--
--              fix_hold_decisions, fix_verified_reads, person_factor_trust,
--              person_proof_uses, person_proofs
--
--            Each gets one policy for service_role, as jwks_cache did in
--            20260521250000. service_role bypasses row level security, so the
--            policy changes nothing it can do; anon and authenticated match no
--            policy and still see and write nothing (their grants stay
--            revoked). The 51 tables whose finding was accepted on 2026-12-09
--            are left as they are.
--
--            No guard around the statements: a missing table, or a role that
--            cannot create the policy, fails the migration instead of leaving
--            the finding open behind a successful deploy.
--
-- Rollback:
--   drop policy if exists service_role_all on public.<each table above>;
-- =============================================================================

drop policy if exists service_role_all on public.fix_hold_decisions;
create policy service_role_all on public.fix_hold_decisions
  for all to service_role using (true) with check (true);

drop policy if exists service_role_all on public.fix_verified_reads;
create policy service_role_all on public.fix_verified_reads
  for all to service_role using (true) with check (true);

drop policy if exists service_role_all on public.person_factor_trust;
create policy service_role_all on public.person_factor_trust
  for all to service_role using (true) with check (true);

drop policy if exists service_role_all on public.person_proof_uses;
create policy service_role_all on public.person_proof_uses
  for all to service_role using (true) with check (true);

drop policy if exists service_role_all on public.person_proofs;
create policy service_role_all on public.person_proofs
  for all to service_role using (true) with check (true);
