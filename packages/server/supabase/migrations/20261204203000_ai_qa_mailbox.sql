-- Mushi QA mailbox (ADR 0114): endpoint probes can sign in to an app whose
-- users sign in only by emailed code. Each app gets one receiving address on
-- Mushi's own domain; at each run Mushi asks the app for a code, reads it from
-- that mailbox and verifies it. Nothing that signs in is stored: this table
-- holds only the address, kept when the endpoint is removed so a QA user
-- registered with it keeps working.

CREATE TABLE IF NOT EXISTS public.ai_qa_mailboxes (
  project_id  uuid PRIMARY KEY REFERENCES public.projects(id) ON DELETE CASCADE,
  local_part  text NOT NULL UNIQUE CHECK (local_part ~ '^qa-[a-z0-9]{20}$'),
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ai_qa_mailboxes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ai_qa_mailboxes FROM anon, authenticated;

COMMENT ON TABLE public.ai_qa_mailboxes IS
  'ADR 0114: the QA mailbox address of an app (local part only; the domain is the server setting MUSHI_QA_MAIL_DOMAIN). Service role only.';

-- Send as "A Mushi QA mailbox". The two checks below are re-stated in full so
-- they hold even where an earlier copy of 20261204201000 (4,000-character
-- bodies; no 'anon_guest') was applied: an app that sends its own system prompt
-- needs up to 16,000 characters.
ALTER TABLE public.ai_probe_targets DROP CONSTRAINT IF EXISTS ai_probe_targets_body_template_check;
ALTER TABLE public.ai_probe_targets ADD CONSTRAINT ai_probe_targets_body_template_check
  CHECK (char_length(body_template) <= 16000 AND position('{{prompt}}' IN body_template) > 0);
ALTER TABLE public.ai_probe_targets DROP CONSTRAINT IF EXISTS ai_probe_targets_auth_mode_check;
ALTER TABLE public.ai_probe_targets ADD CONSTRAINT ai_probe_targets_auth_mode_check
  CHECK (auth_mode IN ('none', 'test_login', 'anon_guest', 'qa_mailbox'));
