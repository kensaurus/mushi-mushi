/**
 * FILE: packages/mcp/src/__tests__/clients.test.ts
 * PURPOSE: Unit tests for the shared MCP client registry builders.
 *
 * OVERVIEW:
 * - Asserts each builder returns the correct `kind`.
 * - Guards Windsurf `serverUrl` (NOT `url`) footgun.
 * - Guards Cursor base64 payload has no `name` at the config root.
 * - Guards VS Code includes `name` as a query param and `type:'stdio'`.
 * - Confirms org-level builds (no projectId) omit MUSHI_PROJECT_ID.
 */

import { describe, it, expect } from 'vitest'
import {
  MCP_CLIENTS,
  MCP_OAUTH_CLIENT_IDS,
  MCP_PIN_SPEC,
  buildOAuthInstall,
  getMcpClient,
  projectServerName,
} from '../clients.js'

const SAMPLE_INPUT = {
  projectId: 'abc123-def456-ghi789',
  projectName: 'My App',
  apiKey: 'mushi_key_test',
  endpoint: 'https://test.supabase.co/functions/v1/api',
  mcpHttpUrl: 'https://test.supabase.co/functions/v1/api/v1/mcp',
}

const ORG_INPUT = {
  projectName: 'My Org',
  apiKey: 'mushi_key_org',
  endpoint: 'https://test.supabase.co/functions/v1/api',
  mcpHttpUrl: 'https://test.supabase.co/functions/v1/api/v1/mcp',
}

