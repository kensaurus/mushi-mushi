-- A reporter who only presses "It works" was counted as waiting for a reply (the unread dot on Bugs and
-- triage_next_steps read last_reporter_reply_at > admin_seen_at). The press still counts as an answer.
-- The function is the one of 20261202120000 with that one change.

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
           awaiting_reporter_at = null,
           -- One press on "It works" asks for no answer. An earlier reply nobody read stays unread.
           admin_seen_at = case
             when NEW.body = '[confirms]'
              and (last_reporter_reply_at is null or admin_seen_at >= last_reporter_reply_at)
               then now()
             else admin_seen_at
           end
     where id = NEW.report_id;
  end if;

  return NEW;
end;
$$;

revoke execute on function public.report_comments_fanout_to_reporter() from public, anon, authenticated;
