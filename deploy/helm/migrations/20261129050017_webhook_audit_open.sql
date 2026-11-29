-- 2026-11-29: one call to open a webhook audit row and check for a replay.
--
-- Every webhook delivery made three PostgREST calls on webhook_audit_log
-- (_shared/webhook-middleware.ts): insert the pending row, count earlier
-- accepted rows with the same delivery id (replay check), then patch the
-- outcome. ~96 of each an hour on 2026-11-29, mostly GitHub pushes. This
-- function does the first two in one call:
--
--   delivery_replayed = an *accepted* row for the same source and delivery id
--                       exists in the last 24 hours (the new row is pending,
--                       and the statement snapshot does not see it anyway)
--
-- Same rule as checkReplay's count query. Additive and service-role only; the
-- code falls back to the insert + count while this function is missing
-- (PGRST202).

set lock_timeout = '5s';

create or replace function public.webhook_audit_open(
  p_source text,
  p_delivery_id text,
  p_body_hash text,
  p_source_ip text,
  p_http_method text,
  p_http_path text
)
returns table (id uuid, delivery_replayed boolean)
language sql
volatile
set search_path = public
as $$
  with prior as (
    select exists (
      select 1
        from public.webhook_audit_log w
       where p_delivery_id is not null
         and w.webhook_source = p_source
         and w.delivery_id = p_delivery_id
         and w.outcome = 'accepted'
         and w.created_at >= now() - interval '24 hours'
    ) as replayed
  ),
  ins as (
    insert into public.webhook_audit_log
      (webhook_source, delivery_id, body_hash, outcome, source_ip, http_method, http_path)
    values
      (p_source, p_delivery_id, p_body_hash, 'pending', p_source_ip::inet, coalesce(p_http_method, 'POST'), p_http_path)
    returning webhook_audit_log.id
  )
  select ins.id, prior.replayed from ins, prior
$$;

comment on function public.webhook_audit_open(text, text, text, text, text, text) is
  'Insert a pending webhook_audit_log row and say whether the delivery id was already accepted in the last 24 h (one call for webhook-middleware audit + checkReplay).';

revoke all on function public.webhook_audit_open(text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.webhook_audit_open(text, text, text, text, text, text) to service_role;
