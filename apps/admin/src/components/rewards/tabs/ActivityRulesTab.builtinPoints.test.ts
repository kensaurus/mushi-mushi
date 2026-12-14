/**
 * FILE: apps/admin/src/components/rewards/tabs/ActivityRulesTab.builtinPoints.test.ts
 * PURPOSE: The Activity rules tab's built-in points must be the server's.
 *
 * BUILTIN_POINTS repeats three rows of LEGACY_POINT_TABLE
 * (packages/server/supabase/functions/_shared/reputation.ts), the points the
 * server awards when a project has no rule row. Both sides are read as text:
 * reputation.ts imports the Deno logger, and the tab module imports the
 * Supabase client.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const tab = readFileSync(resolve(__dirname, 'ActivityRulesTab.tsx'), 'utf8')
const reputation = readFileSync(
  resolve(__dirname, '../../../../../../packages/server/supabase/functions/_shared/reputation.ts'),
  'utf8',
)

function block(src: string, marker: string, close: string): string {
  const start = src.indexOf(marker)
  if (start < 0) throw new Error(`missing ${marker}`)
  return src.slice(start, src.indexOf(close, start))
}

const builtin = [...block(tab, 'const BUILTIN_POINTS', '\n]').matchAll(/\{ action: '([^']+)', points: (-?\d+) \}/g)].map(
  (m) => ({ action: m[1], points: Number(m[2]) }),
)
const legacy = new Map(
  [...block(reputation, 'const LEGACY_POINT_TABLE', '\n}').matchAll(/^\s*'?([\w.]+)'?:\s*\{\s*base:\s*(-?\d+)/gm)].map(
    (m) => [m[1], Number(m[2])] as const,
  ),
)

describe('ActivityRulesTab built-in points', () => {
  it('reads both tables', () => {
    expect(builtin.map((r) => r.action)).toEqual(['report.submitted', 'report.triaged', 'session_minute'])
    expect(legacy.size).toBeGreaterThan(builtin.length)
  })

  it('shows the points the server awards with no rule row', () => {
    for (const row of builtin) expect([row.action, legacy.get(row.action)]).toEqual([row.action, row.points])
  })
})
