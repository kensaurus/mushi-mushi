-- 20261212600200_testers_join_through_the_form
--
-- A sign-up marked signup_intent = 'tester' no longer creates the tester rows
-- by itself. The person lands on the tester page and joins with its form
-- (POST /v1/tester/enroll), which asks for the country they live in and for the
-- tester terms (legal review L10, 2026-12-07). Existing testers are unchanged.
--
-- Rollback: run the CREATE OR REPLACE FUNCTION in
-- 20260531083420_copilot_followup_handle_new_tester_user_both_meta.sql again.
create or replace function private.handle_new_tester_user()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  return new;
end;
$$;

comment on function private.handle_new_tester_user() is
  'Does nothing since 2026-12-07: testers join through POST /v1/tester/enroll, which asks for their country and the terms.';
