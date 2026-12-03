-- Clear Supabase security advisor extension_in_public for every relocatable
-- extension still installed in public. Idempotent; safe on hosted and self-host.
--
-- pg_net is non-relocatable on Supabase (extrelocatable = false) and stays in
-- public with a known platform WARN. See 20260527020000 §3b.

CREATE SCHEMA IF NOT EXISTS extensions;

GRANT USAGE ON SCHEMA extensions TO anon, authenticated, service_role, postgres;

DO $$
DECLARE
  ext text;
BEGIN
  FOR ext IN
    SELECT e.extname
    FROM pg_extension e
    JOIN pg_namespace n ON n.oid = e.extnamespace
    WHERE n.nspname = 'public'
      AND e.extrelocatable
  LOOP
    BEGIN
      EXECUTE format('ALTER EXTENSION %I SET SCHEMA extensions', ext);
      RAISE NOTICE 'extension % moved to extensions schema', ext;
    EXCEPTION
      WHEN feature_not_supported OR object_not_in_prerequisite_state THEN
        RAISE NOTICE 'Left extension % where it is: %', ext, SQLERRM;
    END;
  END LOOP;
END
$$;

ALTER ROLE postgres      SET search_path TO "$user", public, extensions;
ALTER ROLE authenticator SET search_path TO "$user", public, extensions;
ALTER ROLE anon          SET search_path TO "$user", public, extensions;
ALTER ROLE authenticated SET search_path TO "$user", public, extensions;
ALTER ROLE service_role  SET search_path TO "$user", public, extensions;