describe('MCP_CLIENTS registry', () => {
  it('exports exactly 11 clients', () => {
    expect(MCP_CLIENTS).toHaveLength(11)
  })

  it('Claude is keyless: the hosted chat URL and connector steps, no key anywhere (ADR 0097)', () => {
    const claude = getMcpClient('claude')
    expect(claude.keyless).toBe(true)
    expect(claude.transport).toBe('http')
    const result = claude.build(SAMPLE_INPUT)
    expect(result.kind).toBe('remote-url')
    if (result.kind === 'remote-url') {
      expect(result.url).toBe('https://kensaur.us/mushi-mushi/hosted-mcp/?features=chat')
      expect(result.headerSnippet).toBe('')
      expect(result.steps?.join(' ')).toMatch(/Add custom connector/)
      expect(JSON.stringify(result)).not.toContain(SAMPLE_INPUT.apiKey)
    }
  })

  it('Lovable is keyless: the hosted OAuth URL and steps, no key anywhere', () => {
    const lovable = getMcpClient('lovable')
    expect(lovable.keyless).toBe(true)
    const result = lovable.build(SAMPLE_INPUT)
    expect(result.kind).toBe('remote-url')
    if (result.kind === 'remote-url') {
      expect(result.url).toMatch(/^https:\/\/kensaur\.us\/mushi-mushi\/hosted-mcp\//)
      expect(result.headerSnippet).toBe('')
      expect(result.steps?.length).toBeGreaterThan(2)
      expect(JSON.stringify(result)).not.toContain(SAMPLE_INPUT.apiKey)
    }
  })

  it('has no duplicate ids', () => {
    const ids = MCP_CLIENTS.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('getMcpClient throws for unknown id', () => {
    // @ts-expect-error — intentional bad id
    expect(() => getMcpClient('nonexistent')).toThrow()
  })
})

describe('projectServerName', () => {
  it('builds a stable slug', () => {
    const name = projectServerName('abc123-def456', 'My Cool App')
    // idSuffix = 'abc123def456'.replace(/-/g,'').slice(0,6) = 'abc123'
    expect(name).toBe('mushi-my-cool-app-abc123')
  })

  it('strips leading/trailing dashes from name part', () => {
    const name = projectServerName('id', '---app---')
    expect(name).not.toMatch(/mushi--/)
  })
})

describe('Cursor builder', () => {
  it('returns kind:deeplink', () => {
    const cursor = getMcpClient('cursor')
    const result = cursor.build(SAMPLE_INPUT)
    expect(result.kind).toBe('deeplink')
  })

  it('deeplink starts with cursor://', () => {
    const cursor = getMcpClient('cursor')
    const result = cursor.build(SAMPLE_INPUT)
    expect(result.kind).toBe('deeplink')
    if (result.kind === 'deeplink') {
      expect(result.url).toMatch(/^cursor:\/\//)
    }
  })

  it('config payload (base64 decoded) has no top-level `name` key', () => {
    const cursor = getMcpClient('cursor')
    const result = cursor.build(SAMPLE_INPUT)
    if (result.kind !== 'deeplink') throw new Error('expected deeplink')
    const url = new URL(result.url)
    const encoded = url.searchParams.get('config') ?? ''
    const decoded = JSON.parse(atob(encoded)) as Record<string, unknown>
    expect('name' in decoded).toBe(false)
  })

  it('config payload includes MUSHI_API_KEY env var', () => {
    const cursor = getMcpClient('cursor')
    const result = cursor.build(SAMPLE_INPUT)
    if (result.kind !== 'deeplink') throw new Error('expected deeplink')
    const url = new URL(result.url)
    const encoded = url.searchParams.get('config') ?? ''
    const decoded = JSON.parse(atob(encoded)) as { env?: Record<string, string> }
    expect(decoded.env?.MUSHI_API_KEY).toBe(SAMPLE_INPUT.apiKey)
  })

  it('omits MUSHI_PROJECT_ID when projectId not given', () => {
    const cursor = getMcpClient('cursor')
    const result = cursor.build(ORG_INPUT)
    if (result.kind !== 'deeplink') throw new Error('expected deeplink')
    const url = new URL(result.url)
    const encoded = url.searchParams.get('config') ?? ''
    const decoded = JSON.parse(atob(encoded)) as { env?: Record<string, string> }
    expect(decoded.env?.MUSHI_PROJECT_ID).toBeUndefined()
  })
})

describe('VS Code builder', () => {
  it('returns kind:deeplink starting with vscode:', () => {
    const vscode = getMcpClient('vscode')
    const result = vscode.build(SAMPLE_INPUT)
    expect(result.kind).toBe('deeplink')
    if (result.kind === 'deeplink') {
      expect(result.url).toMatch(/^vscode:/)
    }
  })

  it('config includes type:stdio', () => {
    const vscode = getMcpClient('vscode')
    const result = vscode.build(SAMPLE_INPUT)
    if (result.kind !== 'deeplink') throw new Error('expected deeplink')
    const url = new URL(result.url.replace('vscode:', 'https://vscode'))
    const configStr = url.searchParams.get('config') ?? ''
    const config = JSON.parse(decodeURIComponent(configStr)) as { type?: string }
    expect(config.type).toBe('stdio')
  })

  it('name is a separate query param (not inside config)', () => {
    const vscode = getMcpClient('vscode')
    const result = vscode.build(SAMPLE_INPUT)
    if (result.kind !== 'deeplink') throw new Error('expected deeplink')
    const url = new URL(result.url.replace('vscode:', 'https://vscode'))
    expect(url.searchParams.has('name')).toBe(true)
  })
})

describe('VS Code Insiders builder', () => {
  it('deeplink starts with vscode-insiders:', () => {
    const insiders = getMcpClient('vscode-insiders')
    const result = insiders.build(SAMPLE_INPUT)
    expect(result.kind).toBe('deeplink')
    if (result.kind === 'deeplink') {
      expect(result.url).toMatch(/^vscode-insiders:/)
    }
  })
})

describe('Windsurf builder', () => {
  it('returns kind:config', () => {
    const windsurf = getMcpClient('windsurf')
    const result = windsurf.build(SAMPLE_INPUT)
    expect(result.kind).toBe('config')
  })

  it('uses serverUrl (not url) in config — critical footgun guard', () => {
    const windsurf = getMcpClient('windsurf')
    const result = windsurf.build(SAMPLE_INPUT)
    if (result.kind !== 'config') throw new Error('expected config')
    const parsed = JSON.parse(result.json) as {
      mcpServers: Record<string, Record<string, unknown>>
    }
    const serverKey = Object.keys(parsed.mcpServers)[0]!
    const serverEntry = parsed.mcpServers[serverKey]!
    expect('serverUrl' in serverEntry).toBe(true)
    expect('url' in serverEntry).toBe(false)
  })

  it('filePath points to ~/.codeium/windsurf/mcp_config.json', () => {
    const windsurf = getMcpClient('windsurf')
    const result = windsurf.build(SAMPLE_INPUT)
    if (result.kind !== 'config') throw new Error('expected config')
    expect(result.filePath).toContain('.codeium/windsurf/mcp_config.json')
  })
})

describe('Cline builder', () => {
  it('returns kind:config with mcpServers key', () => {
    const cline = getMcpClient('cline')
    const result = cline.build(SAMPLE_INPUT)
    if (result.kind !== 'config') throw new Error('expected config')
    const parsed = JSON.parse(result.json) as { mcpServers?: unknown }
    expect(parsed.mcpServers).toBeDefined()
  })
})

describe('Claude Code builder', () => {
  it('returns kind:command', () => {
    const cc = getMcpClient('claude-code')
    const result = cc.build(SAMPLE_INPUT)
    expect(result.kind).toBe('command')
  })

  it('command includes --transport http', () => {
    const cc = getMcpClient('claude-code')
    const result = cc.build(SAMPLE_INPUT)
    if (result.kind !== 'command') throw new Error('expected command')
    expect(result.text).toContain('--transport http')
  })

  it('command includes the api key', () => {
    const cc = getMcpClient('claude-code')
    const result = cc.build(SAMPLE_INPUT)
    if (result.kind !== 'command') throw new Error('expected command')
    expect(result.text).toContain(SAMPLE_INPUT.apiKey)
  })

  it('leads with the keyless OAuth install; the key command is the CI variant', () => {
    const cc = getMcpClient('claude-code')
    expect(cc.oauthDefault).toBe(true)
    expect(MCP_OAUTH_CLIENT_IDS).toContain(cc.id)
    const oauth = buildOAuthInstall('claude-code', { mcpOAuthUrl: 'https://kensaur.us/mushi-mushi/hosted-mcp/' })
    if (oauth.kind !== 'command') throw new Error('expected command')
    expect(oauth.text).toBe('claude mcp add --transport http mushi https://kensaur.us/mushi-mushi/hosted-mcp/')
    expect(oauth.text).not.toMatch(/--header|Authorization|Bearer/)
    // No other client claims it without a URL-only install to back it.
    for (const c of MCP_CLIENTS) {
      if (c.oauthDefault) expect(MCP_OAUTH_CLIENT_IDS as readonly string[]).toContain(c.id)
    }
  })
})

describe('Claude Desktop builder', () => {
  it('returns kind:config with mcpServers key', () => {
    const cd = getMcpClient('claude-desktop')
    const result = cd.build(SAMPLE_INPUT)
    if (result.kind !== 'config') throw new Error('expected config')
    const parsed = JSON.parse(result.json) as { mcpServers?: unknown }
    expect(parsed.mcpServers).toBeDefined()
  })
})

describe('Zed builder', () => {
  it('returns kind:config', () => {
    const zed = getMcpClient('zed')
    const result = zed.build(SAMPLE_INPUT)
    expect(result.kind).toBe('config')
  })

  it('uses context_servers key (Zed format)', () => {
    const zed = getMcpClient('zed')
    const result = zed.build(SAMPLE_INPUT)
    if (result.kind !== 'config') throw new Error('expected config')
    const parsed = JSON.parse(result.json) as { context_servers?: unknown }
    expect(parsed.context_servers).toBeDefined()
  })

  it('command uses path (not command) key', () => {
    const zed = getMcpClient('zed')
    const result = zed.build(SAMPLE_INPUT)
    if (result.kind !== 'config') throw new Error('expected config')
    const parsed = JSON.parse(result.json) as {
      context_servers: Record<string, { command?: { path?: string } }>
    }
    const server = Object.values(parsed.context_servers)[0]!
    expect(server.command?.path).toBe('npx')
  })
})

describe('Any MCP client builder', () => {
  it('returns kind:remote-url', () => {
    const any = getMcpClient('any')
    const result = any.build(SAMPLE_INPUT)
    expect(result.kind).toBe('remote-url')
  })

  it('includes Authorization header snippet', () => {
    const any = getMcpClient('any')
    const result = any.build(SAMPLE_INPUT)
    if (result.kind !== 'remote-url') throw new Error('expected remote-url')
    expect(result.headerSnippet).toContain('Authorization: Bearer')
    expect(result.headerSnippet).toContain(SAMPLE_INPUT.apiKey)
  })
})

// REPORT A7 (2026-10-04): the console's Cursor deeplink pinned the version the
// console was built with (0.24.1) while npm had 0.24.2. The console now passes
// the catalog's published version; builders must use it, and only a well-formed
// spec, since it becomes an `npx` argument.
describe('pinSpec override', () => {
  const argsOf = (pinSpec?: string) => {
    const result = getMcpClient('cursor').build({ ...SAMPLE_INPUT, ...(pinSpec ? { pinSpec } : {}) })
    if (result.kind !== 'deeplink') throw new Error('expected deeplink')
    const encoded = new URL(result.url).searchParams.get('config') ?? ''
    return (JSON.parse(atob(encoded)) as { args: string[] }).args
  }

  it('defaults to the build pin', () => {
    expect(argsOf()).toEqual(['-y', MCP_PIN_SPEC])
  })

  it('uses a published pin the caller passes', () => {
    expect(argsOf('@mushi-mushi/mcp@9.9.9')).toEqual(['-y', '@mushi-mushi/mcp@9.9.9'])
    expect(argsOf('@mushi-mushi/mcp@^9.9')).toEqual(['-y', '@mushi-mushi/mcp@^9.9'])
  })

  // Trust review 2026-11-30: configs track patch fixes (a caret minor range), not one patch.
  it('defaults to a caret range on the current minor, never a tag', () => {
    expect(MCP_PIN_SPEC).toMatch(/^@mushi-mushi\/mcp@\^\d+\.\d+$/)
  })

  it('ignores anything that is not a @mushi-mushi/mcp caret range or exact semver', () => {
    for (const bad of ['@mushi-mushi/mcp@latest', 'evil-pkg@1.0.0', '@mushi-mushi/mcp@1.0.0 && rm -rf /', '@mushi-mushi/mcp@*', '@mushi-mushi/mcp@>=0.1', '@mushi-mushi/mcp@^1']) {
      expect(argsOf(bad)).toEqual(['-y', MCP_PIN_SPEC])
    }
  })

  it('reaches the config-json stdio clients too', () => {
    const result = getMcpClient('claude-desktop').build({ ...SAMPLE_INPUT, pinSpec: '@mushi-mushi/mcp@9.9.9' })
    expect(result.kind === 'config' && result.json).toContain('@mushi-mushi/mcp@9.9.9')
  })
})

describe('OAuth install variant (public surfaces)', () => {
  const OAUTH_URL = 'https://kensaur.us/mushi-mushi/hosted-mcp/'

  it('never carries a key or a header, so the client runs its own OAuth sign-in', () => {
    for (const id of MCP_OAUTH_CLIENT_IDS) {
      const result = buildOAuthInstall(id, { mcpOAuthUrl: OAUTH_URL })
      const text = JSON.stringify(result) + (result.kind === 'deeplink' ? atobSafe(result.url) : '')
      expect(text, id).not.toMatch(/Authorization|Bearer|headers|X-Mushi|MUSHI_API_KEY/)
      expect(text, id).toContain('kensaur.us')
    }
  })

  it('Cursor: base64 mcp.json entry with only the URL, name as a query param', () => {
    const result = buildOAuthInstall('cursor', { mcpOAuthUrl: OAUTH_URL })
    if (result.kind !== 'deeplink') throw new Error('expected deeplink')
    expect(result.url.startsWith('cursor://anysphere.cursor-deeplink/mcp/install?name=mushi&config=')).toBe(true)
    const config = JSON.parse(atob(decodeURIComponent(new URL(result.url).searchParams.get('config') ?? '')))
    expect(config).toEqual({ url: OAUTH_URL })
  })

  it('VS Code: the documented vscode:mcp/install?{json} form with the name inside', () => {
    for (const id of ['vscode', 'vscode-insiders'] as const) {
      const result = buildOAuthInstall(id, { mcpOAuthUrl: OAUTH_URL })
      if (result.kind !== 'deeplink') throw new Error('expected deeplink')
      const prefix = `${id}:mcp/install?`
      expect(result.url.startsWith(prefix)).toBe(true)
      expect(JSON.parse(decodeURIComponent(result.url.slice(prefix.length)))).toEqual({ name: 'mushi', type: 'http', url: OAUTH_URL })
    }
  })

  it('Claude Code: claude mcp add with the bare URL', () => {
    expect(buildOAuthInstall('claude-code', { mcpOAuthUrl: OAUTH_URL })).toEqual({
      kind: 'command',
      text: `claude mcp add --transport http mushi ${OAUTH_URL}`,
    })
  })

  it('Windsurf keeps its serverUrl key', () => {
    const result = buildOAuthInstall('windsurf', { mcpOAuthUrl: OAUTH_URL })
    if (result.kind !== 'config') throw new Error('expected config')
    expect(JSON.parse(result.json)).toEqual({ mcpServers: { mushi: { serverUrl: OAUTH_URL } } })
  })
})

/** Decoded Cursor payload (base64 inside the query), or '' for other links. */
function atobSafe(url: string): string {
  try {
    const config = new URL(url).searchParams.get('config')
    return config ? atob(decodeURIComponent(config)) : decodeURIComponent(url)
  } catch {
    return decodeURIComponent(url)
  }
}
