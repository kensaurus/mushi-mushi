-- ============================================================================
-- Reporter updates go only to someone who can read them (re-check 2026-12-01, R22).
--
-- reporter_notifications held 3,801 rows on 2026-12-01; 2,582 were addressed to
-- machine sources (code-audit 1,373, sentry-webhook 672, admin-filed 345,
-- cron:* 57, site-watch 52, site-audit 50, …), and not one of those was ever
-- read. The edge writer (createNotification, _shared/notifications.ts) now
-- skips them; these two triggers write rows of their own, so they get the
-- same rule:
--   * report_comments_fanout_to_reporter — a reporter-visible reply;
--   * reports_follow_canonical — "linked to an earlier report" on grouping.
--
-- A reporter someone can reach is the same allowlist as the TypeScript twin
-- (_shared/reporter-token.ts reporterIsAddressable): an SDK reporter key
-- (`rk1_…`), a Sentry feedback sender (`sentry:<sha256>`) or a tester
-- (`tester:<id>`). The function bodies are 20261002120200's, with only the
-- gate added. Existing rows are left alone: removing them is a data decision.
--
-- Verify after apply: insert a reporter-visible admin comment on a code-audit
-- report and on an SDK report in a test project; only the second gets a row.
-- ============================================================================

create or replace function public.mushi_reporter_is_addressable(p_key text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(
    (p_key like 'rk1\_%' and length(p_key) > 4)
      or p_key ~ '^sentry:[0-9a-f]{64}$'
      or p_key ~ '^tester:\S+$',
    false
  );
$$;

revoke execute on function public.mushi_reporter_is_addressable(text) from public, anon, authenticated;

create or replace function public.report_comments_fanout_to_reporter()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_report record;
  v_kind text;
begin
  select id, project_id, reporter_token_hash
    into v_report
    from public.reports
   where id = NEW.report_id;

  if v_report.id is null then
    return NEW;
  end if;

  if NEW.author_kind = 'admin' and NEW.visible_to_reporter is true then
    update public.reports
       set last_admin_reply_at = now(),
           admin_seen_at = now()
     where id = NEW.report_id;

    if public.mushi_reporter_is_addressable(v_report.reporter_token_hash) then
      v_kind := case
        when coalesce(current_setting('mushi.comment_kind', true), '') = 'info_requested'
          then 'info_requested'
        else 'comment_reply'
      end;

      insert into public.reporter_notifications (
        project_id, report_id, reporter_token_hash, notification_type,
        channel, payload, sent_at, status, dedupe_key
      )
      values (
        v_report.project_id,
        v_report.id,
        v_report.reporter_token_hash,
        v_kind,
        'in_app',
        jsonb_build_object(
          'reportId', v_report.id,
          'commentId', NEW.id,
          'message', left(NEW.body, 500)
        ),
        now(),
        'sent',
        NEW.id::text
      )
      on conflict do nothing;

      begin
        perform mushi.edge_function_post(
          'reporter-notify-fanout',
          jsonb_build_object('comment_id', NEW.id, 'report_id', NEW.report_id)
        );
      exception when others then
        raise warning 'reporter_notify_fanout_enqueue_failed comment_id=% report_id=% err=%',
          NEW.id, NEW.report_id, sqlerrm;
      end;
    end if;
  elsif NEW.author_kind = 'admin' then
    -- An internal note still means a developer looked at the report.
    update public.reports
       set admin_seen_at = now()
     where id = NEW.report_id;
  elsif NEW.author_kind = 'reporter' then
    update public.reports
       set last_reporter_reply_at = now(),
           awaiting_reporter_at = null
     where id = NEW.report_id;
  end if;

  return NEW;
end;
$$;

revoke execute on function public.report_comments_fanout_to_reporter() from public, anon, authenticated;

create or replace function public.reports_follow_canonical()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_canonical uuid;
  v_grouped boolean;
  v_closed_dup boolean;
begin
  if NEW.reporter_token_hash is null or NEW.report_group_id is null then
    return NEW;
  end if;

  -- A machine source follows nothing and is told nothing (R22).
  if not public.mushi_reporter_is_addressable(NEW.reporter_token_hash) then
    return NEW;
  end if;

  if tg_op = 'INSERT' then
    v_grouped := true;
    v_closed_dup := false;
  else
    v_grouped := NEW.report_group_id is distinct from OLD.report_group_id;
    v_closed_dup := NEW.status = 'dismissed'
      and NEW.closed_reason = 'duplicate'
      and (OLD.status is distinct from 'dismissed' or OLD.closed_reason is distinct from 'duplicate');
  end if;

  if not (v_grouped or v_closed_dup) then
    return NEW;
  end if;

  select canonical_report_id into v_canonical
    from public.report_groups
   where id = NEW.report_group_id;

  if v_canonical is null or v_canonical = NEW.id then
    return NEW;
  end if;

  begin
    insert into public.reporter_report_follows (report_id, reporter_token_hash, project_id, source_report_id)
    select v_canonical, NEW.reporter_token_hash, NEW.project_id, NEW.id
     where not exists (
       select 1 from public.reports r
        where r.id = v_canonical and r.reporter_token_hash = NEW.reporter_token_hash
     )
    on conflict do nothing;

    if coalesce(
         (select ps.reporter_notifications_enabled from public.project_settings ps
           where ps.project_id = NEW.project_id),
         true
       ) then
      insert into public.reporter_notifications (
        project_id, report_id, reporter_token_hash, notification_type,
        channel, payload, sent_at, status, dedupe_key
      )
      values (
        NEW.project_id,
        NEW.id,
        NEW.reporter_token_hash,
        'duplicate_linked',
        'in_app',
        jsonb_build_object('reportId', NEW.id, 'canonicalReportId', v_canonical),
        now(),
        'sent',
        v_canonical::text
      )
      on conflict do nothing;
    end if;
  exception when others then
    -- Grouping is written by classify-report; a follow failure must not undo it.
    raise warning 'reports_follow_canonical_failed report_id=% canonical=% err=%',
      NEW.id, v_canonical, sqlerrm;
  end;

  return NEW;
end;
$$;

revoke execute on function public.reports_follow_canonical() from public, anon, authenticated;

notify pgrst, 'reload schema';
