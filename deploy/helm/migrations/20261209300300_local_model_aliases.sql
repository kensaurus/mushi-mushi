-- =============================================================================
-- A self-hosted local model call is recorded as the model that ran, at $0
-- (2026-12-06, release 9/10, local models P0).
--
-- A self-hoster who points OPENAI_BASE_URL at their own model server and
-- renames an id (MUSHI_OPENAI_MODEL_MAP gpt-6-luna=qwen3:8b, or
-- MUSHI_OPENAI_MODEL / MUSHI_OPENAI_EMBEDDING_MODEL) got rows naming the id
-- they asked for, priced at its rate where a price book exists, or unpriced
-- and then charged the highest known price by the monthly budget estimate.
--
-- The fix lives here, not in the edge: the `api` function sits at its upload
-- budget, and a trigger covers every function's rows the same way.
--   local_model_aliases   the operator's renames (asked id -> served id), and
--                         whether the served id runs on their own private
--                         server (MUSHI_ALLOW_PRIVATE_LLM_BASE_URL=true).
--                         model-registry-sync rewrites it from its environment
--                         once a day; on the hosted platform it is empty.
--   llm_invocations_local_alias   BEFORE INSERT: a row with no provider, not
--                         from a BYOK key, whose used_model is a renamed id,
--                         gets the served id; a local one also gets provider
--                         'local', execution 'selfhost', cost_usd 0 and
--                         price_source 'local', so the budget never estimates it.
-- ROLLBACK:
--   drop trigger if exists llm_invocations_local_alias on public.llm_invocations;
--   drop function if exists public.llm_invocations_local_alias();
--   drop table if exists public.local_model_aliases;
-- =============================================================================

create table if not exists public.local_model_aliases (
  from_model text primary key check (char_length(from_model) between 1 and 160),
  to_model text not null check (char_length(to_model) between 1 and 160),
  local boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table public.local_model_aliases enable row level security;
revoke all on public.local_model_aliases from anon, authenticated;

create or replace function public.llm_invocations_local_alias()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  a record;
begin
  if new.provider is not null or coalesce(new.key_source, '') = 'byok' then
    return new;
  end if;
  select to_model, local into a from public.local_model_aliases where from_model = new.used_model;
  if not found then
    return new;
  end if;
  new.used_model := a.to_model;
  if a.local then
    new.provider := 'local';
    new.execution := 'selfhost';
    new.cost_usd := 0;
    new.price_source := 'local';
    new.price_version := null;
    new.price_tier := null;
    new.unpriced_reason := null;
  end if;
  return new;
end;
$$;

revoke all on function public.llm_invocations_local_alias() from public, anon, authenticated;

drop trigger if exists llm_invocations_local_alias on public.llm_invocations;
create trigger llm_invocations_local_alias
  before insert on public.llm_invocations
  for each row execute function public.llm_invocations_local_alias();
