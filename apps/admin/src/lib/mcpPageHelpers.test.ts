import { describe, expect, it } from 'vitest'
import {
  buildCursorJson,
  buildEnvBlock,
  buildHttpCursorJson,
  mcpProjectIdFallbackNote,
  mcpToolCountLine,
  validateMcpJsonSyntax,
} from './mcpPageHelpers'

const PID = '00000000-0000-4000-8000-000000000001'

function stdioEnv(json: string): Record<string, string> {
  const servers = JSON.parse(json).mcpServers as Record<string, { env: Record<string, string> }>
  return Object.values(servers)[0].env
}

describe('mcpToolCountLine', () => {
  it('says what is on by default and what more an editor can ask for (live walk 2026-12-01: "147 tools available")', () => {
    expect(mcpToolCountLine({ toolCount: 147, coreToolCount: 12 })).toBe('12 on by default, 135 more if you ask')
  })

  it('drops the "more" part when core is everything', () => {
    expect(mcpToolCountLine({ toolCount: 12, coreToolCount: 12 })).toBe('12 on by default')
  })

  it('says nothing before the counts load or when they disagree', () => {
    expect(mcpToolCountLine({ toolCount: 0, coreToolCount: 0 })).toBeNull()
    expect(mcpToolCountLine({ toolCount: 5, coreToolCount: 12 })).toBeNull()
  })
})

describe('MCP snippets and the app id', () => {
  it('keeps MUSHI_PROJECT_ID when the app has no connected repo', () => {
    expect(stdioEnv(buildCursorJson(PID, 'glot.it')).MUSHI_PROJECT_ID).toBe(PID)
    expect(buildEnvBlock(PID)).toContain(`\nMUSHI_PROJECT_ID=${PID}\n`)
    expect(mcpProjectIdFallbackNote(PID)).toBeNull()
  })

  it('leaves the id out when the server can read the repo, with the id as a fallback line', () => {
    const env = stdioEnv(buildCursorJson(PID, 'glot.it', { repoConnected: true }))
    expect('MUSHI_PROJECT_ID' in env).toBe(false)
    expect(env.MUSHI_FEATURES).toBe('core')
    const block = buildEnvBlock(PID, { repoConnected: true })
    expect(block).not.toMatch(/^MUSHI_PROJECT_ID=/m)
    expect(block).toContain(`# MUSHI_PROJECT_ID=${PID}`)
    expect(mcpProjectIdFallbackNote(PID, { repoConnected: true })).toContain(`"MUSHI_PROJECT_ID": "${PID}"`)
  })

  it('the hosted block keeps the project header: the hosted server cannot read a git remote', () => {
    const servers = JSON.parse(buildHttpCursorJson(PID, 'glot.it')).mcpServers as Record<string, { headers: Record<string, string> }>
    expect(Object.values(servers)[0].headers['X-Mushi-Project-Id']).toBe(PID)
  })

  it('a pasted snippet without the id is fine, in plain words', () => {
    const json = buildCursorJson(PID, 'glot.it', { repoConnected: true }).replace('paste-your-mushi-api-key-here', 'mushi_abc')
    const check = validateMcpJsonSyntax(json)
    expect(check.details.join(' ')).toMatch(/git remote/)
    expect(check.details.join(' ')).not.toMatch(/account mode/)
  })
})
