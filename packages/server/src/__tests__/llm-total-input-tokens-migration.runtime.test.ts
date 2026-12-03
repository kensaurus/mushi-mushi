/**
 * Runs migration 20261202310100_llm_total_input_tokens on real Postgres
 * (PGlite) against a stub of llm_invocations, twice (it must be idempotent),
 * and checks that the generated total_input_tokens follows the same rule as
 * normalizeTokenUsage + providerForModel in functions/_shared/llm-cost.ts.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { normalizeTokenUsage, providerForModel } from '../../supabase/functions/_shared/llm-cost.ts'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261202310100_llm_total_input_tokens.sql'), 'utf8')

const CASES: Array<{ model: string; input: number | null; read: number | null; write: number | null }> = [
  { model: 'claude-sonnet-5-5', input: 100, read: 900, write: 50 },
  { model: 'Claude-Haiku-5-5', input: 10, read: null, write: 5 },
  { model: ' claude-opus-5-5 ', input: 7, read: 3, write: null },
  { model: 'gpt-6', input: 1_000, read: 768, write: null },
  { model: 'o1-mini', input: 300, read: 256, write: null },
  { model: 'anthropic/claude-sonnet-5-5', input: 1_000, read: 600, write: 300 },
  { model: 'openai/gpt-6', input: 50, read: null, write: null },
  // A vendor-prefixed id is OpenRouter even when it starts like a bare Claude id (providerForModel checks '/' first).
  { model: 'claude-sonnet-5-5/router', input: 900, read: 400, write: 100 },
  { model: 'scribe_v2', input: 0, read: null, write: null },
  { model: 'claude-sonnet-5-5', input: 2_000_000_000, read: 2_000_000_000, write: 2_000_000_000 },
]

let db: PGlite

describe('migration 20261202310100_llm_total_input_tokens on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create table public.llm_invocations (
        id bigserial primary key,
        used_model text not null,
        input_tokens integer,
        output_tokens integer,
        cache_creation_input_tokens integer,
        cache_read_input_tokens integer
      );
      insert into public.llm_invocations (used_model, input_tokens, cache_read_input_tokens) values ('gpt-6', 400, 256);
    `)
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
  }, 60_000)

  afterAll(async () => {
    await db?.close()
  })

  it('fills the column for rows that existed before it', async () => {
    const { rows } = await db.query<{ total_input_tokens: string }>(`select total_input_tokens from public.llm_invocations where id = 1`)
    expect(Number(rows[0].total_input_tokens)).toBe(400)
  })

  it('matches the TypeScript rule on every provider, without overflow', async () => {
    for (const c of CASES) {
      const { rows } = await db.query<{ total_input_tokens: string | null }>(
        `insert into public.llm_invocations (used_model, input_tokens, cache_read_input_tokens, cache_creation_input_tokens)
         values ($1, $2, $3, $4) returning total_input_tokens`,
        [c.model, c.input, c.read, c.write],
      )
      const expected = normalizeTokenUsage(providerForModel(c.model), { inputTokens: c.input, cacheReadTokens: c.read, cacheWriteTokens: c.write }).totalInput
      expect(Number(rows[0].total_input_tokens), c.model).toBe(expected)
    }
  })

  it('is null when the call reported no prompt tokens at all', async () => {
    const { rows } = await db.query<{ total_input_tokens: string | null }>(
      `insert into public.llm_invocations (used_model) values ('claude-sonnet-5-5') returning total_input_tokens`,
    )
    expect(rows[0].total_input_tokens).toBeNull()
  })

  it('cannot be written directly', async () => {
    await expect(db.query(`insert into public.llm_invocations (used_model, total_input_tokens) values ('gpt-6', 5)`)).rejects.toThrow()
  })
})
