/**
 * Runs migration 20261208160000 on PGlite: fix_decisions accepts the release 9
 * evidence 'console_unverified', still refuses unknown values, and the
 * migration is idempotent and a no-op without the table.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261208160000_fix_decisions_console_unverified.sql'), 'utf8')
let db: PGlite
const insert = (evidence: string) =>
  db.exec(`insert into public.fix_decisions (fix_attempt_id, decision, decided_by_kind, actor_evidence) values (gen_random_uuid(), 'rejected', 'external', '${evidence}')`)

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create table public.fix_decisions (
      id uuid primary key default gen_random_uuid(),
      fix_attempt_id uuid not null unique,
      decision text not null,
      decided_by_kind text not null,
      actor_evidence text not null,
      constraint fix_decisions_actor_evidence_check
        check (actor_evidence in ('console_session', 'console_automation', 'github_login', 'github_bot', 'mushi_app', 'fold_listing', 'none'))
    );`)
})
afterAll(async () => db.close())

describe('migration 20261208160000', () => {
  it('before: console_unverified is refused', async () => {
    await expect(insert('console_unverified')).rejects.toThrow(/actor_evidence_check/)
  })

  it('after: console_unverified is accepted, an unknown value still refused, and a second run changes nothing', async () => {
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
    await expect(insert('console_unverified')).resolves.toBeDefined()
    await expect(insert('console_session')).resolves.toBeDefined()
    await expect(insert('a_person_probably')).rejects.toThrow(/actor_evidence_check/)
  })

  it('does nothing on a database without the table', async () => {
    const empty = new PGlite()
    await expect(empty.exec(MIGRATION)).resolves.toBeDefined()
    await empty.close()
  })
})
