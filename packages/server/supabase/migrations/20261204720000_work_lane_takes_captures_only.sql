-- ============================================================================
-- "Captures only" as a fix lane's Takes setting (2026-12-04).
--
-- A machine that drives an emulator but runs no sandbox should take Screens
-- captures and first-time user tests, and never code work. Its only guard
-- was the app-wide "Pause: Coding agents", which also paused every other
-- machine's coding agents for that app. work_lanes.min_severity now also
-- takes 'captures_only':
--   * the claim route gives such a lane a capture or a first-time user test,
--     and never a fix, conflict or audit claim (api/routes/work.ts);
--   * the queue routes, report filing and "Fix selected together" refuse to
--     queue a report on it;
--   * this trigger refuses any other claim on it, so no code path can write one.
-- Like the other Takes values it is server-only: the heartbeat never sends
-- it, so a daemon of any version claims through the server and obeys it.
--
-- Deploy order: this migration first. New code before it answers a PATCH to
-- 'captures_only' with NOT_READY (the old check refuses it with 23514).
-- ============================================================================

ALTER TABLE public.work_lanes DROP CONSTRAINT IF EXISTS work_lanes_min_severity_check;
ALTER TABLE public.work_lanes
  ADD CONSTRAINT work_lanes_min_severity_check
    CHECK (min_severity IS NULL OR min_severity IN ('critical', 'high', 'medium', 'queue_only', 'captures_only'));

COMMENT ON COLUMN public.work_lanes.min_severity IS
  'Takes: lowest severity the lane claims from the ranked list (critical, high, medium), queue_only (its queue only, no ranked report), or captures_only (captures and first-time user tests, never code work); NULL = all. Queued reports ignore the floor.';

-- Same body as 20261202230000 (checked against the live definition), plus the
-- captures-only refusal after the capture / first-time user test early return.
create or replace function public.safety_guard_claim_insert()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v jsonb;
begin
  -- Screens captures and first-time user tests change no code.
  if coalesce(new.kind, 'fix') in ('capture', 'fresh_eyes') then
    return new;
  end if;
  -- A "Captures only" lane never takes code work.
  if exists (select 1 from public.work_lanes l where l.id = new.lane_id and l.min_severity = 'captures_only') then
    raise exception 'captures_only: this lane takes captures and first-time user tests only' using errcode = 'P0001', hint = 'CAPTURES_ONLY';
  end if;
  v := public.safety_gate(new.project_id, 'lane', new.lane_id);
  if not coalesce((v ->> 'allowed')::boolean, false) then
    raise exception 'safety_stop: %', v ->> 'reason' using errcode = 'P0001', hint = coalesce(v ->> 'code', 'SAFETY_STOP');
  end if;
  return new;
end;
$$;

revoke all on function public.safety_guard_claim_insert() from public, anon, authenticated;

-- ── Move a whole queue to another lane (2026-12-04) ────────────────────────
-- A revoked machine's lane, or a Captures only lane, never runs its queue.
-- POST /v1/admin/work/lanes/:id/queue/move-all moves those reports to the end
-- of another lane of the same app. Each moved row keeps where it came from
-- and why, so the target lane's queue row can say so.
ALTER TABLE public.work_queue ADD COLUMN IF NOT EXISTS moved_from_lane uuid REFERENCES public.work_lanes(id) ON DELETE SET NULL;
ALTER TABLE public.work_queue ADD COLUMN IF NOT EXISTS moved_reason text;
ALTER TABLE public.work_queue DROP CONSTRAINT IF EXISTS work_queue_moved_reason_check;
ALTER TABLE public.work_queue
  ADD CONSTRAINT work_queue_moved_reason_check
    CHECK (moved_reason IS NULL OR moved_reason IN ('machine_revoked', 'captures_only', 'by_hand'));
ALTER TABLE public.work_queue DROP CONSTRAINT IF EXISTS work_queue_source_check;
ALTER TABLE public.work_queue
  ADD CONSTRAINT work_queue_source_check
    CHECK (source IN ('console', 'report_file', 'requeue', 'lease_expired', 'skill_run', 'moved'));

COMMENT ON COLUMN public.work_queue.moved_from_lane IS 'The lane this report was moved from with Move all (NULL: queued here directly).';
COMMENT ON COLUMN public.work_queue.moved_reason IS 'Why it was moved: machine_revoked, captures_only (the old lane never runs it) or by_hand.';
