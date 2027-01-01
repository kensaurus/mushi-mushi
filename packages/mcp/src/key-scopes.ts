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
 *
 * A key belongs to one app. When this server's entry names another app, the
 * key is never used in silence: the saved key for that app serves, or setup
 * mode says whose key it is.
 */
import type { McpScope } from './catalog.js'

interface KeyQuestion {
  apiEndpoint: string
  apiKey: string
  projectId?: string
  fetch?: typeof fetch
  timeoutMs?: number
}

/**
 * What GET /v1/sync/whoami says about a key, or null when it cannot be read.
 * @internal Exported for tests only.
 */
export async function fetchKeyIdentity(opts: KeyQuestion): Promise<{ scopes: string[]; projectId?: string } | null> {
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
 * @internal Exported for tests only.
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

/** Why the key saved by `mushi login` was not used instead of the configured one. */
type SavedKeyState = 'none' | 'unread' | 'sdk-key' | 'other-project'

export type KeyChoice =
  | {
      kind: 'serve'
      apiKey: string
      scopes: readonly McpScope[]
      unread?: true
      /** Why the configured key was passed over for the saved one. */
      usedSavedKey?: 'sdk-key' | 'other-project'
      /** The project to work on: the key's own, unless the entry names one. */
      projectId?: string
    }
  | { kind: 'sdk-key'; keyScopes: string[]; savedKey: SavedKeyState; projectId?: string }
  /** The key is for `keyProjectId`, and this server's entry names another project. */
  | { kind: 'other-project'; keyProjectId: string; savedKey: SavedKeyState }

/** Two project ids that are both known and not the same. A value that is not an id is never compared. */
const differs = (a: string | undefined, b: string | undefined): boolean =>
  !!a && !!b && /^[0-9a-f-]{36}$/i.test(a) && a.toLowerCase() !== b.toLowerCase()

/**
 * Which key to serve with, and what it may do. The configured key is used
 * unless the server says it is an SDK key, or the key of another project than
 * the one named, and the saved key is known to read this project: a check that
 * fails (offline) never changes the key.
 */
export async function chooseKey(opts: {
  apiEndpoint: string
  apiKey: string
  /** The key `mushi login` saved for this server, when another one is configured. */
  savedKey: string
  projectId?: string
  /**
   * `projectId` belongs with this key: MUSHI_PROJECT_ID names it, or both come
   * from one saved profile. False when a key from the environment was paired
   * with the project of a saved profile: then the key's own project counts.
   */
  projectNamed: boolean
  /** MUSHI_SCOPES, or every scope: the upper bound. */
  configured: readonly McpScope[]
  /** MUSHI_SCOPES was set, so a failed check leaves those scopes as they are. */
  scopesGiven: boolean
  fetch?: typeof fetch
}): Promise<KeyChoice> {
  const { apiKey, savedKey, configured, scopesGiven, projectId, projectNamed } = opts
  const ask = { apiEndpoint: opts.apiEndpoint, projectId, fetch: opts.fetch }
  const asConfigured: KeyChoice = { kind: 'serve', apiKey, scopes: configured, projectId }
  if (scopesGiven && !savedKey && !projectId) return asConfigured
  const identity = await fetchKeyIdentity({ ...ask, apiKey })
  const own = decideScopes(identity?.scopes ?? null, configured)
  const keyProjectId = identity?.projectId
  const wrongProject = projectNamed && differs(projectId, keyProjectId)
  // The app this server works for: the one named, else the one the configured key belongs to.
  const wanted = projectNamed ? projectId : projectId && (keyProjectId ?? projectId)
  if (own.kind === 'serve' && !wrongProject) {
    if (own.unread && scopesGiven) return asConfigured
    return { ...own, apiKey, projectId: wanted }
  }
  const refused = (state: SavedKeyState): KeyChoice =>
    wrongProject
      ? { kind: 'other-project', keyProjectId: keyProjectId ?? '', savedKey: state }
      : { kind: 'sdk-key', keyScopes: identity?.scopes ?? [], savedKey: state, projectId: wanted }
  if (!savedKey) return refused('none')
  const saved = await fetchKeyIdentity({ ...ask, apiKey: savedKey })
  if (!saved) return refused('unread')
  // A project key answers for its own project, whatever project was asked for.
  if (differs(wanted, saved.projectId)) return refused('other-project')
  const decision = decideScopes(saved.scopes, configured)
  if (decision.kind === 'sdk-key') return refused('sdk-key')
  return { ...decision, apiKey: savedKey, usedSavedKey: wrongProject ? 'other-project' : 'sdk-key', projectId: wanted }
}

/** What a served key may do, for the log. Never the key. */
export function keyKind(choice: { scopes: readonly McpScope[]; unread?: true }): string {
  if (choice.unread) return 'not checked, read tools only'
  return choice.scopes.includes('mcp:write') ? 'reads and writes' : 'read only'
}

/** The project the key is for, so the fix can be one exact command, and what is wrong with the saved key. */
export interface SdkKeyFixContext {
  projectId?: string
  savedKey?: SavedKeyState
  /** Set when the key is for this other project, not for `projectId`. */
  keyProjectId?: string
  /** Where that key came from. */
  keySource?: 'env' | 'cli-config'
}

const SAVED_KEY_SAYS: Record<Exclude<SavedKeyState, 'none'>, string> = {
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

const otherProjectSays = (ctx: SdkKeyFixContext): string =>
  `${ctx.keySource === 'cli-config' ? 'The key saved by \`mushi login\`' : 'The key in MUSHI_API_KEY'} is for another app (project ${ctx.keyProjectId}), ` +
  `and this server is set up for project ${ctx.projectId}.`

/** The copy-paste fix for a key of another app. */
export function otherProjectNextAction(ctx: SdkKeyFixContext): string {
  return (
    `${otherProjectSays(ctx)} No bugs were read, so the two apps are not mixed up. ` +
    `Run \`${mcpKeyLoginCommand(ctx.projectId)}\` (approve in the browser), then restart this server: it uses the saved key for its own app. ` +
    'To work on the other app instead, change MUSHI_PROJECT_ID to its id.'
  )
}

/** The stderr report and diagnose_setup detail for a key of another app. */
export function otherProjectReport(ctx: SdkKeyFixContext): string {
  const saved = ctx.keySource === 'cli-config' ? '' : savedKeyLine(ctx).trim()
  return ['', `[mushi-mcp] ${otherProjectNextAction(ctx)}`, ...(saved ? [`            ${saved}`] : []), '            Serving setup mode.', ''].join('\n')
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
