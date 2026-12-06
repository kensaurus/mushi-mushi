/**
 * A self-hosted local model call is recorded as the model that ran, at $0
 * (local models P0, migration 20261209300300_local_model_aliases), run on real
 * Postgres (PGlite), twice (it must be idempotent), against a stub of
 * llm_invocations with release 9's columns.
 *
 * Why: a self-hoster who renamed gpt-6-luna to qwen3:8b on their own model
 * server got rows naming gpt-6-luna, priced at its rate or left unpriced and
 * then charged the highest known price by the monthly budget estimate.
 * Without the migration every case below fails: the row keeps the asked id.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { operatorAliases } from '../../supabase/functions/_shared/model-registry.ts'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261209300300_local_model_aliases.sql'), 'utf8')

let db: PGlite

async function insert(row: { used_model: string; key_source?: string | null; provider?: string | null; cost_usd?: number | null; unpriced_reason?: string | null }) {
  const r = await db.query<Record<string, unknown>>(
    `insert into public.llm_invocations (function_name, primary_model, used_model, key_source, provider, cost_usd, unpriced_reason)
     values ('fast-filter', $1, $1, $2, $3, $4, $5) returning used_model, provider, execution, cost_usd::float as cost_usd, price_source, unpriced_reason`,
    [row.used_model, row.key_source ?? 'env', row.provider ?? null, row.cost_usd ?? null, row.unpriced_reason ?? 'no price in force'],
  )
  return r.rows[0]!
}

describe('migration 20261209300300_local_model_aliases on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin;
      create table public.llm_invocations (
        id bigserial primary key, function_name text, primary_model text, used_model text, key_source text,
        cost_usd numeric, price_source text, price_version timestamptz, price_tier text, unpriced_reason text,
        provider text, execution text, run_mode text, host_id uuid, model_digest text
      );
    `)
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
    for (const a of operatorAliases((k) => ({ MUSHI_ALLOW_PRIVATE_LLM_BASE_URL: 'true', MUSHI_OPENAI_MODEL_MAP: 'gpt-6-luna=qwen3:8b', MUSHI_OPENAI_EMBEDDING_MODEL: 'nomic-embed-text' } as Record<string, string>)[k], ['gpt-6-luna', 'text-embedding-3-small', 'claude-haiku-4-5'])) {
      await db.query('insert into public.local_model_aliases (from_model, to_model, local) values ($1, $2, $3)', [a.from_model, a.to_model, a.local])
    }
  })
  afterAll(async () => {
    await db?.close()
  })

  it('records a renamed call on the private server as the served model, local, at $0', async () => {
    expect(await insert({ used_model: 'gpt-6-luna' })).toEqual({ used_model: 'qwen3:8b', provider: 'local', execution: 'selfhost', cost_usd: 0, price_source: 'local', unpriced_reason: null })
    expect(await insert({ used_model: 'text-embedding-3-small' })).toMatchObject({ used_model: 'nomic-embed-text', provider: 'local', cost_usd: 0 })
  })

  it('never touches a BYOK call, a Claude call, a row that names its provider, or an id with no alias', async () => {
    expect(await insert({ used_model: 'gpt-6-luna', key_source: 'byok' })).toMatchObject({ used_model: 'gpt-6-luna', provider: null })
    expect(await insert({ used_model: 'claude-haiku-4-5' })).toMatchObject({ used_model: 'claude-haiku-4-5', provider: null })
    expect(await insert({ used_model: 'gpt-6-luna', provider: 'local', cost_usd: 0 })).toMatchObject({ used_model: 'gpt-6-luna', provider: 'local' })
    expect(await insert({ used_model: 'gpt-6.1-terra' })).toMatchObject({ used_model: 'gpt-6.1-terra', provider: null, unpriced_reason: 'no price in force' })
  })

  it('without the private-server switch records the served id but never as local or $0', async () => {
    await db.exec(`update public.local_model_aliases set local = false`)
    expect(await insert({ used_model: 'gpt-6-luna' })).toMatchObject({ used_model: 'qwen3:8b', provider: null, cost_usd: null, unpriced_reason: 'no price in force' })
    await db.exec(`update public.local_model_aliases set local = true`)
  })

  it('skips BYOK and provider-named rows in the WHEN clause, before the function runs, as the caller', async () => {
    const def = await db.query<{ d: string }>(`select pg_get_triggerdef(oid) as d from pg_trigger where tgname = 'llm_invocations_local_alias'`)
    expect(def.rows[0]!.d).toMatch(/WHEN \(\(\(new\.provider IS NULL\) AND \(new\.key_source IS DISTINCT FROM 'byok'/)
    const fn = await db.query<{ prosecdef: boolean; proconfig: string[] | null }>(`select prosecdef, proconfig from pg_proc where proname = 'llm_invocations_local_alias'`)
    expect(fn.rows[0]).toEqual({ prosecdef: false, proconfig: ['search_path=public, pg_temp'] })
  })

  it('keeps the table closed to clients', async () => {
    const grants = await db.query<{ grantee: string }>(`select grantee from information_schema.role_table_grants where table_name = 'local_model_aliases' and grantee in ('anon','authenticated')`)
    expect(grants.rows).toEqual([])
  })
})

describe('operatorAliases', () => {
  const env = (e: Record<string, string>) => (k: string) => e[k]

  it('mirrors the OpenAI pool rename rule: map first, then the embedding or chat model', () => {
    expect(operatorAliases(env({ MUSHI_OPENAI_MODEL: 'qwen3:8b', MUSHI_OPENAI_MODEL_MAP: 'gpt-6.1-terra=qwen3:32b', MUSHI_ALLOW_PRIVATE_LLM_BASE_URL: 'true' }), ['gpt-6-luna', 'gpt-6.1-terra', 'text-embedding-3-small', 'claude-sonnet-5-5'])).toEqual([
      { from_model: 'gpt-6-luna', to_model: 'qwen3:8b', local: true },
      { from_model: 'gpt-6.1-terra', to_model: 'qwen3:32b', local: true },
    ])
  })

  it('gives nothing on a server with no operator models (the hosted platform)', () => {
    expect(operatorAliases(env({}), ['gpt-6-luna', 'text-embedding-3-small'])).toEqual([])
  })

  it('marks renames on a public host as not local', () => {
    expect(operatorAliases(env({ MUSHI_OPENAI_MODEL: 'meta-llama/llama-4' }), ['gpt-6-luna'])).toEqual([{ from_model: 'gpt-6-luna', to_model: 'meta-llama/llama-4', local: false }])
  })
})
