/**
 * FILE: packages/server/src/__tests__/sql-reader.test.ts
 * PURPOSE: The one SQL reader behind the Policies and Migrations items of the Mushi check: DO blocks,
 *          EXECUTE, loops over a written list, strings and comments, and "not all read".
 *          Every table, policy and function here is invented.
 */
import { describe, expect, it } from 'vitest'
import { diffIsWhole, readSql, UNKNOWN_NAME, type SqlFile } from '../../supabase/functions/_shared/sql-reader.ts'
import { blastRadiusItem, privilegeReview } from '../../supabase/functions/_shared/rls-blast-radius.ts'
import { migrationSafetyHits, migrationSafetyItem } from '../../supabase/functions/_shared/migration-safety.ts'
import { evaluatePrCheck } from '../../supabase/functions/_shared/pr-check.ts'
import { QUALITY_POLICY_DEFAULTS } from '../../supabase/functions/_shared/quality-gate.ts'

const NAME = 'prisma/migrations/20990101000000_example/migration.sql'
const NOW = new Date('2026-12-26T00:00:00Z')
/** A Security scan with no policy that reads another table. */
const SCAN = { refs: [], scannedAt: '2026-12-25T00:00:00Z' }

/** A new file: every line added. */
const added = (sql: string, filename = NAME): SqlFile & { patch: string } => {
  const lines = sql.split('\n')
  return { filename, status: 'added', changes: lines.length, patch: [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join('\n') }
}
const texts = (sql: string) => readSql(added(sql)).statements.map((s) => s.sql)
const inDo = (body: string) => `do $$\nbegin\n  ${body}\nend $$;`
const policies = (sql: string) => blastRadiusItem([added(sql)], SCAN, NOW)
const migrations = (sql: string) => migrationSafetyItem([added(sql)])

describe('a DO block runs at once: its statements count like any other', () => {
  const RISKY: Array<[string, string]> = [
    ['drop-policy', 'drop policy "Owners read" on public.notes;'],
    ['alter-policy', 'alter policy owners_read on notes using (true);'],
    ['revoke', 'revoke select on public.notes from anon;'],
    ['rls-disabled', 'alter table notes disable row level security;'],
    ['drop-column', 'alter table notes drop column title;'],
    ['drop-table', 'drop table notes;'],
  ]
  const WAYS: Array<[string, (s: string) => string]> = [
    ['first after BEGIN', (s) => inDo(s)],
    ['after another statement', (s) => inDo(`perform 1;\n  ${s}`)],
    ['after IF … THEN', (s) => inDo(`if exists (select 1 from pg_class where relname = 'notes') then\n    ${s}\n  end if;`)],
    ['after ELSE', (s) => inDo(`if case when true then false else true end then\n null;\n else\n ${s}\n end if;`)],
    ['in an exception handler', (s) => inDo(`begin\n perform 1;\n exception when others then\n ${s}\n end;`)],
    ['in EXECUTE', (s) => inDo(`execute '${s.replace(/;$/, '').replaceAll("'", "''")}';`)],
    ['in EXECUTE $q$', (s) => inDo(`execute $q$${s}$q$;`)],
    ['with LANGUAGE before', (s) => `do language plpgsql $x1$ begin ${s} end $x1$;`],
    ['with LANGUAGE after', (s) => `do $$ begin ${s} end $$ language plpgsql;`],
    ['as a quoted string', (s) => `do 'begin ${s} end';`],
  ]
  for (const [rule, stmt] of RISKY) {
    it(`${rule}: the same answer in every place as on its own`, () => {
      for (const [where, wrap] of WAYS) {
        const sql = wrap(stmt)
        expect(migrationSafetyHits([added(sql)]).hits.map((h) => h.rule).filter((r) => r !== 'no-lock-timeout'), where).toEqual([rule])
        expect(policies(sql).label, where).toBe(policies(stmt).label)
        expect(policies(sql).status, where).toBe('pass')
      }
    })
  }

  it('grants, new policies and SECURITY DEFINER in a DO block are permission changes', () => {
    for (const s of ['grant select on public.notes to anon;', 'create policy p on notes for select using (true);', 'alter function public.count_notes() security definer;']) {
      expect(policies(inDo(s)).label).toBe('Policies: nothing else reads what changed')
      expect(policies(inDo(`execute '${s.slice(0, -1)}';`)).label).toBe('Policies: nothing else reads what changed')
    }
  })

  it('many policies, each made only if it is missing: all of them are named, and the text says so', () => {
    const one = (t: string, cmd: string) => `
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = '${t}' AND policyname = '${t} ${cmd}') THEN
      CREATE POLICY "${t} ${cmd}" ON "public"."${t}" AS PERMISSIVE FOR ${cmd} TO authenticated
        USING ((owner_id = ( SELECT auth.uid() AS uid)));
    END IF;`
    const tables = ['boats', 'harbours', 'sailors']
    const sql = `BEGIN;\nSET LOCAL lock_timeout = '5s';\n\nDO $record$\nBEGIN\n${tables.map((t) => `  IF to_regclass('public.${t}') IS NOT NULL THEN${one(t, 'SELECT')}${one(t, 'DELETE')}\n  END IF;`).join('\n')}\nEND\n$record$;\n\nCOMMIT;`
    const review = privilegeReview([added(sql)])
    expect(review.changes.map((c) => `${c.kind} ${c.object}`)).toEqual(tables.flatMap((t) => [`policy ${t}`, `policy ${t}`]))
    expect(review.created).toEqual({ policies: 6, ifMissing: 6 })
    const item = blastRadiusItem([added(sql)], { refs: [{ table: 'crews', name: 'crew reads', refs: ['boats'] }], scannedAt: SCAN.scannedAt }, NOW)
    expect(item).toMatchObject({ status: 'fail', label: 'Policies: 1 other table read what changed' })
    expect(item.detail).toContain('Its 6 new policies are created only if no policy of that name exists.')
  })

  it('"only if missing" needs a test for that policy\'s own name, and nothing beside it', () => {
    const made = (cond: string) => privilegeReview([added(inDo(`if ${cond} then create policy p1 on notes using (true); end if;`))]).created.ifMissing
    expect(made("not exists (select 1 from pg_policies where policyname = 'p1')")).toBe(1)
    expect(made("not exists (select 1 from pg_policies where policyname = 'p2')")).toBe(0)
    expect(made("not exists (select 1 from pg_policies where policyname = 'p1') or true")).toBe(0)
    expect(made("exists (select 1 from pg_policies where policyname = 'p1')")).toBe(0)
  })
})

describe('a function body does not run when the file only makes the function', () => {
  it('stays unread, also when a DO block creates the function', () => {
    const fn = (tag: string) => `create or replace function f() returns void language plpgsql as ${tag}\nbegin\n  revoke select on notes from anon;\n  execute 'drop table notes';\nend ${tag}`
    expect(texts(`${fn('$fn$')};`)).toEqual(['create or replace function f() returns void language plpgsql as $body$'])
    expect(migrationSafetyHits([added(inDo(`${fn('$fn$')};`))]).hits).toEqual([])
    expect(migrationSafetyHits([added(inDo(`execute $x$${fn('$fn$')}$x$;`))]).hits).toEqual([])
  })
})

describe('a function the same file makes and calls: its body is read at the call, like a DO block', () => {
  const make = (body: string, name = 'tidy()', language = 'plpgsql') => `create or replace function ${name} returns void language ${language} as $fn$\n${body}\n$fn$;\n`
  const TIDY = make('begin\n  drop policy p on notes;\nend;')
  const rules = (sql: string) => migrationSafetyHits([added(sql)]).hits.map((h) => h.rule)

  it('however the file calls it', () => {
    for (const call of [
      'select tidy();', 'select public.tidy();', 'call tidy();', 'create table z as select tidy();', 'create materialized view z as select tidy();',
      'alter table notes add column a int default tidy();', 'insert into boats values (tidy());',
      inDo('perform tidy();'), inDo("execute 'select tidy()';"), inDo("execute 'select $1' using tidy();"), inDo('if tidy() then null; end if;'),
      inDo('if x then null; elsif tidy() then null; end if;'), inDo('case tidy() when 1 then null; end case;'), inDo('while tidy() loop null; end loop;'),
      inDo('for r in select tidy() loop null; end loop;'), inDo('return tidy();'), 'do $$ declare a int := tidy(); begin null; end $$;',
      `${make('begin perform tidy(); end;', 'outer_one()')}select outer_one();`,
      `create function outer_two() returns void language sql begin atomic select tidy(); end; select outer_two();`,
    ]) expect(rules(TIDY + call).filter((r) => r !== 'no-lock-timeout'), call).toEqual(['drop-policy'])
    expect(rules(`${make('drop policy p on notes;', 'tidy()', 'sql')}select tidy();`)).toEqual(['drop-policy'])
    expect(migrationSafetyHits([added(`${TIDY}select tidy();`)]).hits[0]).toMatchObject({ line: 3, text: 'drop policy p on notes' })
    expect(privilegeReview([added(`${TIDY}select tidy();`)]).changes.map((c) => `${c.kind} ${c.object}`)).toEqual(['function tidy()', 'policy notes'])
  })

  it('a statement that only names it runs nothing', () => {
    for (const other of [
      '', 'grant execute on function tidy() to service_role;', 'comment on function tidy() is \'x\';', 'drop function tidy();', 'create view v as select tidy();',
      'create policy q on boats using (tidy());', 'create table z (a int default tidy());', 'alter table boats alter column a set default tidy();',
      'create trigger t after insert on boats for each row execute function tidy();', "select 'tidy()';", 'select other.tidy();',
    ]) expect(rules(TIDY.replace('tidy()', 'app.tidy()') + other).filter((r) => r !== 'no-lock-timeout'), other).toEqual([])
    expect(rules(`select tidy();\n${TIDY}`)).toEqual([])
  })

  it('the version that is live at the call counts; under a condition, both', () => {
    const empty = make('begin null; end;')
    expect(rules(`${TIDY}${empty}select tidy();`)).toEqual([])
    expect(rules(`${empty}${TIDY}select tidy();`)).toEqual(['drop-policy'])
    expect(rules(`${TIDY}${inDo(`if x then execute $q$${empty}$q$; end if;`)}select tidy();`)).toEqual(['drop-policy'])
    expect(rules(`${TIDY}${make('begin null; end;', 'tidy(a int)')}select tidy();`)).toEqual(['drop-policy'])
  })

  it('a trigger\'s function: when the file writes to its table further down', () => {
    const trigger = `${TIDY}create trigger t after insert or update of a on public.boats for each row execute function tidy();\n`
    for (const write of ['insert into boats values (1);', 'update only public.boats set a = 1;', 'delete from boats;', 'truncate table crews, boats;', inDo('update boats set a = 1;'), 'with x as (delete from boats returning *) select * from x;']) expect(rules(trigger + write), write).toEqual(['drop-policy'])
    for (const other of ['insert into crews values (1);', 'select * from boats for update;', 'update backup.boats set a = 1;']) expect(rules(trigger + other), other).toEqual([])
    expect(rules(`insert into boats values (1);\n${trigger}`)).toEqual([])
    expect(rules(`${TIDY}create event trigger t on ddl_command_end execute function tidy();\ncreate table z (a int);`)).toEqual(['drop-policy'])
  })

  it('an argument the file writes out is known in the body; any other is not', () => {
    const drop = make("begin execute format('drop table %I', p_name); end;", "tidy(p_name text, p_note text default 'x')")
    const names = (call: string) => texts(drop + call).filter((s) => s.startsWith('drop table'))
    expect(names("select tidy('boats');")).toEqual(['drop table boats'])
    expect(names("select tidy(p_note => 'y', p_name => 'boats'::text);")).toEqual(['drop table boats'])
    expect(names("do $$ declare t text; begin foreach t in array array['boats', 'crews'] loop perform tidy(t); end loop; end $$;")).toEqual(['drop table boats', 'drop table crews'])
    expect(names('select tidy(relname) from pg_class;')).toEqual([`drop table ${UNKNOWN_NAME}`])
    expect(names('select tidy();')).toEqual([`drop table ${UNKNOWN_NAME}`])
    expect(migrations(`${drop}select tidy(relname) from pg_class;`)).toMatchObject({ status: 'not_checked', hits: [{ rule: 'drop-table', line: 2 }] })
    expect(rules(`${make('begin execute p_sql; end;', 'run(p_sql text)')}select run('drop table boats');`)).toEqual(['drop-table'])
  })

  it('a body that cannot be read is Not checked, with what to look at', () => {
    for (const fn of ["create function tidy() returns void language plpython3u as $$ plpy.execute('drop table notes') $$;", "create function tidy() returns int language c as 'lib', 'tidy';", 'create function tidy() returns int language plpgsql as $$ begin /* $$;']) {
      expect(migrations(fn).status, fn).toBe('pass')
      const item = migrations(`${fn}\nselect tidy();`)
      expect(item, fn).toMatchObject({ status: 'not_checked', hits: [{ rule: 'built-sql', line: 2, text: 'select tidy()' }] })
      expect(item.detail, fn).toContain("Mushi Mushi can't read what that function does")
      expect(policies(`${fn}\nselect tidy();`).detail, fn).toContain("Read the function's body. It is select tidy()")
    }
    // A text the block runs, made by a function of this file: other texts in the block do not stand for it.
    const built = `${make("begin return 'x'; end;", 'words()')}do $$ begin perform note('grant select on boats to anon'); execute words(); end $$;`
    expect(migrations(built)).toMatchObject({ status: 'not_checked', hits: [{ rule: 'built-sql' }] })
  })

  it('a waiver above the call, above the function or in the body works; a call in a condition excuses nothing after it', () => {
    const why = '-- mushi:allow drop-policy made again by hand\n'
    expect(migrations(`${TIDY}${why}select tidy();`).status).toBe('pass')
    expect(migrations(`${why}${TIDY}select tidy();`).status).toBe('pass')
    expect(migrations(`${make(`begin\n${why}drop policy p on notes; end;`)}select tidy();`).status).toBe('pass')
    const table = make('begin create table notes (id int); end;')
    expect(migrations(`${table}select tidy(); revoke select on notes from anon;`).status).toBe('pass')
    expect(migrations(`${table}${inDo('if x then perform tidy(); end if;')} revoke select on notes from anon;`).status).toBe('fail')
  })

  it('counts when the call or the function is part of the change, and a circle of calls ends', () => {
    const head = `${TIDY}select 1;\nselect tidy();`
    const at = (line: number) => migrationSafetyHits([{ filename: NAME, status: 'modified', head, changes: 1, patch: `@@ -${line},0 +${line},1 @@\n+${head.split('\n')[line - 1]}` }]).hits.map((h) => h.rule)
    expect(at(7)).toEqual(['drop-policy'])
    expect(at(3)).toEqual(['drop-policy'])
    expect(at(6)).toEqual([])
    expect(rules(`${make('begin perform b(); end;', 'a()')}${make('begin perform a(); drop table notes; end;', 'b()')}select a();`)).toEqual(['drop-table'])
    const wide = Array.from({ length: 40 }, (_, i) => make(`begin perform f${i + 1}(); perform f${i + 1}(); end;`, `f${i}()`)).join('')
    const start = performance.now()
    expect(readSql(added(`${make('begin null; end;', 'f40()')}${wide}select f0();`)).whole).toBe(false)
    expect(performance.now() - start).toBeLessThan(4000)
  })
})

describe('EXECUTE with a name built at run time', () => {
  it('a list written in the block gives its names: FOREACH, a variable, unnest, concatenation', () => {
    const drop = (loop: string, name: string, declare = '') => texts(`do $$\ndeclare\n  t text;\n  ${declare}\nbegin\n  for${loop} loop\n    execute ${name};\n  end loop;\nend $$;`)
    const want = ['drop table public.boats', 'drop table public.crews']
    expect(drop("each t in array array['boats', 'crews']", "format('drop table public.%I', t)")).toEqual(want)
    expect(drop('each t in array tables', "format('drop table %I.%I', 'public', t)", "tables text[] := array['boats', 'crews'];")).toEqual(want)
    expect(drop('each t in array tables', "'drop table public.' || quote_ident(t)", "tables constant text[] default '{boats,crews}'::text[];")).toEqual(want)
    expect(drop(" t in select unnest(array['boats', 'crews'])", "format('drop table %2$s.%1$I', t, 'public')")).toEqual(want)
    expect(drop("each t in array array[to_regclass('public.boats'), to_regclass('public.crews')]", "format('drop table %s', t)")).toEqual(want)
  })

  it('the names then get the answer of the plain statement', () => {
    const sql = "do $$ declare t text; begin foreach t in array array['boats','crews'] loop execute format('revoke all on public.%I from anon', t); end loop; end $$;"
    expect(privilegeReview([added(sql)])).toMatchObject({ changes: [{ kind: 'revoke', object: 'boats' }, { kind: 'revoke', object: 'crews' }], unknown: [] })
    const item = migrations(sql)
    expect(item).toMatchObject({ status: 'fail', label: 'Migrations: 1 risky statement' })
    expect(item.hits![0]!.text).toBe('revoke all on public.boats from anon (and 1 more from this line)')
  })

  const blind = (stmt: string) => `do $$ declare t text; begin for t in select tablename from pg_tables loop execute format('${stmt}', t); end loop; end $$;`

  it('Not checked when it can open or take away access', () => {
    for (const s of [
      'drop policy if exists p on public.%I', 'drop table %I', 'revoke select on %I from anon', 'alter policy p on %I using (true)',
      'alter table %I disable row level security', 'alter table %I no force row level security',
      'grant select on %I to anon', 'grant select on %I to authenticated', 'grant all on public.%I to public', 'grant select on %I to service_role, anon',
      'create policy p on %I for select using (true)', 'create policy p on %I to authenticated using (true)', 'create policy p on %I to service_role, anon using (true)',
      'alter function %s security definer', 'alter function %s security definer set search_path = public', 'create function %I() returns int language sql security definer as $x$ select 1 $x$',
      'drop %s', 'alter table notes %s',
      'grant usage on schema %I to anon', 'grant usage on sequence %I to authenticated', 'grant select on all tables in schema %I to anon', 'grant %I to authenticated', 'alter role %I bypassrls',
      'alter default privileges in schema %I grant select on tables to anon',
    ]) {
      const item = policies(blind(s))
      expect(item.status, s).toBe('not_checked')
      expect(item.label, s).toBe('Policies: 1 statement not checked')
    }
  })

  it('a note only for the service role alone, row level security turned on, or a search_path', () => {
    for (const s of ['grant all on %I to service_role', 'create policy p on %I for all to service_role using (true) with check (true)', 'alter table %I enable row level security', 'alter table %I enable row level security, force row level security', 'alter function %s set search_path = public, pg_temp']) {
      const item = policies(blind(s))
      expect(item, s).toMatchObject({ status: 'pass', label: 'Policies: nothing an existing policy reads' })
      expect(item.detail, s).toContain('only when it runs')
      expect(migrations(blind(s)).status, s).toBe('pass')
    }
  })

  it('the Migrations item says Not checked too, never "nothing risky", and the waiver works in the block', () => {
    const item = migrations(blind('drop table %I'))
    expect(item).toMatchObject({ status: 'not_checked', label: 'Migrations: 1 statement not checked' })
    expect(item.detail).toContain('-- mushi:allow drop-table <why>')
    const waived = "do $$ declare t text; begin for t in select tablename from pg_tables loop\n  -- mushi:allow drop-table scratch tables of the import only\n  execute format('drop table %I', t);\nend loop; end $$;"
    expect(migrations(waived).status).toBe('pass')
    expect(migrations(`-- mushi:allow drop-table scratch tables of the import only\n${blind('drop table %I')}`).status).toBe('pass')
    expect(migrationSafetyHits([added(inDo('-- mushi:allow drop-table\n  drop table notes;\n  drop table boats;'))]).hits.map((h) => h.rule)).toEqual(['bare-waiver', 'drop-table', 'drop-table'])
  })

  it('no guessing: a variable with two values, or one from a query, is not known', () => {
    const run = (body: string) => texts(`do $$ declare t text := 'boats'; begin ${body} execute format('drop table %I', t); end $$;`).filter((s) => s.startsWith('drop'))
    expect(run('')).toEqual(['drop table boats'])
    expect(run("if now() > '2026-01-01' then t := 'crews'; end if;")).toEqual([`drop table ${UNKNOWN_NAME}`])
    expect(run('select relname into t from pg_class limit 1;')).toEqual([`drop table ${UNKNOWN_NAME}`])
  })

  it('an unknown object is never "created here", and excuses nothing', () => {
    const sql = "do $$ declare t text; begin select x into t from y; execute format('create table %I (id int)', t); execute format('drop table %I', t); end $$;"
    expect(migrations(sql).status).toBe('not_checked')
    expect(policies(sql).status).toBe('not_checked')
  })

  it('a query that writes the statement: its text stands in the block; with no text at all it is Not checked', () => {
    const shown = "do $$ declare r record; begin for r in select format('drop policy %I on %I.%I', policyname, schemaname, tablename) as cmd from pg_policies loop execute r.cmd; end loop; end $$;"
    expect(migrations(shown).hits!.map((h) => h.rule)).toEqual(['drop-policy'])
    const hidden = 'do $$ declare c text; begin select cmd into c from todo limit 1; execute c; end $$;'
    expect(migrations(hidden)).toMatchObject({ status: 'not_checked', hits: [{ rule: 'built-sql' }] })
    expect(policies(hidden).status).toBe('not_checked')
  })

  it('a function changed from its own live text is that function, and nothing more', () => {
    const patch = (to: string) => `do $$ declare d text := pg_get_functiondef('public.count_boats(int)'::regprocedure); begin d := replace(d, 'limit 5', '${to}'); execute d; end $$;`
    expect(texts(patch('limit 9')).filter((s) => s.startsWith('create'))).toEqual(["create or replace function public.count_boats(int) as ''"])
    expect(migrations(patch('limit 9')).status).toBe('pass')
    expect(texts(patch('security definer')).some((s) => s.includes('count_boats(int) security definer'))).toBe(true)
  })

  it('functions a query picks: the text says to compare them, and shows the line as written', () => {
    const item = policies("do $$ declare r record; d text; begin for r in select oid from pg_proc loop d := pg_get_functiondef(r.oid); d := replace(d, 'limit 5', 'limit 9'); execute d; end loop; end $$;")
    expect(item).toMatchObject({ status: 'not_checked', label: 'Policies: 1 statement not checked' })
    expect(item.detail).toContain('Compare those functions before and after. It is execute d')
  })

  it('what is put into that text has to be written in the block', () => {
    const patch = (declare: string, body: string) => migrations(`do $$ declare d text := pg_get_functiondef('public.count_boats(int)'::regprocedure); a text; b text; ${declare} begin ${body} execute d; end $$;`).status
    expect(patch('', "a := 'x'; b := 'y'; d := replace(d, a, b); a := 'v'; b := 'w' || a; d := replace(d, a, b);")).toBe('pass')
    expect(patch("p text[]; ps text[] := array[['a', 'b'], ['c', 'd']];", 'foreach p slice 1 in array ps loop d := replace(d, p[1], p[2]); end loop;')).toBe('pass')
    expect(patch('r record;', "for r in select * from (values ('a', 'b')) as v(o, n) loop d := replace(d, r.o, r.n); end loop;")).toBe('pass')
    expect(patch('', 'select body into b from snippets limit 1; d := replace(d, a, b);')).toBe('not_checked')
    const outside = "do $$ declare d text := pg_get_functiondef('public.count_boats(int)'::regprocedure); b text; begin select body into b from snippets; d := replace(d, 'a', b); execute d; end $$;"
    for (const item of [migrations(outside), policies(outside)]) expect(item.detail).toContain("the new text isn't in this file. Compare the function before and after.")
    expect(patch('r record;', 'for r in select o, n from snippets loop d := replace(d, r.o, r.n); end loop;')).toBe('not_checked')
  })
})

describe('a function changed by a helper of the same file', () => {
  const helper = "create function pg_temp.patch(p_fn regprocedure, p_old text, p_new text) returns void language plpgsql as $fn$ declare d text; begin d := pg_get_functiondef(p_fn); execute replace(d, p_old, p_new); end $fn$;\n"
  const patch = (to: string) => `${helper}select pg_temp.patch('public.count_boats(int)'::regprocedure, 'limit 5', ${to});\n`

  it('is read with the text the call writes out', () => {
    expect(migrations(patch("'limit 9'")).status).toBe('pass')
    expect(privilegeReview([added(patch("'limit 9'"))]).changes.map((c) => c.object)).toEqual(['count_boats()'])
    expect(texts(patch("'security definer'")).some((s) => s.includes('count_boats(int) security definer'))).toBe(true)
    expect(migrations(patch('(select body from snippets)')).detail).toContain('Compare the function before and after.')
  })

  it('and called after that: Not checked only when a text put in says who may do what, or takes something away', () => {
    expect(migrations(`${patch("'limit 9'")}select count_boats(1);`).status).toBe('pass')
    expect(migrations(`${patch("'drop table boats; limit 5'")}select count_boats(1);`)).toMatchObject({ status: 'not_checked', hits: [{ rule: 'built-sql', text: 'select count_boats(1)' }] })
  })
})

describe('a create that may not run excuses nothing outside its own condition', () => {
  const MAKE = 'create table notes (id int);'
  const TAKE = ' revoke select on notes from anon;'
  const refs = { refs: [{ table: 'boats', name: 'crew', refs: ['notes'] }], scannedAt: SCAN.scannedAt }
  const both = (sql: string) => [blastRadiusItem([added(sql)], refs, NOW).status, migrations(sql).status]

  it('always run, also in a DO block: what follows is about a new table', () => {
    expect(both(MAKE + TAKE)).toEqual(['pass', 'pass'])
    expect(both(inDo(MAKE) + TAKE)).toEqual(['pass', 'pass'])
    expect(both(inDo(`if x then ${MAKE}${TAKE} end if;`))).toEqual(['pass', 'pass'])
  })

  it('under IF, ELSE, WHEN, a query loop, an exception handler or after RETURN: a change of a table that may exist', () => {
    for (const body of [
      `if to_regclass('public.notes') is null then ${MAKE} end if;`,
      `if x then null; else ${MAKE} end if;`,
      `if x then null; elsif y then ${MAKE} end if;`,
      `case x when 1 then ${MAKE} else null; end case;`,
      `for i in select 1 from boats loop ${MAKE} end loop;`,
      `begin perform 1; exception when others then ${MAKE} end;`,
      `begin ${MAKE} exception when duplicate_table then null; end;`,
      `if x then return; end if; ${MAKE}`,
    ]) expect(both(inDo(body) + TAKE), body).toEqual(['fail', 'fail'])
    // The other branch of the same IF is another condition.
    expect(both(inDo(`if x then ${MAKE} else ${TAKE} end if;`))).toEqual(['fail', 'fail'])
  })

  it('a dropped policy counts as made again only by a create that follows and always runs', () => {
    const drop = 'drop policy p on notes;'
    const make = 'create policy p on notes using (true);'
    expect(migrations(`${drop} ${make}`).status).toBe('pass')
    expect(migrations(`${drop} ${inDo(make)}`).status).toBe('pass')
    expect(migrations(`${drop} ${inDo(`if not exists (select 1 from pg_policies where policyname = 'p') then ${make} end if;`)}`).status).toBe('pass')
    expect(migrations(`${drop} ${inDo(`if x then ${make} end if;`)}`).status).toBe('fail')
    expect(migrations(`${make} ${drop}`).status).toBe('fail')
  })
})

describe('strings, comments and names', () => {
  it('a ";" or a keyword in a string, a comment or a quoted name starts nothing', () => {
    expect(texts("comment on table notes is 'a; drop table notes; b';")).toEqual(["comment on table notes is ''"])
    expect(texts("select E'it\\'s; drop table a;' , 'x''; drop table b;';")).toEqual(["select '' , ''"])
    expect(texts('/* one /* two; */ drop table a; */ select 1; -- drop table b;')).toEqual(['select 1'])
    expect(texts('create policy "Owner\'s; rows" on notes using (true); drop table boats;')).toEqual(['create policy "owner\'s; rows" on notes using (true)', 'drop table boats'])
    expect(texts('select $a$ x $b$ ; drop table a; $b$ $a$; drop table boats;')).toEqual(['select $body$', 'drop table boats'])
  })

  it('a quoted table name is read whole', () => {
    expect(privilegeReview([added('drop policy p on public."order-items";')]).changes.map((c) => c.object)).toEqual(['order-items'])
  })

  it('COPY data is not SQL', () => {
    expect(texts("copy notes (a) from stdin;\nit's; drop table a;\n\\.\ndrop table boats;")).toEqual(['copy notes (a) from stdin', 'drop table boats'])
  })
})

describe('Policies: the other shapes', () => {
  it('materialized views, procedures, every name of a drop, every action of an ALTER TABLE, all functions', () => {
    const change = (sql: string) => privilegeReview([added(sql)]).changes.map((c) => `${c.kind} ${c.object}`)
    expect(change('drop materialized view if exists public.totals;')).toEqual(['view totals'])
    expect(change('create or replace procedure public.tidy(a int) language sql as $$ select 1 $$;')).toEqual(['function tidy()'])
    expect(change('drop table a, public.b cascade;')).toEqual(['table a', 'table b'])
    expect(change('drop function f(int, text), g();')).toEqual(['function f()', 'function g()'])
    expect(change('alter table notes add column a int, disable row level security, drop column b;')).toEqual(['rls notes', 'column notes'])
    expect(change('grant execute on all functions in schema public to anon;')).toEqual(['grant *()'])
    const refs = [{ table: 'notes', name: 'members', refs: ['is_member()'] }, { table: 'boats', name: 'crew', refs: ['crews'] }]
    expect(blastRadiusItem([added('revoke execute on all functions in schema public from anon;')], { refs, scannedAt: SCAN.scannedAt }, NOW).evidence).toMatchObject({ dependents: [{ table: 'notes' }], total: 1 })
  })

  it('what later objects get is a permission change no existing policy reads', () => {
    expect(policies('alter default privileges in schema public grant select on tables to anon;')).toMatchObject({ status: 'pass', label: 'Policies: nothing an existing policy reads' })
  })

  it('a grant on a schema, a sequence, a role or another schema is said, never "no permission change"', () => {
    for (const s of ['grant usage on schema api to anon;', 'revoke all on all tables in schema backup from anon;', 'grant usage on sequence notes_id_seq to anon;', 'grant all on schema api to authenticated;', 'grant app_owner to worker;', "alter role authenticated set statement_timeout = '8s';", 'create role worker nobypassrls nosuperuser;']) {
      const item = policies(s)
      expect(item, s).toMatchObject({ status: 'pass', label: 'Policies: nothing an existing policy reads' })
      expect(item.detail, s).toContain('look at it yourself')
    }
    expect(policies('create index i on notes (a);').status).toBe('not_needed')
  })

  it('one that opens data whatever the policies say is Not checked: a role past the policies, a role for visitors, more than USAGE', () => {
    for (const s of [
      'alter role worker bypassrls;', 'create role worker with login superuser;', 'grant app_owner to anon;', 'grant app_owner to authenticated with admin option;', 'grant app_owner to worker, authenticated;',
      'create role worker role anon;', 'alter group app_owner add user authenticated;',
      'grant all on schema api to anon;', 'grant create on schema public to public;', 'grant usage, create on schema api to authenticated, anon;', 'grant usage, select on sequence notes_id_seq to anon;', 'grant all on all sequences in schema public to anon, authenticated;',
    ]) {
      for (const sql of [s, inDo(s), inDo(`execute '${s.slice(0, -1)}';`)]) {
        const item = policies(sql)
        expect(item, sql).toMatchObject({ status: 'not_checked', label: 'Policies: 1 statement not checked' })
        expect(item.detail, sql).toContain(s.slice(0, -1))
      }
    }
    expect(policies('grant app_owner to service_role;').status).toBe('pass')
  })

  it('a change of only the USING line, or of only a line taken out, is a change of that policy', () => {
    const review = (patch: string) => privilegeReview([{ filename: NAME, status: 'modified', patch }]).changes.map((c) => c.object)
    expect(review('@@ -1,3 +1,3 @@\n create policy p on public.notes for select\n-  using (owner_id = auth.uid());\n+  using (true);')).toEqual(['notes'])
    expect(review('@@ -1,4 +1,3 @@\n create policy p on public.notes for select\n-  to authenticated\n   using (true);\n select 1;')).toEqual(['notes'])
    expect(review('@@ -1,3 +1,2 @@\n-drop policy q on boats;\n create policy p on public.notes for select using (true);\n select 1;')).toEqual([])
  })
})

describe('not all read', () => {
  const none = { state: 'none' as const, why: 'unused' }
  const check = (files: Array<SqlFile & { head: string | null }>, setupUrl?: string) =>
    evaluatePrCheck({ files, filesComplete: true, screens: none, policy: { ...QUALITY_POLICY_DEFAULTS, prCheckMode: 'block' }, policyScan: { scan: SCAN, ...(setupUrl ? { setupUrl } : {}) }, now: NOW })
  const item = (r: ReturnType<typeof check>, id: string) => r.checks.find((c) => c.id === id)!

  it('counts the diff against GitHub\'s own number of lines', () => {
    expect(diffIsWhole({ patch: null })).toBe(false)
    expect(diffIsWhole({ patch: null, status: 'removed' })).toBe(true)
    expect(diffIsWhole({ patch: null, status: 'renamed', changes: 0 })).toBe(true)
    expect(diffIsWhole({ patch: '@@ -1 +1 @@\n--- an old comment\n+++ a new one', changes: 2 })).toBe(true)
    expect(diffIsWhole({ patch: '@@ -0,0 +1,3 @@\n+a', changes: 3 })).toBe(false)
  })

  it('a missing or short diff, an open string, comment or block, another language: never "nothing"', () => {
    const files: SqlFile[] = [
      { filename: NAME, status: 'added', patch: null, changes: 5000 },
      { ...added('select 1;'), changes: 5000 },
      added("select 'open;\ndrop table a;"),
      added('select 1; /* open'),
      added('do $$ begin drop table a;'),
      added('do $$ begin if a drop table b; end $$;'),
      added('do language plpython3u $$ plpy.execute("drop table a") $$;'),
    ]
    for (const f of files) {
      expect(blastRadiusItem([f], SCAN, NOW), f.patch ?? 'no diff').toMatchObject({ status: 'not_checked', label: 'Policies: 1 SQL file not all read' })
      const m = migrationSafetyItem([f])
      // A risky statement found before the end holds, and the text still names the file.
      expect(['not_checked', 'fail'], f.patch ?? 'no diff').toContain(m.status)
      expect(m.status === 'fail' ? m.detail : m.label, f.patch ?? 'no diff').toMatch(m.status === 'fail' ? /could not read/ : /not all read/)
    }
  })

  it('a hold still says which file was not read', () => {
    const r = migrationSafetyItem([added('drop table boats;'), { filename: NAME.replace('example', 'other'), status: 'added', patch: null }])
    expect(r.status).toBe('fail')
    expect(r.detail).toContain('_other/migration.sql')
  })

  it('it waits for a person: a missing Security scan does not turn it into a setup step', () => {
    const file = { filename: NAME, status: 'modified', patch: null, head: null, changes: 10 }
    const r = check([file], 'https://mushi.example/security?project=p1')
    expect(item(r, 'policies')).toMatchObject({ status: 'not_checked', label: 'Policies: 1 SQL file not all read' })
    expect(item(r, 'policies').advisory).toBeUndefined()
    expect(item(r, 'policies')).not.toHaveProperty('gap')
    expect(r.outcome).toBe('not_checked')
  })

  it('Destructive actions: a code file with no whole diff is an advisory "not all read", also on the server', () => {
    for (const filename of ['src/server/run.ts', 'src/Page.tsx']) {
      const r = check([{ filename, status: 'modified', patch: null, head: null, changes: 900 }])
      expect(item(r, 'destructive'), filename).toMatchObject({ status: 'not_checked', advisory: true, label: 'Destructive actions: not all read' })
      expect(r.outcome, filename).toBe('not_checked')
    }
    expect(item(check([{ filename: 'src/server/run.ts', status: 'renamed', patch: null, head: null, changes: 0 }]), 'destructive').status).toBe('pass')
  })

  it('the whole file at the head gives a changed line in a block its place', () => {
    const head = "select 1;\ndo $$\nbegin\n  perform 1;\n  if true then\n    drop table boats;\n  end if;\nend $$;"
    const patch = '@@ -5,3 +5,3 @@\n   if true then\n-    null;\n+    drop table boats;\n   end if;'
    const whole = migrationSafetyHits([{ filename: NAME, status: 'modified', patch, changes: 2, head }])
    expect(whole).toMatchObject({ hits: [{ rule: 'drop-table', line: 6 }], unread: [] })
    // Without it Mushi still sees the statement, and says it did not see all of the file.
    expect(migrationSafetyHits([{ filename: NAME, status: 'modified', patch, changes: 2 }])).toMatchObject({ hits: [{ rule: 'drop-table', line: 6 }], unread: [NAME] })
  })

  it('a text made to take long ends as not all read, quickly', () => {
    const f = added(`do $$ begin ${'loop '.repeat(20_000)} end $$;`)
    const start = performance.now()
    expect(readSql(f).whole).toBe(false)
    expect(performance.now() - start).toBeLessThan(4000)
    expect(texts(`do $$ declare v0 text := 'abc'; ${Array.from({ length: 40 }, (_, i) => `v${i + 1} text := v${i} || v${i};`).join(' ')} begin execute v40; end $$;`)).toHaveLength(1)
  })
})
