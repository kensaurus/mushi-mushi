-- Supabase advisor rls_enabled_no_policy (0008): five tables added after the 2026-12-09
-- acceptance have RLS on and no policy. Each gets one policy for service_role only.
-- service_role already bypasses RLS, so behaviour does not change; anon and authenticated
-- get no policy and keep no access. No RLS setting, grant or other table is touched.
-- The 51 findings accepted on 2026-12-09 are left as they are.
--
-- Rollback:
--   drop policy if exists service_role_all on public.<table>;  -- for each table below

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
