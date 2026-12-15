import { describe, expect, it } from 'vitest'
import { filterTools, groupToolsByToolset } from './McpCatalogPanel'

// Round-3 review (2026-11-19): 133 tool cards with nothing to narrow them.
const TOOLS = [
  { name: 'get_fix_context', title: 'Fix context', description: 'Everything an agent needs to fix one report.' },
  { name: 'query_lessons', title: 'Lessons', description: 'Search lessons learned from past fixes.' },
  { name: 'get_usage', title: 'Usage', description: 'Diagnoses used this period.' },
]

describe('filterTools', () => {
  it('keeps every tool for an empty query', () => {
    expect(filterTools(TOOLS, '  ')).toHaveLength(3)
  })

  it('matches name, title or description, every word, any case', () => {
    expect(filterTools(TOOLS, 'FIX').map((t) => t.name)).toEqual(['get_fix_context', 'query_lessons'])
    expect(filterTools(TOOLS, 'lessons past').map((t) => t.name)).toEqual(['query_lessons'])
    expect(filterTools(TOOLS, 'nothing here')).toEqual([])
  })
})

// Text walls round 3 (2026-12-15): rows grouped by the toolset that turns them on.
describe('groupToolsByToolset', () => {
  it('groups by TOOL_FEATURE_MAP and keeps every tool', () => {
    const groups = groupToolsByToolset([{ name: 'get_fix_context' }, { name: 'not_a_real_tool' }, { name: 'get_recent_reports' }])
    expect(groups.flatMap((g) => g.tools.map((t) => t.name)).sort()).toEqual(['get_fix_context', 'get_recent_reports', 'not_a_real_tool'])
    expect(groups.at(-1)).toEqual({ toolset: 'other', tools: [{ name: 'not_a_real_tool' }] })
  })
})
