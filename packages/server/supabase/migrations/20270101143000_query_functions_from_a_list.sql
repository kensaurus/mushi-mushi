-- Analytics SQL (the console's Query page and the question tool for agents):
-- the query may call only functions from a list.
--
-- Until now a list of refused names stood in front of it. Such a list has to
-- know every function of every Postgres version and extension. Now a name that
-- is not listed below is refused, with a message that says which one.
--
-- The check reads the query without its text literals, so it also refuses what
-- would make that reading unsure: comments, dollar quotes, escape strings,
-- quoted names and names outside ASCII. The edge function already removes
-- comments before it calls this.

create or replace function mushi_nl.refusal(query_text text)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  code text;
  name text;
begin
  if query_text ~* '\m(e|u&)''' then
    return 'Escape strings (E''...'') are not allowed';
  end if;
  code := regexp_replace(query_text, '''([^'']|'''')*''', ' '''' ', 'g');
  if position('''' in replace(code, '''''', '')) > 0 then
    return 'Unterminated text in the query';
  end if;
  code := regexp_replace(code, '\$1(?![0-9a-z_$])', ' ', 'gi');
  if code ~ '(--|/\*|[$;"]|[^\x01-\x7F])' then
    return 'Comments, semicolons, quoted names and $ other than $1 are not allowed';
  end if;
  if code ~* '\m(pg_\w*|reg(class|proc|procedure|oper|operator|type|role|namespace|config|dictionary|collation))\M' then
    return 'System names are not allowed';
  end if;

  -- An alias or a type after AS may have a list in brackets; it is never a call.
  code := regexp_replace(code, '\mas\s+[a-z_][a-z0-9_]*\s*\(', 'as (', 'gi');

  for name in select lower(m[1]) from regexp_matches(code, '([a-z0-9_]+)\s*\(', 'gi') as m loop
    if name <> all (array[
      -- words of the language that may stand before a bracket
      'all', 'and', 'any', 'array', 'as', 'between', 'by', 'case', 'cast', 'distinct', 'else',
      'except', 'exists', 'filter', 'from', 'group', 'having', 'ilike', 'in', 'intersect',
      'interval', 'is', 'join', 'lateral', 'like', 'limit', 'materialized', 'not', 'offset', 'on',
      'only', 'or', 'order', 'over', 'partition', 'select', 'sets', 'cube', 'rollup', 'some',
      'then', 'to', 'union', 'using', 'values', 'when', 'where',
      -- types with a length
      'char', 'decimal', 'numeric', 'time', 'timestamp', 'timestamptz', 'varchar', 'varying',
      -- counting
      'array_agg', 'avg', 'bool_and', 'bool_or', 'corr', 'count', 'every', 'json_agg',
      'json_object_agg', 'jsonb_agg', 'jsonb_object_agg', 'max', 'min', 'mode',
      'percentile_cont', 'percentile_disc', 'stddev', 'stddev_pop', 'stddev_samp', 'string_agg',
      'sum', 'var_pop', 'var_samp', 'variance',
      'cume_dist', 'dense_rank', 'first_value', 'lag', 'last_value', 'lead', 'nth_value', 'ntile',
      'percent_rank', 'rank', 'row_number', 'ordinality',
      -- dates
      'age', 'date_bin', 'date_part', 'date_trunc', 'extract', 'generate_series', 'make_date',
      'make_interval', 'now', 'to_char', 'to_date', 'to_timestamp', 'date',
      -- numbers
      'abs', 'ceil', 'ceiling', 'floor', 'greatest', 'least', 'ln', 'log', 'mod', 'power', 'round',
      'sign', 'sqrt', 'to_number', 'trunc', 'width_bucket',
      -- text
      'btrim', 'char_length', 'coalesce', 'concat', 'concat_ws', 'initcap', 'left', 'length',
      'lower', 'ltrim', 'nullif', 'position', 'regexp_count', 'regexp_match', 'regexp_matches',
      'regexp_replace', 'replace', 'reverse', 'right', 'rtrim', 'split_part', 'starts_with',
      'strpos', 'substr', 'substring', 'trim', 'upper',
      -- lists and JSON
      'array_length', 'array_position', 'array_remove', 'array_to_string', 'cardinality',
      'json_array_length', 'json_build_object', 'jsonb_array_elements',
      'jsonb_array_elements_text', 'jsonb_array_length', 'jsonb_build_array',
      'jsonb_build_object', 'jsonb_each', 'jsonb_each_text', 'jsonb_extract_path_text',
      'jsonb_object_keys', 'jsonb_typeof', 'string_to_array', 'unnest'
    ]) then
      return format('The function or name "%s" cannot be used here. Use common functions such as count, sum, avg, date_trunc and coalesce, and leave out column lists after WITH names', name);
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function mushi_nl.refusal(text) from public, anon, authenticated, service_role;
grant execute on function mushi_nl.refusal(text) to postgres;

create or replace function public.execute_readonly_query(query_text text, project_id_param uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
set statement_timeout = '5s'
as $$
declare
  result jsonb;
  s record;
  v_refusal text;
begin
  if project_id_param is null then
    raise exception 'project_id_param is required';
  end if;

  -- Defence in depth only; mushi_nl_reader's privileges are the boundary.
  if query_text !~* '^\s*(with|select)\M' then
    raise exception 'Only SELECT / WITH queries are permitted';
  end if;
  if position('"' in query_text) > 0 then
    raise exception 'Quoted identifiers are not allowed';
  end if;
  if query_text ~* '\m(insert|update|delete|merge|drop|truncate|alter|create|grant|revoke|exec|execute|copy|lock|refresh|reindex|vacuum|analyze|cluster|listen|notify|prepare|deallocate|discard|reset|set_config|current_setting|pg_notify|pg_settings|pg_show_all_settings|pg_db_role_setting|pg_stat_activity|pg_read_file|pg_read_binary_file|pg_ls_dir|pg_sleep|pg_terminate_backend|pg_cancel_backend|pg_advisory_lock|pg_advisory_xact_lock|lo_import|lo_export|lo_create|lo_from_bytea|lo_put|query_to_xml|query_to_xml_and_xmlschema|cursor_to_xml|table_to_xml|schema_to_xml|database_to_xml|dblink|nl_query_scope)\M' then
    raise exception 'Only SELECT queries are allowed (blocked keyword)';
  end if;
  if query_text ~* '\m(pg_catalog|information_schema|pg_temp|pg_toast|auth|storage|realtime|supabase_functions|supabase_migrations|vault|pgsodium|extensions|net|cron|graphql|graphql_public|pgbouncer|pgmq|mushi_nl)\s*\.' then
    raise exception 'Query references a restricted schema';
  end if;

  v_refusal := mushi_nl.refusal(query_text);
  if v_refusal is not null then
    raise exception '%', v_refusal;
  end if;

  -- PostgREST exposes the caller's request (including the Authorization
  -- header) as transaction settings. Blank them before running caller SQL.
  perform set_config('request.headers', '{}', true);
  perform set_config('request.cookies', '{}', true);
  perform set_config('request.jwt.claims', '{}', true);
  for s in select name from pg_settings where name like 'request.%' loop
    perform set_config(s.name, '', true);
  end loop;

  drop table if exists pg_temp.mushi_nl_scope;
  create temporary table mushi_nl_scope (project_id uuid not null) on commit drop;
  insert into pg_temp.mushi_nl_scope (project_id) values (project_id_param);

  result := mushi_nl.run(query_text, project_id_param);

  drop table if exists pg_temp.mushi_nl_scope;
  return result;
end;
$$;

revoke all on function public.execute_readonly_query(text, uuid) from public;
revoke all on function public.execute_readonly_query(text, uuid) from anon;
revoke all on function public.execute_readonly_query(text, uuid) from authenticated;
grant execute on function public.execute_readonly_query(text, uuid) to service_role;
