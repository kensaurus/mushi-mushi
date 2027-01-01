// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * Which tools the configured key can actually use.
 *
 * Two fix agents on 2026-10-09 got INSUFFICIENT_SCOPE from search_reports and
 * get_report_detail: their MUSHI_API_KEY was an SDK key (report:write), which
 * can send reports but not read them. Every tool was listed anyway, and
 * diagnose_setup itself needs mcp:read, so nothing said what was wrong. At
 * start-up the stdio server now asks /v1/sync/whoami for the key's scopes:
 * with no MCP scope it serves setup mode and explains the fix; with only
 * mcp:read it hides the write tools. When the scopes cannot be read
 * (offline, an older server, a failed check) only the read tools are served:
 * an unread scope is never taken as permission to write.
 *
 * An SDK key in MUSHI_API_KEY used to hide a good key saved by `mushi login`:
 * every agent session on a machine with that variable started in setup mode
 * (2027-01-01). chooseKey now falls back to the saved key, and only when the
 * server says the first key cannot read and the saved one can.
 */
import type { McpScope } from './catalog.js'

interface KeyQuestion {
  apiEndpoint: string
  apiKey: string
  projectId?: string
  fetch?: typeof fetch
  timeoutMs?: number
}

/** What GET /v1/sync/whoami says about a key, or null when it cannot be read. */
async function fetchKeyIdentity(opts: KeyQuestion): Promise<{ scopes: string[]; projectId?: string } | null> {
  const doFetch = opts.fetch ?? fetch
  try {
    const res = await doFetch(`${opts.apiEndpoint.replace(/\/+$/, '')}/v1/sync/whoami`, {
      headers: {
        'X-Mushi-Api-Key': opts.apiKey,
        ...(opts.projectId ? { 'X-Mushi-Project-Id': opts.projectId } : {}),
      },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 5000),
    })
    if (!res.ok) return null
    const body = (await res.json()) as { ok?: boolean; data?: { scopes?: unknown; project_id?: unknown } }
    const scopes = body?.data?.scopes
    // An older server answers without `scopes`: unknown, not "no scopes".
    if (!Array.isArray(scopes)) return null
    return {
      scopes: scopes.filter((s): s is string => typeof s === 'string'),
      ...(typeof body.data?.project_id === 'string' ? { projectId: body.data.project_id } : {}),
    }
  } catch {
    return null
  }
}

/**
 * The key's scopes, or null when they cannot be read.
 * @internal Exported for tests only.
 */
export async function fetchKeyScopes(opts: KeyQuestion): Promise<string[] | null> {
  return (await fetchKeyIdentity(opts))?.scopes ?? null
}

export type ScopeDecision =
  | {
      kind: 'serve'
      scopes: readonly McpScope[]
      /** The key's scopes could not be read, so only the read tools are served. */
      unread?: true
    }
  | { kind: 'sdk-key'; keyScopes: string[] }

/**
 * What to serve for a key: `mcp:write` implies `mcp:read`; a key with
 * neither is an SDK key. `configured` (MUSHI_SCOPES) is the upper bound.
 * Scopes that could not be read (null) serve the read tools only.
 */
export function decideScopes(keyScopes: string[] | null, configured: readonly McpScope[]): ScopeDecision {
  if (keyScopes === null) return { kind: 'serve', scopes: configured.filter((s) => s === 'mcp:read'), unread: true }
  const granted = new Set<McpScope>()
  if (keyScopes.includes('mcp:write')) {
    granted.add('mcp:read')
    granted.add('mcp:write')
  } else if (keyScopes.includes('mcp:read')) {
    granted.add('mcp:read')
  }
  if (granted.size === 0) return { kind: 'sdk-key', keyScopes }
  return { kind: 'serve', scopes: configured.filter((s) => granted.has(s)) }
}

export type KeyChoice =
  | { kind: 'serve'; apiKey: string; scopes: readonly McpScope[]; unread?: true; usedSavedKey: boolean }
  | {
      kind: 'sdk-key'
      keyScopes: string[]
      /** Why the key saved by `mushi login` was not used instead. */
      savedKey: 'none' | 'unread' | 'sdk-key' | 'other-project'
    }

/**
 * Which key to serve with, and what it may do. The configured key is used
 * unless the server says it is an SDK key and the saved key is known to read
 * the same project: a check that fails (offline) never changes the key.
 */
