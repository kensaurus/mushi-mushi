-- Endpoint probes (ADR 0107, amended 2026-12-05): an owner or admin can say
-- their endpoint runs no tools on the server. Without it, a reply with no tool
-- call is something only a person can judge, so every run asked them to read
-- it and Ready to ship could never read Ready. The statement is audited, shown
-- on the page with who made it and when, and cleared when the address changes.

ALTER TABLE public.ai_probe_targets ADD COLUMN IF NOT EXISTS no_tools_at timestamptz;
ALTER TABLE public.ai_probe_targets ADD COLUMN IF NOT EXISTS no_tools_by uuid;

COMMENT ON COLUMN public.ai_probe_targets.no_tools_at IS
  'ADR 0107: when an owner or admin said this endpoint runs no tools on the server (null: not said). A reply with no tool call then holds.';
COMMENT ON COLUMN public.ai_probe_targets.no_tools_by IS
  'ADR 0107: who said this endpoint runs no tools.';
