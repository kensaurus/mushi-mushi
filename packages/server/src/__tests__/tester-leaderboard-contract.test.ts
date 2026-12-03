/**
 * FILE: tester-leaderboard-contract.test.ts
 * PURPOSE: tester_leaderboard_30d is a materialized view (no RLS). The
 *          security check (ADR 0095, view_bypasses_rls) flags it whenever
 *          anon or authenticated can SELECT it. The public leaderboard is
 *          served by the API with service_role through
 *          tester_leaderboard_30d_public, and a tester's own rank goes
 *          through mushi_get_my_reputation (SECURITY DEFINER).
 *
 *          These tests read the migrations in order and fail if:
 *          - the matview lists anyone without a public handle;
 *          - a later migration grants the matview (or its public wrapper)
 *            back to a client role.
 *
 * DEPENDENCIES: node:fs, node:path, vitest, packages/server/supabase/migrations
 *
 * USAGE: pnpm --filter @mushi-mushi/server exec vitest run src/__tests__/tester-leaderboard-contract.test.ts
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

const CLIENT = /\b(anon|authenticated|public)\b/i

/** Net client SELECT after replaying GRANT/REVOKE in file order. CREATE resets to default (all). */
function clientSelect(rel: string): 'none' | 'all' | string[] {
  let state: 'none' | 'all' | string[] = 'none'
  const grantRe = new RegExp(
    `grant\\s+(select|all)(?:\\s+privileges)?\\s*(\\(([^)]*)\\))?\\s+on\\s+(?:table\\s+)?public\\.${rel}\\s+to\\s+([^;]+);`,
    'gi',
  )
  const revokeRe = new RegExp(
    `revoke\\s+(select|all)(?:\\s+privileges)?(?:\\s*\\([^)]*\\))?\\s+on\\s+(?:table\\s+)?public\\.${rel}\\s+from\\s+([^;]+);`,
    'gi',
  )
  const createRe = new RegExp(
    `create\\s+materialized\\s+view\\s+(?:if\\s+not\\s+exists\\s+)?public\\.${rel}\\b`,
    'gi',
  )
  for (const m of migrations) {
    const sql = code(m.sql)
    const events: Array<{ i: number; kind: 'create' | 'grant' | 'revoke'; cols: string[] | null }> = []
    if (rel === 'tester_leaderboard_30d') {
      for (const hit of sql.matchAll(createRe)) events.push({ i: hit.index!, kind: 'create', cols: null })
    }
    for (const g of sql.matchAll(grantRe)) {
      if (!CLIENT.test(g[4]!)) continue
      const cols = g[3] ? g[3].split(',').map((c) => c.trim().toLowerCase()) : null
      events.push({ i: g.index!, kind: 'grant', cols: g[1]!.toLowerCase() === 'all' || cols === null ? null : cols })
    }
    for (const r of sql.matchAll(revokeRe)) {
      if (!CLIENT.test(r[2]!)) continue
      events.push({ i: r.index!, kind: 'revoke', cols: null })
    }
    events.sort((a, b) => a.i - b.i)
    for (const e of events) {
      if (e.kind === 'create' || (e.kind === 'grant' && e.cols === null)) state = 'all'
      else if (e.kind === 'revoke') state = 'none'
      else state = e.cols!
    }
  }
  return state
}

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

  it('anon and signed-in users have no select on the matview (it has no row level security)', () => {
    expect(clientSelect('tester_leaderboard_30d')).toBe('none')
  })

  it('anon and signed-in users have no select on the public wrapper either', () => {
    expect(clientSelect('tester_leaderboard_30d_public')).toBe('none')
  })
})
