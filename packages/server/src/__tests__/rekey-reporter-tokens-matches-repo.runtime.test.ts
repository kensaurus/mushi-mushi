/**
 * FILE: packages/server/src/__tests__/rekey-reporter-tokens-matches-repo.runtime.test.ts
 * PURPOSE: MB-119. Migration 20261213100000 re-creates mushi.rekey_reporter_tokens() with the
 *          body migration 20260922000019 holds now (its trigger guards were edited in after
 *          hosted applied it). On a real Postgres (PGlite) the new migration applies, and the
 *          function it leaves is exactly the one in 20260922000019, guards included.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const DIR = resolve(__dirname, '../../supabase/migrations')
const FIX = readFileSync(resolve(DIR, '20261213100000_rekey_reporter_tokens_matches_repo.sql'), 'utf8')
const ORIGINAL = readFileSync(resolve(DIR, '20260922000019_reporter_key_verifier.sql'), 'utf8')

/** The CREATE FUNCTION statement for mushi.rekey_reporter_tokens() in a migration file. */
function rekeyFunction(sql: string): string {
  const start = sql.indexOf('create or replace function mushi.rekey_reporter_tokens()')
  const end = sql.indexOf('\n$$;', start)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  return sql.slice(start, end + 4).replace(/\r\n/g, '\n')
}

let db: PGlite

describe('migration 20261213100000_rekey_reporter_tokens_matches_repo', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec('create role anon; create role authenticated; create schema mushi;')
    await db.exec(FIX)
  })
  afterAll(async () => {
    await db.close()
  })

  it('states the same function 20260922000019 holds now', () => {
    expect(rekeyFunction(FIX)).toBe(rekeyFunction(ORIGINAL))
  })

  it('applies, and the function guards every trigger it disables and enables', async () => {
    const r = await db.query<{ src: string }>(`select prosrc as src from pg_proc where oid = 'mushi.rekey_reporter_tokens()'::regprocedure`)
    const src = r.rows[0]!.src
    expect(src.match(/if exists \(select 1 from pg_trigger/g)?.length).toBe(10)
    expect(src).not.toMatch(/^\s*alter table public\.\w+ (disable|enable) trigger/m)
  })

  it('only the owner runs it', async () => {
    const r = await db.query<{ anon: boolean; auth: boolean }>(
      `select has_function_privilege('anon', 'mushi.rekey_reporter_tokens()', 'execute') as anon,
              has_function_privilege('authenticated', 'mushi.rekey_reporter_tokens()', 'execute') as auth`,
    )
    expect(r.rows[0]).toEqual({ anon: false, auth: false })
  })
})
