-- Internal sign-ups leave the company counts (migration 20261208090000).
-- Run manually with a local Supabase DB after migrations:
--   supabase db reset && psql "$DATABASE_URL" -f packages/server/supabase/tests/internal_signups.test.sql
--
-- A QA-mailbox account or an operator's plus-alias becomes an operator_users row
-- the moment it signs up, so company_funnel_weekly() never counts it. A real
-- outside account, including one that merely shares a mail provider with an
-- operator, stays counted.

BEGIN;

DO $$
DECLARE
  v_op      uuid := gen_random_uuid();
  v_alias   uuid := gen_random_uuid();
  v_qa      uuid := gen_random_uuid();
  v_qa_sub  uuid := gen_random_uuid();
  v_outside uuid := gen_random_uuid();
  v_same_provider uuid := gen_random_uuid();
  v_other_plus    uuid := gen_random_uuid();
BEGIN
  UPDATE public.mushi_runtime_config SET value = 'qa.example.test' WHERE key = 'qa_mail_domain';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the migration must seed the qa_mail_domain key';
  END IF;

  INSERT INTO auth.users(id, email) VALUES (v_op, 'founder@mail.example.test');
  INSERT INTO public.operator_users(user_id, note) VALUES (v_op, 'test operator')
  ON CONFLICT (user_id) DO NOTHING;

  INSERT INTO auth.users(id, email) VALUES
    (v_alias, 'Founder+trial@mail.example.test'),
    (v_qa, 'qa-1a2b@qa.example.test'),
    (v_qa_sub, 'writer@in.qa.example.test'),
    (v_outside, 'someone@elsewhere.example.test'),
    (v_same_provider, 'stranger@mail.example.test'),
    (v_other_plus, 'stranger+news@mail.example.test');

  IF NOT EXISTS (SELECT 1 FROM public.operator_users WHERE user_id = v_alias) THEN
    RAISE EXCEPTION 'an operator plus-alias must be marked internal';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.operator_users WHERE user_id = v_qa) THEN
    RAISE EXCEPTION 'a QA-mailbox account must be marked internal';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.operator_users WHERE user_id = v_qa_sub) THEN
    RAISE EXCEPTION 'a subdomain of the QA mail domain must be marked internal';
  END IF;
  IF EXISTS (SELECT 1 FROM public.operator_users WHERE user_id IN (v_outside, v_same_provider, v_other_plus)) THEN
    RAISE EXCEPTION 'an outside account must stay counted, even on the operator''s mail provider';
  END IF;

  -- With the QA domain unset (self-hosted), only the alias rule applies.
  UPDATE public.mushi_runtime_config SET value = '' WHERE key = 'qa_mail_domain';
  IF public.is_internal_signup_email('qa-9z@qa.example.test') THEN
    RAISE EXCEPTION 'an unset QA domain must match nothing';
  END IF;
  IF public.is_internal_signup_email('not-an-email') OR public.is_internal_signup_email(NULL) THEN
    RAISE EXCEPTION 'a malformed address is never internal';
  END IF;

  IF has_function_privilege('authenticated', 'public.is_internal_signup_email(text)', 'execute') THEN
    RAISE EXCEPTION 'the rule is service role only';
  END IF;
END;
$$;

ROLLBACK;
