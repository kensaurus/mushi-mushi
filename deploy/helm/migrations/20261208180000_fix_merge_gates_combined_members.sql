-- =============================================================================
-- Migration: 20261208180000_fix_merge_gates_combined_members
-- Purpose:   S-D fold watch (lead, 2026-12-06). The 72 h regression watch finds
--            a merge by fix_merge_gates.merge_sha. A "Fix selected together"
--            member (fix_attempts.combined_into = its lead, ADR 0111) mirrors
--            its lead's PR and merge but never got its own row, so the watch
--            never looked at its report: 56 members of 17 leads shipped on
--            2026-12-05 had none. recordMergedHead now writes member rows;
--            this copies the lead's newest merge row to each member that has
--            no merge row yet. Data only, insert-only, idempotent.
--
-- Members are never auto-reverted: they shipped with others
-- (merged_via_pr_number), so the watch asks a person (fix-verifier).
--
-- Verify:
--   select count(*) from public.fix_merge_gates
--    where auto_merge_detail = 'watch row copied from its combined fix lead (20261208180000)';
--   -- 56 on 2026-12-06 (fewer if members were recorded by the new code first)
--
-- Rollback (removes only the copied rows):
--   delete from public.fix_merge_gates
--    where auto_merge_detail = 'watch row copied from its combined fix lead (20261208180000)'
--      and gates = '[]'::jsonb and passed = false;
-- =============================================================================

do $$
begin
  if to_regclass('public.fix_merge_gates') is null or to_regclass('public.fix_attempts') is null then
    return;
  end if;
  insert into public.fix_merge_gates
    (fix_attempt_id, project_id, report_id, repo, pr_number, head_sha, gates, passed, merged_at, merge_sha, auto_merge_detail, evaluated_at)
  select m.id, m.project_id, m.report_id, lg.repo, lg.pr_number, lg.head_sha, '[]'::jsonb, false, lg.merged_at, lg.merge_sha,
         'watch row copied from its combined fix lead (20261208180000)', now()
    from public.fix_attempts m
    join lateral (
      select g.repo, g.pr_number, g.head_sha, g.merged_at, g.merge_sha
        from public.fix_merge_gates g
       where g.fix_attempt_id = m.combined_into and g.merge_sha is not null
       order by g.merged_at desc nulls last
       limit 1
    ) lg on true
   where m.combined_into is not null
     and m.combined_into <> m.id
     and not exists (
       select 1 from public.fix_merge_gates g2 where g2.fix_attempt_id = m.id and g2.merge_sha is not null
     )
  on conflict (fix_attempt_id, head_sha) do nothing;
end $$;
