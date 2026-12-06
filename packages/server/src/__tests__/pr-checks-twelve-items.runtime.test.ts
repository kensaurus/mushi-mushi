/**
 * Runs migration 20261208170000 on PGlite: pr_checks stores as many items as
 * Mushi's check can make (ring 0 makes 11) and as pr-check-db.ts writes
 * (PR_CHECK_MAX_ITEMS). The table used to allow 10, so the write threw and the
 * check never finished on GitHub. Also idempotent and a no-op without the table.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { evaluatePrCheck } from '../../supabase/functions/_shared/pr-check.ts'
import { QUALITY_POLICY_DEFAULTS } from '../../supabase/functions/_shared/quality-gate.ts'
import { DEFAULT_SCREEN_FLOOR } from '../../supabase/functions/_shared/screen-pair.ts'

const fns = resolve(__dirname, '../../supabase')
const MIGRATION = readFileSync(resolve(fns, 'migrations/20261208170000_pr_checks_twelve_items.sql'), 'utf8')
const ORIGINAL = readFileSync(resolve(fns, 'migrations/20261205300000_pr_checks.sql'), 'utf8')
const MAX_ITEMS = Number(/const PR_CHECK_MAX_ITEMS = (\d+)/.exec(readFileSync(resolve(fns, 'functions/_shared/pr-check-db.ts'), 'utf8'))?.[1])
const TABLE_LIMIT = Number(/jsonb_array_length\(checks\) <= (\d+)\);\s*end \$\$;/.exec(MIGRATION)?.[1])

let db: PGlite
const items = (n: number) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: `item${i}`, status: 'pass' })))
const insert = (n: number) => db.exec(`insert into public.pr_checks (checks) values ('${items(n)}'::jsonb)`)

beforeAll(async () => {
  db = new PGlite()
  // The column as 20261205300000 created it (inline, auto-named check), on a trimmed table.
  const column = /^\s*checks\s+jsonb[^\n]*,$/m.exec(ORIGINAL)?.[0].trim().replace(/,$/, '')
  expect(column).toContain('jsonb_array_length(checks) <= 10')
  await db.exec(`create table public.pr_checks (id uuid primary key default gen_random_uuid(), ${column});`)
})
afterAll(async () => db.close())

describe('migration 20261208170000', () => {
  it('ring 0 makes 12 items (Bug guards, ADR 0129, is the twelfth), which pr-check-db.ts stores and the table must accept', () => {
    const r = evaluatePrCheck({
      files: [],
      filesComplete: true,
      screens: { state: 'none', why: 'No serve command.' },
      policy: { ...QUALITY_POLICY_DEFAULTS, prCheckMode: 'block', screensFloor: DEFAULT_SCREEN_FLOOR },
      folded: [],
      policyScan: { scan: null },
      migrationSafety: true,
      testWeakening: { agentPr: false },
      guards: { agentPr: false, live: [] },
      apiContract: { state: 'no_spec' },
    })
    expect(r.checks.length).toBe(12)
    expect(r.checks.length).toBeLessThanOrEqual(MAX_ITEMS)
    expect(TABLE_LIMIT).toBe(MAX_ITEMS)
  })

  it('before: 11 items are refused', async () => {
    await expect(insert(11)).rejects.toThrow(/check constraint/)
  })

  it('after: 11 and 12 items are stored, 13 and a non-array are refused, and a second run changes nothing', async () => {
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
    await expect(insert(11)).resolves.toBeDefined()
    await expect(insert(12)).resolves.toBeDefined()
    await expect(insert(13)).rejects.toThrow(/pr_checks_checks_shape/)
    await expect(db.exec(`insert into public.pr_checks (checks) values ('{}'::jsonb)`)).rejects.toThrow(/pr_checks_checks_shape/)
    const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from pg_constraint where conrelid = 'public.pr_checks'::regclass and contype = 'c'`)
    expect(rows[0]!.n).toBe(1)
  })

  it('does nothing on a database without the table', async () => {
    const empty = new PGlite()
    await expect(empty.exec(MIGRATION)).resolves.toBeDefined()
    await empty.close()
  })
})
