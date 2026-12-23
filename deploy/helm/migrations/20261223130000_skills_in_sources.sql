-- ADR 0154: a skill's text becomes an agent's instructions, so an app reads
-- skills only from its own team's sources and the curated pack.
--
-- 1. The recommendation takes the sources to search. The caller (classify-report)
--    works them out with skillScope; no sources means no match.
-- 2. The catalog is read by the server only. No client reads agent_skills or
--    calls match_agent_skills, so signed-in people need no grant on either.
--
-- Additive for the running code: classify-report keeps calling match_agent_skills
-- as service_role until it is deployed with the new name.

create or replace function public.match_skills_in_sources(
  query_embedding vector,
  source_ids uuid[],
  match_threshold double precision default 0.65,
  match_count integer default 5
)
returns table (id uuid, slug text, category text, title text, description text, chain_slugs jsonb, similarity double precision)
language sql
stable
set search_path to 'pg_catalog', 'public', 'extensions'
as $function$
  select ask.id, ask.slug, ask.category, ask.title, ask.description, ask.chain_slugs,
         1 - (ask.description_embedding <=> query_embedding) as similarity
  from public.agent_skills ask
  where ask.is_active = true
    and ask.source_id = any (source_ids)
    and ask.description_embedding is not null
    and 1 - (ask.description_embedding <=> query_embedding) >= match_threshold
  order by ask.description_embedding <=> query_embedding
  limit match_count;
$function$;

comment on function public.match_skills_in_sources(vector, uuid[], double precision, integer) is
  'Skills closest to an embedding, from the given sources only. Service role; see ADR 0154.';

revoke all on function public.match_skills_in_sources(vector, uuid[], double precision, integer) from public, anon, authenticated;
grant execute on function public.match_skills_in_sources(vector, uuid[], double precision, integer) to service_role;

revoke all on function public.match_agent_skills(vector, double precision, integer) from public, anon, authenticated;
grant execute on function public.match_agent_skills(vector, double precision, integer) to service_role;

revoke select on public.agent_skills from anon, authenticated;
