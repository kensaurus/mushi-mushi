import { describe, expect, it } from 'vitest'
import { mcpAuthReturnKind } from './mcpAuthReturn'

describe('mcpAuthReturnKind', () => {
  it.each(['localhost:4567', 'localhost', '127.0.0.1:33418', '[::1]:8080'])('%s is this computer', (host) => {
    expect(mcpAuthReturnKind(host)).toBe('local')
  })
  it.each(['claude.ai', 'chatgpt.com', 'vscode.dev', 'cursor.com', 'lovable.dev', 'cursor://anysphere.cursor-mcp'])('%s is a known app', (host) => {
    expect(mcpAuthReturnKind(host)).toBe('known')
  })
  it.each([
    'app.example.com', 'localhost.example.com', '127.0.0.1.example.com', 'claude.ai.example.com', 'notclaude.ai', 'example.lovable.dev', 'claude.ai:8443',
    'example://claude.ai', 'example://localhost', 'cursor://example', 'cursor-x://anysphere.cursor-mcp', 'example:/callback', 'xn--clude-7ve.ai', '', 'not a host',
  ])('%s is neither', (host) => {
    expect(mcpAuthReturnKind(host)).toBe('unknown')
  })
})
