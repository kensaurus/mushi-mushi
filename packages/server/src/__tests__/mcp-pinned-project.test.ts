/**
 * A hosted MCP connection pinned with ?project= refuses a tool call that names
 * another project (audits2, WA review 2026-12-17): a prompt injection in one
 * project's report must not steer the agent to read another.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { pinnedProjectRefusal } from '../../supabase/functions/mcp/pinned-project.ts'

const PINNED = '1000000a-0000-4000-8000-000000000000'
const OTHER = '1000000b-0000-4000-8000-000000000000'

describe('pinnedProjectRefusal', () => {
  it('refuses another project on a pinned connection, and says how to work across projects', () => {
    expect(pinnedProjectRefusal({ projectId: OTHER }, PINNED)).toMatch(/pinned to project .* connect without \?project=/)
  })

  it('allows the pinned project (any case), no projectId, and any project on an unpinned connection', () => {
    expect(pinnedProjectRefusal({ projectId: PINNED.toUpperCase() }, PINNED)).toBeNull()
    expect(pinnedProjectRefusal({}, PINNED)).toBeNull()
    expect(pinnedProjectRefusal({ projectId: '  ' }, PINNED)).toBeNull()
    expect(pinnedProjectRefusal({ projectId: OTHER }, undefined)).toBeNull()
  })

  it('the hosted dispatcher checks it before every handler and passes the pin on', () => {
    const src = readFileSync(new URL('../../supabase/functions/mcp/index.ts', import.meta.url), 'utf8')
    const invoke = src.split('async function invokeToolAsResult(')[1]!.split('\n}\n')[0]!
    expect(invoke).toMatch(/const pinned = pinnedProjectRefusal\(args, ctx\.pinnedProjectId\)\s*if \(pinned\) throw new McpError\(ERR_INVALID_PARAMS, pinned\)\s*const data = await def\.handler\(/)
    expect(invoke).toContain('pinnedProjectId: ctx.pinnedProjectId,')
  })
})
