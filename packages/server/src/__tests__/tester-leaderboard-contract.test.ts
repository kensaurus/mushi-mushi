/**
 * FILE: tester-leaderboard-contract.test.ts
 * PURPOSE: The public tester leaderboard (materialized view
 *          tester_leaderboard_30d) is accepted as public on purpose in the
 *          security check (ADR 0095). That holds only while:
 *          - the view lists testers who chose a public handle, and no one else;
 *          - anon and signed-in users read it through column grants that
 *            leave out tester_id, and no later migration grants the table.
 *          These tests read the migrations in order and fail if either changes.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const DIR = resolve(__dirname, '../../supabase/migrations')
const migrations = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((name) => ({ name, sql: readFileSync(resolve(DIR, name), 'utf8') }))

/** SQL with `--` comments removed, so a commented-out line never counts. */
const code = (sql: string) => sql.replace(/--[^\n]*/g, '')

describe('tester_leaderboard_30d stays a list of opted-in public handles', () => {
  const defs = migrations
    .map((m) => ({ name: m.name, body: /create\s+materialized\s+view\s+(?:if\s+not\s+exists\s+)?public\.tester_leaderboard_30d\s+as([\s\S]*?);/i.exec(code(m.sql))?.[1] ?? null }))
    .filter((d): d is { name: string; body: string } => d.body !== null)

  it('the latest definition keeps only testers with a public handle', () => {
    expect(defs.length).toBeGreaterThan(0)
    const latest = defs[defs.length - 1]!
    // The outer WHERE starts its own line; `FILTER (WHERE …)` in the select list does not.
    const where = /^\s*where\b([\s\S]*?)^\s*group\s+by\b/im.exec(latest.body)?.[1] ?? ''
    expect(where, latest.name).toMatch(/\bmt\.public_handle\s+is\s+not\s+null\b/i)
    // ANDed into the filter, never one side of an OR that could let other rows in.
    expect(where, latest.name).not.toMatch(/\bor\b/i)
  })

  it('anon and signed-in users read it through column grants that leave out tester_id', () => {
    const grants: Array<{ name: string; cols: string[] | null }> = []
    for (const m of migrations) {
      const sql = code(m.sql)
      const re = /grant\s+(select|all)(?:\s+privileges)?\s*(\(([^)]*)\))?\s+on\s+(?:table\s+)?public\.tester_leaderboard_30d\s+to\s+([^;]+);/gi
      for (const g of sql.matchAll(re)) {
        if (!/\b(anon|authenticated|public)\b/i.test(g[4]!)) continue
        grants.push({ name: m.name, cols: g[3] ? g[3].split(',').map((c) => c.trim().toLowerCase()) : null })
      }
    }
    expect(grants.length).toBeGreaterThan(0)
    const last = grants[grants.length - 1]!
    expect(last.cols, `${last.name} grants the whole matview`).not.toBeNull()
    expect(last.cols, last.name).not.toContain('tester_id')
    // A table-wide grant made after the column grants would reopen tester_id.
    expect(grants.filter((g) => g.cols === null && g.name > last.name)).toEqual([])
    // Re-creating the matview takes the schema's default grants (the whole object), so the
    // column grants must come after its latest definition.
    expect(last.name > defs[defs.length - 1]!.name, `${last.name} is older than ${defs[defs.length - 1]!.name}`).toBe(true)
  })
})
