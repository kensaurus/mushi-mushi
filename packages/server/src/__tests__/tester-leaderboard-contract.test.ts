/**
 * FILE: tester-leaderboard-contract.test.ts
 * PURPOSE: The public tester leaderboard (materialized view
 *          tester_leaderboard_30d) is served by the API, which shows it to
 *          anyone. That holds only while:
 *          - the view lists testers who chose a public handle, and no one else;
 *          - anon and signed-in users cannot read the matview or its
 *            projection directly (20261204100000): a materialized view has no
 *            row level security, so it is read with the service role only.
 *            Before that, they read it through column grants that left out
 *            tester_id (20260922000011).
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

  it('anon and signed-in users cannot read it, or its projection, after the latest migration that touches them', () => {
    for (const obj of ['tester_leaderboard_30d', 'tester_leaderboard_30d_public']) {
      // Every grant or revoke on the object that names a client role, in migration order.
      const events: Array<{ name: string; kind: 'grant' | 'revoke'; cols: string[] | null }> = []
      for (const m of migrations) {
        const sql = code(m.sql)
        const re = new RegExp(`\\b(grant|revoke)\\s+(select|all)(?:\\s+privileges)?\\s*(\\(([^)]*)\\))?\\s+on\\s+(?:table\\s+)?public\\.${obj}\\s+(?:to|from)\\s+([^;]+);`, 'gi')
        for (const g of sql.matchAll(re)) {
          if (!/\b(anon|authenticated|public)\b/i.test(g[5]!)) continue
          events.push({ name: m.name, kind: g[1]!.toLowerCase() as 'grant' | 'revoke', cols: g[4] ? g[4].split(',').map((c) => c.trim().toLowerCase()) : null })
        }
      }
      expect(events.length, obj).toBeGreaterThan(0)
      const last = events[events.length - 1]!
      expect(last.kind, `${obj}: ${last.name} grants it to a client role`).toBe('revoke')
      // A whole-object revoke also takes the column grants.
      expect(last.cols, `${obj}: ${last.name} revokes only some columns`).toBeNull()
      // Re-creating the matview takes the schema's default grants, so the revoke must come after its latest definition.
      if (obj === 'tester_leaderboard_30d') expect(last.name > defs[defs.length - 1]!.name, `${last.name} is older than ${defs[defs.length - 1]!.name}`).toBe(true)
    }
  })
})
