/**
 * The hosted MCP's chat connection for Claude on the web, Desktop and mobile
 * (ADR 0097), and the OAuth budget for a hosted AI client's shared egress.
 *
 * mcp/index.ts cannot be imported in Node (it calls Deno.serve), so its
 * wiring is asserted at the source level, as in mcp-http-scope-filter.test.ts.
 * The rules it wires (featuresImplyReadOnly, appHealthOf, screenshotBlocks,
 * the chat prompts) live in byte-identical shared files and are exercised in
 * packages/mcp/src/__tests__/chat-connector.test.ts, including on a running
 * stdio server.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ipv4InCidr, isSharedAiEgress } from '../../supabase/functions/_shared/mcp-oauth-egress.ts'
import { isAllowedRedirectUri } from '../../supabase/functions/_shared/mcp-oauth-helpers.ts'

const FN = resolve(__dirname, '../../supabase/functions')
const MCP = readFileSync(resolve(FN, 'mcp/index.ts'), 'utf8')
const OAUTH = readFileSync(resolve(FN, 'api/routes/mcp-oauth.ts'), 'utf8')

describe('hosted chat connection wiring', () => {
  it('a URL naming only read-only presets makes the connection read-only', () => {
    // isReadOnlyUrl itself runs in mcp-read-only-path.test.ts.
    expect(MCP).toMatch(/const readOnlyMode = isReadOnlyUrl\(url\)/)
    // readOnlyMode is what drops an mcp:write key to mcp:read for list and call.
    expect(MCP).toMatch(/if \(ctx\.readOnlyMode && ctx\.scope === 'mcp:write'\) return 'mcp:read'/)
  })

  it('sends the chat instructions on a chat connection, in both eras', () => {
    expect(MCP).toMatch(/isChatConnection\(ctx\) \? CHAT_SERVER_INSTRUCTIONS : SERVER_INSTRUCTIONS/)
    expect(MCP.match(/serverInstructionsFor\(ctx\)/g)?.length).toBe(2)
    expect(MCP).not.toMatch(/instructionsForConnection\(SERVER_INSTRUCTIONS, ctx\)/)
  })

  it('registers investigate_app as a read tool whose result is wrapped as untrusted', () => {
    expect(MCP).toMatch(/\n  investigate_app: \{\n    scope: 'mcp:read',/)
    expect(MCP).toMatch(/return appHealthOf\(\{/)
    // Every tool not in UNWRAPPED_TOOLS is wrapped.
    const unwrapped = MCP.split('const UNWRAPPED_TOOLS')[1]!.split('])')[0]!
    expect(unwrapped).toContain("'use_mushi'")
    expect(unwrapped).not.toContain("'investigate_app'")
  })

  it('get_report_detail fetches the screenshot only from SUPABASE_URL Storage, by default on chat', () => {
    expect(MCP).toMatch(/typeof args\.includeScreenshot === 'boolean' \? args\.includeScreenshot : ctx\.chatConnection === true/)
    expect(MCP).toMatch(/screenshotBlocks\(report\?\.screenshot_url, storageOrigin, fetch\)/)
    expect(MCP).toMatch(/const storageOrigin = Deno\.env\.get\('SUPABASE_URL'\)/)
  })

  it('moves a handler\'s extra content (the image) into the result after the text', () => {
    expect(MCP).toMatch(/content: \[\{ type: 'text', text \}, \.\.\.extra\]/)
    expect(MCP).toMatch(/chatConnection: isChatConnection\(ctx\)/)
  })

  it('lists and answers the chat prompts', () => {
    expect(MCP).toMatch(/\.\.\.CHAT_PROMPTS\.map\(/)
    expect(MCP).toMatch(/chatPromptText\(name, args\) \?\?/)
  })
})

describe('chat directory requirements on the hosted server', () => {
  it('has search and fetch handlers, read scope, plain JSON text for ChatGPT', () => {
    expect(MCP).toContain("\n  search: {\n    scope: 'mcp:read',")
    expect(MCP).toContain("\n  fetch: {\n    scope: 'mcp:read',")
    const unwrapped = MCP.split('const UNWRAPPED_TOOLS')[1]!.split('])')[0]!
    // ChatGPT parses the text item as JSON: no data delimiters around it.
    expect(unwrapped).toContain("'search'")
    expect(unwrapped).toContain("'fetch'")
  })

  it("wraps results and resources knowing this deployment's own storage, so only its signed links stay whole", () => {
    expect(MCP).toContain('wrapUntrustedJson(data, name as string, { storageOrigin: ownStorageOrigins(), clean })')
    expect(MCP).toContain('wrapUntrustedJson(data, uri, { storageOrigin: ownStorageOrigins() })')
    expect(MCP).toContain("return [Deno.env.get('SUPABASE_URL'), storageOriginOverride(Deno.env.get('MUSHI_STORAGE_ORIGIN'))]")
  })

  it('caps a chat result at 150,000 characters with how to narrow it, editors unchanged', () => {
    const invoke = MCP.split('async function invokeToolAsResult(')[1]!.split('\n}\n')[0]!
    expect(invoke).toContain('const oversized = isChatConnection(ctx) ? oversizedResultMessage(name, text.length) : null')
    expect(invoke).toMatch(/if \(oversized\) \{\s*recordOutcome\('error', 'RESULT_TOO_LARGE'\)\s*return \{ content: \[\{ type: 'text', text: oversized \}\], isError: true \}/)
  })

  it('tools/list passes a tool\'s _meta through (get_repo_digest declares its result size)', () => {
    expect(MCP).toContain('...(def._meta ? { _meta: def._meta } : {})')
  })

  it('accepts the ChatGPT connector redirect URIs', () => {
    expect(isAllowedRedirectUri('https://chatgpt.com/connector_platform_oauth_redirect')).toBe(true)
    expect(isAllowedRedirectUri('https://chatgpt.com/connector/oauth/abc123')).toBe(true)
  })
})

describe('Anthropic egress range', () => {
  it('knows Anthropic\'s published range, and nothing next to it', () => {
    expect(isSharedAiEgress('160.79.104.1')).toBe(true)
    expect(isSharedAiEgress('160.79.111.254')).toBe(true)
    expect(isSharedAiEgress('::ffff:160.79.105.7')).toBe(true)
    expect(isSharedAiEgress('160.79.112.0')).toBe(false)
    expect(isSharedAiEgress('160.79.103.255')).toBe(false)
    expect(isSharedAiEgress('203.0.113.9')).toBe(false)
    expect(isSharedAiEgress('unknown')).toBe(false)
    expect(isSharedAiEgress('2001:db8::1')).toBe(false)
    expect(ipv4InCidr('10.0.0.1', 'bad')).toBe(false)
  })

  // Per-client / per-user keys and the range ceiling: mcp-oauth-egress.test.ts.
})
