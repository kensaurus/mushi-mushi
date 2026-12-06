-- ADR 0073 follow-up (release 7, g17): "Score the rest" on the Screens page.
-- A phone capture can take more screens than its reservation was sized for
-- (hhtp 2026-12-05: the plan held 1 screen, the link walk took 25, and 23
-- were refused). The person may then hold more budget for that check; this
-- function does it under the same per-project lock and headroom rule as
-- reserve_llm_run_budget, and never lets one run hold more than $50 in all.
-- Pressing the button is the only caller: nothing extends a reservation on
-- its own.

CREATE OR REPLACE FUNCTION public.extend_llm_run_reservation(
  p_project_id uuid,
  p_ux_run_id uuid,
  p_usd numeric,
  p_headroom_usd numeric,
  p_ttl_hours integer
)
RETURNS TABLE (ok boolean, reservation_id uuid, held_elsewhere_usd numeric)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row public.llm_run_reservations%ROWTYPE;
  v_held numeric;
  v_id uuid;
BEGIN
  IF p_usd IS NULL OR p_usd <= 0 OR p_usd > 50 THEN
    RAISE EXCEPTION 'extend_llm_run_reservation: p_usd must be in (0, 50]' USING errcode = 'check_violation';
  END IF;
  IF p_ttl_hours IS NULL OR p_ttl_hours < 1 OR p_ttl_hours > 72 THEN
    RAISE EXCEPTION 'extend_llm_run_reservation: p_ttl_hours must be 1 to 72' USING errcode = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('llm_run_reservation:' || p_project_id::text, 0));

  SELECT COALESCE(sum(r.reserved_usd - r.charged_usd), 0) INTO v_held
    FROM public.llm_run_reservations r
   WHERE r.project_id = p_project_id AND r.status = 'open' AND r.expires_at > now()
     AND r.ux_run_id <> p_ux_run_id;

  IF p_headroom_usd IS NOT NULL AND v_held + p_usd > p_headroom_usd THEN
    RETURN QUERY SELECT false, NULL::uuid, v_held;
    RETURN;
  END IF;

  SELECT * INTO v_row FROM public.llm_run_reservations r WHERE r.ux_run_id = p_ux_run_id FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.llm_run_reservations (project_id, ux_run_id, kind, reserved_usd, created_by, expires_at)
    VALUES (p_project_id, p_ux_run_id, 'scorecard', p_usd, NULL, now() + make_interval(hours => p_ttl_hours))
    RETURNING id INTO v_id;
    RETURN QUERY SELECT true, v_id, v_held;
    RETURN;
  END IF;
  -- Another app's run id: never touched.
  IF v_row.project_id <> p_project_id THEN
    RETURN QUERY SELECT false, NULL::uuid, v_held;
    RETURN;
  END IF;
  -- One run holds at most $50 in all: what it charged plus what it may still charge.
  IF v_row.charged_usd + p_usd > 50 THEN
    RETURN QUERY SELECT false, NULL::uuid, v_held;
    RETURN;
  END IF;

  UPDATE public.llm_run_reservations
     SET reserved_usd = charged_usd + p_usd,
         status = 'open',
         released_at = NULL,
         expires_at = now() + make_interval(hours => p_ttl_hours)
   WHERE id = v_row.id;
  RETURN QUERY SELECT true, v_row.id, v_held;
END;
$$;

REVOKE ALL ON FUNCTION public.extend_llm_run_reservation(uuid, uuid, numeric, numeric, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.extend_llm_run_reservation(uuid, uuid, numeric, numeric, integer) TO service_role;

NOTIFY pgrst, 'reload schema';
