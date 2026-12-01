/**
 * FILE: packages/mcp/src/__tests__/mcp-tool-counts-parity.test.ts
 * PURPOSE: The console's tool counts (packages/server/supabase/functions/
 *          _shared/mcp-tool-counts.ts) must equal the real catalog. The
 *          Editor agents page said "147 tools available" from a hand-kept
 *          number while a new editor gets the 12-tool `core` preset
 *          (live walk 2026-12-01). The server file is read as text: `api`
 *          cannot import the whole catalog (its upload budget), and this
 *          package's tsconfig stops at src/.
 */

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { CODEBASE_TOOL_CATALOG, PROMPT_CATALOG, RESOURCE_CATALOG, TDD_TOOL_CATALOG, TOOL_CATALOG } from '../catalog.js'
import { DEFAULT_FEATURE_GROUPS, PRESET_TOOLS } from '../feature-groups.js'

const ROOT = resolve(__dirname, '../../../..')
const SOURCE = readFileSync(resolve(ROOT, 'packages/server/supabase/functions/_shared/mcp-tool-counts.ts'), 'utf8')

function count(key: string): number {
  const m = new RegExp(`^\\s*${key}:\\s*(\\d+),`, 'm').exec(SOURCE)
  if (!m) throw new Error(`mcp-tool-counts.ts has no ${key}`)
  return Number(m[1])
}

describe('MCP tool counts shown in the console', () => {
  const all = [...TOOL_CATALOG, ...TDD_TOOL_CATALOG, ...CODEBASE_TOOL_CATALOG]
  const core = PRESET_TOOLS.core ?? []

  it('total is every catalog tool', () => {
    expect(new Set(all.map((t) => t.name)).size).toBe(all.length)
    expect(count('total')).toBe(all.length)
  })

  it('on by default is the core preset, which is the default', () => {
    expect(DEFAULT_FEATURE_GROUPS).toEqual(['core'])
    expect(count('onByDefault')).toBe(core.length)
  })

  it('on by default for a read-only key counts the core tools with mcp:read', () => {
    const byName = new Map(all.map((t) => [t.name, t]))
    const readOnly = core.filter((name) => byName.get(name)?.scope === 'mcp:read')
    expect(core.every((name) => byName.has(name))).toBe(true)
    expect(count('onByDefaultReadOnly')).toBe(readOnly.length)
  })

  it('resources and prompts match their catalogs', () => {
    expect(count('resources')).toBe(RESOURCE_CATALOG.length)
    expect(count('prompts')).toBe(PROMPT_CATALOG.length)
  })
})
