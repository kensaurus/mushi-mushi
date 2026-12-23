/**
 * FILE: apps/admin/src/lib/mcpAuthReturn.ts
 * PURPOSE: Which app an MCP sign-in goes back to. An app picks its own name,
 *          so the consent page (/mcp-auth) judges it by the address that
 *          receives the sign-in, never by the name.
 */

/**
 * Websites that receive the sign-in of an MCP client, from the vendors' docs
 * (read 2026-12-23). Compared exactly: no subdomain, no port.
 *   claude.ai             https://claude.com/docs/connectors/building/authentication
 *   chatgpt.com           https://developers.openai.com/plugins/build/auth
 *   vscode.dev            https://code.visualstudio.com/api/extension-guides/ai/mcp
 *   insiders.vscode.dev   the same page on VS Code Insiders
 *   cursor.com            https://cursor.com/docs/mcp
 *   lovable.dev           a client we list (packages/mcp/src/clients.ts). Its docs do not name the
 *                         callback; https://developer.squareup.com/forums/t/27684 gives lovable.dev/oauth/callback
 */
const KNOWN_WEB_HOSTS = new Set(['claude.ai', 'chatgpt.com', 'vscode.dev', 'insiders.vscode.dev', 'cursor.com', 'www.cursor.com', 'lovable.dev'])
/** App links: scheme and host. */
const KNOWN_APP_LINKS = new Set(['cursor://anysphere.cursor-mcp'])
const THIS_COMPUTER = new Set(['localhost', '127.0.0.1', '[::1]'])

/** `address` is `redirect_host` of GET /v1/mcp-oauth/request: a host, or `scheme://host` for an app link. */
export function mcpAuthReturnKind(address: string | null | undefined): 'local' | 'known' | 'unknown' {
  if (!address) return 'unknown'
  if (KNOWN_APP_LINKS.has(address)) return 'known'
  if (address.includes('/')) return 'unknown'
  let url: URL
  try {
    url = new URL(`https://${address}`)
  } catch {
    return 'unknown'
  }
  if (THIS_COMPUTER.has(url.hostname)) return 'local'
  return KNOWN_WEB_HOSTS.has(url.host) ? 'known' : 'unknown'
}

/** The name an app gave itself, without characters that hide or reorder text. */
export function mcpAuthClientName(name: string | null | undefined): string {
  return (name ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim() || 'Unnamed MCP client'
}
