-- Client table grants (migration 20261202220200, ADR 0090 follow-up).
-- Run after migrations, as a superuser:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f packages/server/supabase/tests/client_table_grants.test.sql
--
-- 1. No public table or view gives anon or authenticated TRUNCATE,
--    REFERENCES or TRIGGER.
-- 2. A table created now by postgres gets none of the three for client roles
--    (default privileges), and service_role keeps its defaults.
-- 3. The server-only tables the migration names keep no client privilege,
--    and service_role keeps full access.

BEGIN;

DO $check$
DECLARE
  n integer;
  has_maintain boolean := current_setting('server_version_num')::int >= 170000;
BEGIN
  SELECT count(*) INTO n
    FROM pg_class c
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
   CROSS JOIN (VALUES ('anon'), ('authenticated')) AS r(rolname)
   CROSS JOIN (VALUES ('TRUNCATE'), ('REFERENCES'), ('TRIGGER'), ('MAINTAIN')) AS v(priv)
   WHERE ns.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
     AND CASE WHEN v.priv = 'MAINTAIN' AND NOT has_maintain THEN false
              ELSE has_table_privilege(r.rolname, c.oid, v.priv) END;
  IF n > 0 THEN
    RAISE EXCEPTION 'FAIL 1: % client TRUNCATE/REFERENCES/TRIGGER/MAINTAIN grants on public tables', n;
  END IF;
  RAISE NOTICE 'PASS 1: no client TRUNCATE, REFERENCES, TRIGGER or MAINTAIN on public tables';
END
$check$;

SET LOCAL ROLE postgres;
CREATE TABLE public.cgt_new_table (id int);
RESET ROLE;

DO $check$
BEGIN
  IF has_table_privilege('anon', 'public.cgt_new_table', 'TRUNCATE')
     OR has_table_privilege('authenticated', 'public.cgt_new_table', 'TRUNCATE')
     OR has_table_privilege('authenticated', 'public.cgt_new_table', 'REFERENCES')
     OR has_table_privilege('authenticated', 'public.cgt_new_table', 'TRIGGER') THEN
    RAISE EXCEPTION 'FAIL 2a: a new table gives a client role TRUNCATE, REFERENCES or TRIGGER';
  END IF;
  IF current_setting('server_version_num')::int >= 170000
     AND (has_table_privilege('anon', 'public.cgt_new_table', 'MAINTAIN')
          OR has_table_privilege('authenticated', 'public.cgt_new_table', 'MAINTAIN')) THEN
    RAISE EXCEPTION 'FAIL 2c: a new table gives a client role MAINTAIN';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.cgt_new_table', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') THEN
    RAISE EXCEPTION 'FAIL 2b: service_role lost a default privilege on a new table';
  END IF;
  RAISE NOTICE 'PASS 2: new tables get no client TRUNCATE, REFERENCES or TRIGGER';
END
$check$;

DO $check$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['console_knowledge_chunks', 'linear_oauth_states', 'wallet_debit_dead_letters'] LOOP
    CONTINUE WHEN to_regclass('public.' || t) IS NULL;
    IF has_table_privilege('anon', to_regclass('public.' || t), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       OR has_table_privilege('authenticated', to_regclass('public.' || t), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'FAIL 3a: a client role holds a privilege on server-only table %', t;
    END IF;
    IF NOT has_table_privilege('service_role', to_regclass('public.' || t), 'SELECT,INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'FAIL 3b: service_role lost access to %', t;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS 3: server-only tables keep no client privilege; service_role keeps access';
END
$check$;

ROLLBACK;