export async function chooseKey(opts: {
  apiEndpoint: string
  apiKey: string
  /** The key `mushi login` saved for this server, when another one is configured. */
  savedKey: string
  projectId?: string
  /** MUSHI_SCOPES, or every scope: the upper bound. */
  configured: readonly McpScope[]
  /** MUSHI_SCOPES was set, so the key's scopes need no question unless there is a saved key to fall back to. */
  scopesGiven: boolean
  fetch?: typeof fetch
}): Promise<KeyChoice> {
  const { apiKey, savedKey, configured, scopesGiven } = opts
  const ask = { apiEndpoint: opts.apiEndpoint, projectId: opts.projectId, fetch: opts.fetch }
  const asConfigured: KeyChoice = { kind: 'serve', apiKey, scopes: configured, usedSavedKey: false }
  if (scopesGiven && !savedKey) return asConfigured
  const own = decideScopes(await fetchKeyScopes({ ...ask, apiKey }), configured)
  if (own.kind === 'serve') {
    if (own.unread && scopesGiven) return asConfigured
    return { ...own, apiKey, usedSavedKey: false }
  }
  if (!savedKey) return { ...own, savedKey: 'none' }
  const saved = await fetchKeyIdentity({ ...ask, apiKey: savedKey })
  if (!saved) return { ...own, savedKey: 'unread' }
  // A project key answers for its own project, whatever project was asked for.
  if (opts.projectId && saved.projectId && saved.projectId !== opts.projectId) return { ...own, savedKey: 'other-project' }
  const decision = decideScopes(saved.scopes, configured)
  if (decision.kind === 'sdk-key') return { ...own, savedKey: 'sdk-key' }
  return { ...decision, apiKey: savedKey, usedSavedKey: true }
}

/** The project the key is for, so the fix can be one exact command, and what is wrong with the saved key. */
export interface SdkKeyFixContext {
  projectId?: string
  savedKey?: 'none' | 'unread' | 'sdk-key' | 'other-project'
}

const SAVED_KEY_SAYS: Record<'unread' | 'sdk-key' | 'other-project', string> = {
  unread: 'The key saved by `mushi login` could not be checked either: it was removed, or the API did not answer. ',
  'sdk-key': 'The key saved by `mushi login` cannot read reports either. ',
  'other-project': 'The key saved by `mushi login` is for another app. ',
}

const savedKeyLine = (ctx: SdkKeyFixContext): string => (ctx.savedKey && ctx.savedKey !== 'none' ? SAVED_KEY_SAYS[ctx.savedKey] : '')

/**
 * The one command that fixes an SDK key: `login` mints a report:write +
 * mcp:read key through a browser approval and saves it to the CLI config,
 * which this server uses when MUSHI_API_KEY is unset or cannot read.
 */
function mcpKeyLoginCommand(projectId?: string): string {
  return `npx mushi-mushi login${projectId ? ` --project-id ${projectId}` : ''}`
}

/** The copy-paste fix for an SDK key. */
export function sdkKeyNextAction(consoleUrl: string, ctx: SdkKeyFixContext = {}): string {
  const command = mcpKeyLoginCommand(ctx.projectId)
  return (
    `${savedKeyLine(ctx)}Run \`${command}\` (approve in the browser; it saves a key that can read reports), ` +
    'then restart this server: it uses the saved key when MUSHI_API_KEY cannot read. ' +
    `Or mint an MCP key in the console (${consoleUrl}/mcp → "Mint mcp:read key") and put it in MUSHI_API_KEY.`
  )
}

/** The stderr report and diagnose_setup detail for an SDK key. */
export function sdkKeyReport(keyScopes: string[], consoleUrl: string, ctx: SdkKeyFixContext = {}): string {
  const held = keyScopes.length > 0 ? keyScopes.join(', ') : 'none'
  const saved = savedKeyLine(ctx).trim()
  return [
    '',
    `[mushi-mcp] This API key has scopes: ${held}. It can send bug reports (the SDK key) but not read them,`,
    '            so the MCP tools would all be refused. Serving setup mode.',
    ...(saved ? [`            ${saved}`] : []),
    '            Fix (one command, approve in the browser):',
    '',
    `              ${mcpKeyLoginCommand(ctx.projectId)}`,
    '',
    '            then restart this server: it uses the saved key when MUSHI_API_KEY cannot read.',
    `            Or mint an MCP key in the console (${consoleUrl}/mcp → "Mint mcp:read key") and put it in MUSHI_API_KEY.`,
    '',
  ].join('\n')
}
