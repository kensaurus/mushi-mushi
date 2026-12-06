/**
 * Runs migration 20261208130000 (the 2026-12-06 sieve correction of
 * fix_decisions, ADR 0124) on PGlite: 104 rows written as a person's
 * rejections become 20 folded, 1 superseded and 83 rejected, none by a
 * person; it is idempotent, and it never touches a row another path already
 * changed or a row it does not name.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261208130000_fix_decisions_sieve_correction.sql'), 'utf8')
const idsOf = (name: string): string[] => {
  const block = new RegExp(`${name} uuid\\[\\] := array\\[([\\s\\S]*?)\\]::uuid\\[\\]`).exec(MIGRATION)?.[1] ?? ''
  return [...block.matchAll(/'([0-9a-f-]{36})'/g)].map((m) => m[1]!)
}
const FOLDED = idsOf('v_folded')
const CONSOLE = idsOf('v_console_rejected')
const SUPERSEDED = idsOf('v_superseded')
const GITHUB = idsOf('v_github_agent')
const OTHER = '99999999-9999-4999-8999-999999999999'

let db: PGlite
const counts = async () =>
  (await db.query<{ decision: string; kind: string; evidence: string; n: number }>(
    `select decision, decided_by_kind kind, actor_evidence evidence, count(*)::int n from public.fix_decisions group by 1, 2, 3 order by 1, 2, 3`,
  )).rows

beforeAll(async () => {
  db = new PGlite()
  // fix_decisions as migration 20261207100000 creates it (checks kept; foreign keys left out).
  await db.exec(`
    create table public.fix_decisions (
      id uuid primary key default gen_random_uuid(),
      fix_attempt_id uuid not null unique,
      decision text not null check (decision in ('merged', 'folded', 'rejected', 'superseded', 'closed_by_policy')),
      decided_by_kind text not null check (decided_by_kind in ('person', 'fold_agent', 'mushi_policy', 'external')),
      actor_evidence text not null check (actor_evidence in ('console_session', 'console_automation', 'github_login', 'github_bot', 'mushi_app', 'fold_listing', 'none')),
      source text not null,
      updated_at timestamptz not null default now()
    );`)
  const rows = [
    ...[...FOLDED, ...CONSOLE, ...SUPERSEDED].map((id) => `('${id}', 'rejected', 'person', 'console_session', 'console')`),
    ...GITHUB.map((id) => `('${id}', 'rejected', 'person', 'github_login', 'webhook')`),
    // A person's real close on another PR: never named, never touched.
    `('${OTHER}', 'rejected', 'person', 'console_session', 'console')`,
  ]
  await db.exec(`insert into public.fix_decisions (fix_attempt_id, decision, decided_by_kind, actor_evidence, source) values ${rows.join(', ')};`)
})
afterAll(async () => db.close())

describe('migration 20261208130000', () => {
  it('names 104 attempts in its classes: 20 folded, 65 console, 1 superseded, 18 GitHub', () => {
    expect([FOLDED.length, CONSOLE.length, SUPERSEDED.length, GITHUB.length]).toEqual([20, 65, 1, 18])
    expect(new Set([...FOLDED, ...CONSOLE, ...SUPERSEDED, ...GITHUB]).size).toBe(104)
  })

  it('before: 105 rejections by a person (104 from the sieve and one real one)', async () => {
    expect(await counts()).toEqual([{ decision: 'rejected', kind: 'person', evidence: 'console_session', n: 87 }, { decision: 'rejected', kind: 'person', evidence: 'github_login', n: 18 }])
  })

  it('after: 20 folded, 1 superseded, 83 rejected by agents; only the unnamed real close is still a person', async () => {
    // A fold that shipped first was already upgraded by the release scan: the migration leaves it alone.
    await db.exec(`update public.fix_decisions set decided_by_kind = 'fold_agent', decision = 'folded', actor_evidence = 'fold_listing' where fix_attempt_id = '${CONSOLE[0]}'`)
    await db.exec(MIGRATION)
    expect(await counts()).toEqual([
      { decision: 'folded', kind: 'fold_agent', evidence: 'fold_listing', n: 21 },
      { decision: 'rejected', kind: 'external', evidence: 'console_automation', n: 64 },
      { decision: 'rejected', kind: 'external', evidence: 'github_login', n: 18 },
      { decision: 'rejected', kind: 'person', evidence: 'console_session', n: 1 },
      { decision: 'superseded', kind: 'external', evidence: 'console_automation', n: 1 },
    ])
    const other = await db.query<{ decided_by_kind: string }>(`select decided_by_kind from public.fix_decisions where fix_attempt_id = '${OTHER}'`)
    expect(other.rows[0]!.decided_by_kind).toBe('person')
  })

  it('is idempotent: a second run changes nothing', async () => {
    const before = await counts()
    await db.exec(MIGRATION)
    expect(await counts()).toEqual(before)
  })

  it('does nothing on a database without the table', async () => {
    const empty = new PGlite()
    await expect(empty.exec(MIGRATION)).resolves.toBeDefined()
    await empty.close()
  })
})
