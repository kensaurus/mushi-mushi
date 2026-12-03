-- AI mark on release notes (EU AI Act Art. 50(2)).
--
-- release-builder stores ai_generated + ai_model when an AI model drafted the
-- body. Both are provenance: they stay set after a person edits the notes.
-- PATCH /v1/admin/releases/:id stamps body_edited_by / body_edited_at when a
-- console user changes the body; the "Drafted with AI" label shows while
-- ai_generated is true and body_edited_at is null.
--
-- Existing rows keep ai_generated = false: no stored release was drafted by a
-- model (checked 2026-12-02), and automatic drafts never use one.

alter table public.releases
  add column if not exists ai_generated boolean not null default false,
  add column if not exists ai_model text,
  add column if not exists body_edited_by uuid references auth.users(id) on delete set null,
  add column if not exists body_edited_at timestamptz;

do $$ begin
  alter table public.releases
    add constraint releases_ai_model_needs_ai_generated check (ai_model is null or ai_generated);
exception when duplicate_object then null; end $$;

comment on column public.releases.ai_generated is
  'True when an AI model drafted body_md (EU AI Act Art. 50(2)). Provenance: never cleared, also after a person edits.';
comment on column public.releases.ai_model is
  'The model that drafted body_md, when ai_generated.';
comment on column public.releases.body_edited_by is
  'The console user who last changed body_md. Never sent to end users.';
comment on column public.releases.body_edited_at is
  'When a person last changed body_md. Set: the "Drafted with AI" label is off.';

-- The mark is provenance: once true it stays true.
create or replace function public.releases_keep_ai_mark()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.ai_generated and not new.ai_generated then
    raise exception 'releases.ai_generated cannot be cleared once set'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke all on function public.releases_keep_ai_mark() from public, anon, authenticated;

drop trigger if exists releases_keep_ai_mark on public.releases;
create trigger releases_keep_ai_mark
  before update of ai_generated on public.releases
  for each row execute function public.releases_keep_ai_mark();
