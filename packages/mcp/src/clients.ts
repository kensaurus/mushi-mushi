// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/mcp/src/clients.ts
 * PURPOSE: Shared, pure (React-free) client registry + install-config builders for
 *          every supported AI agent / IDE client.
 *
 * OVERVIEW:
 * - Exports `MCP_CLIENTS: McpClientDef[]` — one entry per supported client.
 * - Each entry carries metadata (id, label, method, transport) and a pure `build()`
 *   function that returns the install artifact (deeplink URL, JSON config, or CLI command).
 * - Both the admin console ConnectStudio and the public docs /connect landing consume
 *   this module — the single source of truth so the two surfaces never drift.
 *
 * DEPENDENCIES:
 * - feature-groups.ts  (DEFAULT_FEATURE_GROUPS, featuresQueryString, appendFeaturesToUrl)
 * - branding.ts        (MUSHI_ICON_PNG_URL)
 *
 * USAGE:
 *   import { MCP_CLIENTS } from '@mushi-mushi/mcp/clients'
 *   const cursor = MCP_CLIENTS.find(c => c.id === 'cursor')!
 *   const result = cursor.build({ projectId, projectName, apiKey, endpoint, mcpHttpUrl })
 *   // result.kind === 'deeplink' → window.open(result.url)
 *
 * CLIENT INSTALL MATRIX (verified Jun 2026):
 * - cursor / vscode / vscode-insiders  — one-click deeplink
 * - windsurf                           — copy-config to ~/.codeium/windsurf/mcp_config.json
 *                                        (uses `serverUrl`, NOT `url` — common footgun)
 * - cline                              — copy-config to cline_mcp_settings.json
 * - claude-code                        — CLI command: claude mcp add --transport http …
 *                                        (`oauthDefault`: consoles show the keyless
 *                                        buildOAuthInstall() command first; build()
 *                                        is the key variant for CI or headless use)
 * - claude-desktop                     — copy-config to claude_desktop_config.json
 * - zed                                — copy-config to ~/.config/zed/settings.json
 * - any                                — hosted Streamable HTTP URL + Bearer key
 * - lovable                            — custom MCP connector in Lovable: the hosted
 *                                        URL with OAuth sign-in, no key (keyless)
 * - buildOAuthInstall()                — keyless variant of cursor / vscode(-insiders) /
 *                                        claude-code / windsurf / any for public pages
 *                                        (URL only, the client's OAuth sign-in runs)
 *
 * NOTES:
 * - All builders are pure functions — no side-effects, no DOM, no React.
 * - Cursor base64-encodes the config object without a `name` key in the payload.
 * - VS Code includes `type:'stdio'` in the config and `name` as a separate query param.
 * - Windsurf uses `serverUrl` for remote HTTP (NOT `url`) — encoding both would break it.
 * - The `cliIde` field drives `mushi setup --ide <cliIde>` in the CLI lane.
 */

import {
  DEFAULT_FEATURE_GROUPS,
  appendFeaturesToUrl,
  featuresQueryString,
  type FeatureGroup,
} from './feature-groups.js'
import { MUSHI_ICON_PNG_URL } from './branding.js'

/**
 * npm spec written into persistent MCP configs (mcp.json, settings.json): a
 * caret range on the current minor (`^0.33` = 0.33.x). Editors get patch
 * fixes without a config edit, and a 0.x minor, which may break, still needs
 * one. Never `@latest`: that is the supply-chain and cold-start risk. Synced
 * to package.json by `scripts/sync-mcp-pin.mjs` — never hand-edit the version.
 */
export const MCP_PIN_SPEC = '@mushi-mushi/mcp@^0.34'

/** A caret minor range (`^0.33`) or an exact version (`0.33.1`); never a tag. */
const PIN_SPEC_RE = /^@mushi-mushi\/mcp@(?:\^\d+\.\d+|\d+\.\d+\.\d+)$/

/** A caller-supplied pin when it is a range or exact published spec, else the build pin. */
function pinOf(pinSpec: string | undefined): string {
  return pinSpec && PIN_SPEC_RE.test(pinSpec) ? pinSpec : MCP_PIN_SPEC
}

// ─── Internal config shapes ────────────────────────────────────────────────────

interface StdioConfig {
  command: string
  args: string[]
  env: Record<string, string>
  icon?: string
}

interface HttpConfig {
  type: 'http'
  url: string
  headers: Record<string, string>
  icon?: string
}

/** Windsurf remote HTTP config — identical to HttpConfig except the key is `serverUrl`. */
interface WindsurfHttpConfig {
  type: 'http'
  serverUrl: string
  headers: Record<string, string>
  icon?: string
}

// ─── Public types ──────────────────────────────────────────────────────────────

export type McpClientId =
  | 'cursor'
  | 'vscode'
  | 'vscode-insiders'
  | 'windsurf'
  | 'cline'
  | 'claude-code'
  | 'claude-desktop'
  | 'zed'
  | 'any'
  | 'lovable'
  | 'claude'

/** The install method determines which UI treatment the console/docs page renders. */
export type McpInstallMethod = 'deeplink' | 'config-json' | 'cli-command' | 'remote-url'

export interface McpBuildInput {
  /** Mushi project UUID — optional when building org-level configs. */
  projectId?: string
  projectName: string
  apiKey: string
  /** Supabase edge function base URL (`MUSHI_API_ENDPOINT`). */
  endpoint: string
  /** Hosted Streamable HTTP MCP URL (`RESOLVED_MCP_HTTP_URL`). */
  mcpHttpUrl: string
  /**
   * Restrict the exposed tool groups. Omitted → each client's existing default
   * (the lean `DEFAULT_FEATURE_GROUPS` for stdio deeplinks; all tools for the
   * config-json clients that historically set no `MUSHI_FEATURES`). The public
   * keyless demo passes an explicit read-only subset here.
   */
  features?: readonly FeatureGroup[]
  /**
   * Hosted HTTP transport only: append `?read_only=1` so the server hides and
   * blocks write tools regardless of key scope. Used by the public demo on top
   * of an `mcp:read` key for defence in depth. No-op for stdio configs.
   */
  readOnly?: boolean
  /**
   * The `@mushi-mushi/mcp@x.y.z` spec to write into stdio configs. The console
   * passes the published version from the sdk_versions catalog, so a release
   * reaches its install buttons without a console redeploy. Anything that is
   * not an exact `@mushi-mushi/mcp@<semver>` falls back to MCP_PIN_SPEC.
   */
  pinSpec?: string
}

export type McpBuildResult =
  | { kind: 'deeplink'; url: string }
  | { kind: 'config'; filePath: string; json: string }
  | { kind: 'command'; text: string }
  | { kind: 'remote-url'; url: string; headerSnippet: string; steps?: string[] }

export interface McpClientDef {
  id: McpClientId
  label: string
  /** Short description shown in the client picker. */
  description: string
  method: McpInstallMethod
  transport: 'stdio' | 'http'
  /** Drives `mushi setup --ide <cliIde>` in the CLI lane. */
  cliIde?: 'cursor' | 'claude' | 'continue' | 'zed'
  /**
   * The client signs in with OAuth on first use, so no key is minted or
   * written (Lovable's custom connector). `build` ignores `apiKey`.
   */
  keyless?: boolean
  /**
   * The client can sign in with OAuth, and that is the install a signed-in
   * surface should lead with: `buildOAuthInstall(id, …)`, no key minted, no
   * header. `build` stays the key variant, for CI or headless use where no
   * browser can open. Only set on ids in MCP_OAUTH_CLIENT_IDS.
   */
  oauthDefault?: boolean
  build(input: McpBuildInput): McpBuildResult
}

/**
 * Lovable's custom connector needs the kensaur.us hosted MCP URL: its host
 * root serves the OAuth metadata (a supabase.co URL does not). `vibe` keeps
 * the tool list to what a builder uses (docs quickstart/lovable-mcp).
 */
export const LOVABLE_MCP_URL = 'https://kensaur.us/mushi-mushi/hosted-mcp/?features=vibe'

/**
 * Claude's custom connector (claude.ai, Claude Desktop, Claude mobile) needs
 * the kensaur.us hosted MCP URL for the same reason. `chat` lists the
 * read-only investigation tools and makes the connection read-only
 * (ADR 0097, docs quickstart/claude).
 */
export const CLAUDE_CONNECTOR_URL = 'https://kensaur.us/mushi-mushi/hosted-mcp/?features=chat'

// ─── Shared low-level helpers ─────────────────────────────────────────────────

/** Build a stable, unique, human-readable MCP server slug for a project. */
export function projectServerName(projectId: string, projectName: string): string {
  const nameSlug = projectName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 22)
  const idSuffix = projectId.replace(/-/g, '').slice(0, 6)
  return `mushi-${nameSlug}-${idSuffix}`
}

function buildStdioConfigObj(
  projectId: string | undefined,
  apiKey: string,
  apiEndpoint: string,
  features: readonly string[] = DEFAULT_FEATURE_GROUPS,
  pinSpec?: string,
): StdioConfig {
  const env: Record<string, string> = {
    MUSHI_API_ENDPOINT: apiEndpoint,
    MUSHI_API_KEY: apiKey,
    MUSHI_FEATURES: featuresQueryString(features as typeof DEFAULT_FEATURE_GROUPS),
  }
  if (projectId) env.MUSHI_PROJECT_ID = projectId
  return {
    command: 'npx',
    args: ['-y', pinOf(pinSpec)],
    env,
    icon: MUSHI_ICON_PNG_URL,
  }
}

/** Append `?read_only=1` to a hosted MCP URL when the caller requests it. */
function withReadOnly(baseUrl: string, readOnly: boolean | undefined): string {
  if (!readOnly) return baseUrl
  const url = new URL(baseUrl)
  url.searchParams.set('read_only', '1')
  return url.toString()
}

function buildHttpConfigObj(
  projectId: string | undefined,
  apiKey: string,
  mcpHttpUrl: string,
  features: readonly string[] = DEFAULT_FEATURE_GROUPS,
  readOnly = false,
): HttpConfig {
  const url = withReadOnly(
    appendFeaturesToUrl(mcpHttpUrl, features as typeof DEFAULT_FEATURE_GROUPS),
    readOnly,
  )
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'X-Mushi-Api-Key': apiKey,
  }
  if (projectId) headers['X-Mushi-Project-Id'] = projectId
  return { type: 'http', url, headers, icon: MUSHI_ICON_PNG_URL }
}

/** Cursor one-click deeplink — base64-encodes config, no `name` in the payload. */
function encodeCursorDeeplink(name: string, config: StdioConfig | HttpConfig | { url: string }): string {
  const encoded = btoa(JSON.stringify(config))
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(name)}&config=${encodeURIComponent(encoded)}`
}

function toVsCodeConfig(config: StdioConfig | HttpConfig): (StdioConfig & { type: 'stdio' }) | HttpConfig {
  if ('type' in config && config.type === 'http') return config
  return { type: 'stdio', ...config }
}

/** VS Code deeplink — URL-encodes JSON (with type:'stdio'), `name` is a separate query param. */
function encodeVsCodeDeeplink(scheme: 'vscode' | 'vscode-insiders', name: string, config: StdioConfig | HttpConfig): string {
  const withType = toVsCodeConfig(config)
  return `${scheme}:mcp/install?name=${encodeURIComponent(name)}&config=${encodeURIComponent(JSON.stringify(withType))}`
}

// ─── Registry ─────────────────────────────────────────────────────────────────

export const MCP_CLIENTS: McpClientDef[] = [
  // ── Cursor ──────────────────────────────────────────────────────────────────
  {
    id: 'cursor',
    label: 'Cursor',
    description: 'One-click install into your project\'s .cursor/mcp.json',
    method: 'deeplink',
    transport: 'stdio',
    cliIde: 'cursor',
    build({ projectId, projectName, apiKey, endpoint, features, pinSpec }) {
      const name = projectId
        ? projectServerName(projectId, projectName)
        : `mushi-${projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24)}`
      const config = buildStdioConfigObj(projectId, apiKey, endpoint, features, pinSpec)
      return { kind: 'deeplink', url: encodeCursorDeeplink(name, config) }
    },
  },

  // ── VS Code ──────────────────────────────────────────────────────────────────
  {
    id: 'vscode',
    label: 'VS Code',
    description: 'One-click install via VS Code MCP extension',
    method: 'deeplink',
    transport: 'stdio',
    build({ projectId, projectName, apiKey, endpoint, features, pinSpec }) {
      const name = projectId
        ? projectServerName(projectId, projectName)
        : `mushi-${projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24)}`
      const config = buildStdioConfigObj(projectId, apiKey, endpoint, features, pinSpec)
      return { kind: 'deeplink', url: encodeVsCodeDeeplink('vscode', name, config) }
    },
  },

  // ── VS Code Insiders ─────────────────────────────────────────────────────────
  {
    id: 'vscode-insiders',
    label: 'VS Code Insiders',
    description: 'One-click install via VS Code Insiders MCP extension',
    method: 'deeplink',
    transport: 'stdio',
    build({ projectId, projectName, apiKey, endpoint, features, pinSpec }) {
      const name = projectId
        ? projectServerName(projectId, projectName)
        : `mushi-${projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24)}`
      const config = buildStdioConfigObj(projectId, apiKey, endpoint, features, pinSpec)
      return { kind: 'deeplink', url: encodeVsCodeDeeplink('vscode-insiders', name, config) }
    },
  },

  // ── Windsurf ─────────────────────────────────────────────────────────────────
  {
    id: 'windsurf',
    label: 'Windsurf',
    description: 'Copy config into ~/.codeium/windsurf/mcp_config.json',
    method: 'config-json',
    transport: 'http',
    build({ projectId, projectName, apiKey, mcpHttpUrl, features, readOnly }) {
      const name = projectId
        ? projectServerName(projectId, projectName)
        : `mushi-${projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24)}`
      const url = withReadOnly(
        appendFeaturesToUrl(mcpHttpUrl, features ?? DEFAULT_FEATURE_GROUPS),
        readOnly,
      )
      const headers: Record<string, string> = {
        Authorization: `Bearer ${apiKey}`,
        'X-Mushi-Api-Key': apiKey,
      }
      if (projectId) headers['X-Mushi-Project-Id'] = projectId
      // Windsurf uses `serverUrl` (NOT `url`) — this is a common footgun.
      const windsurfConfig: WindsurfHttpConfig = { type: 'http', serverUrl: url, headers }
      const configJson = JSON.stringify(
        { mcpServers: { [name]: windsurfConfig } },
        null,
        2,
      )
      return {
        kind: 'config',
        filePath: '~/.codeium/windsurf/mcp_config.json',
        json: configJson,
      }
    },
  },

  // ── Cline ────────────────────────────────────────────────────────────────────
  {
    id: 'cline',
    label: 'Cline',
    description: 'Copy config into cline_mcp_settings.json',
    method: 'config-json',
    transport: 'stdio',
    build({ projectId, projectName, apiKey, endpoint, features, pinSpec }) {
      const name = projectId
        ? projectServerName(projectId, projectName)
        : `mushi-${projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24)}`
      const env: Record<string, string> = {
        MUSHI_API_ENDPOINT: endpoint,
        MUSHI_API_KEY: apiKey,
      }
      if (features) env.MUSHI_FEATURES = featuresQueryString(features)
      if (projectId) env.MUSHI_PROJECT_ID = projectId
      const clineConfig = {
        mcpServers: {
          [name]: { command: 'npx', args: ['-y', pinOf(pinSpec)], env },
        },
      }
      return {
        kind: 'config',
        // Cline stores config in the VS Code extension's globalStorage
        filePath: '~/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json',
        json: JSON.stringify(clineConfig, null, 2),
      }
    },
  },

  // ── Claude Code ──────────────────────────────────────────────────────────────
  {
    id: 'claude-code',
    label: 'Claude Code',
    description: 'One terminal command, then sign in from Claude Code. No key to copy',
    method: 'cli-command',
    transport: 'http',
    cliIde: 'claude',
    // The docs install is URL-only and OAuth. A static Authorization header
    // tells Claude Code that sign-in is not needed, and puts a key in shell
    // history: that variant is for CI or headless use only.
    oauthDefault: true,
    build({ projectId, projectName, apiKey, mcpHttpUrl, features, readOnly }) {
      const name = projectId
        ? projectServerName(projectId, projectName)
        : `mushi-${projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24)}`
      const url = withReadOnly(
        appendFeaturesToUrl(mcpHttpUrl, features ?? DEFAULT_FEATURE_GROUPS),
        readOnly,
      )
      const cmd = `claude mcp add --transport http ${name} "${url}" --header "Authorization: Bearer ${apiKey}"`
      return { kind: 'command', text: cmd }
    },
  },

  // ── Claude (web, Desktop, mobile) ───────────────────────────────────────────
  // A custom connector in Claude's Settings → Connectors, with OAuth: no key to
  // copy. One connector reaches claude.ai, the Desktop app and the mobile app.
  // Steps from docs quickstart/claude (support.claude.com article 11175166).
  {
    id: 'claude',
    label: 'Claude (web, Desktop, mobile)',
    description: `Add Mushi Mushi as a custom connector, then ask Claude "what's broken in my app?"`,
    method: 'remote-url',
    transport: 'http',
    keyless: true,
    build() {
      return {
        kind: 'remote-url',
        url: CLAUDE_CONNECTOR_URL,
        headerSnippet: '',
        steps: [
          'In Claude (web or Desktop), open Customize, then Connectors. Click + Add, then Add custom connector. On Team and Enterprise, an owner adds it once under Organization settings, then Connectors.',
          'Name: Mushi Mushi. Remote MCP server URL: the URL above. Click Continue twice.',
          'Authentication: Sign in now. OAuth client: Register automatically. Click Add.',
          'Sign in to Mushi Mushi, choose the projects Claude may see, and click Approve. You never copy a key.',
          `In a chat, click +, then Connectors, turn Mushi Mushi on and ask: "What's broken in my app right now?" It works in the Claude mobile app too.`,
        ],
      }
    },
  },

  // ── Claude Desktop (local server) ────────────────────────────────────────────
  {
    id: 'claude-desktop',
    label: 'Claude Desktop (local)',
    description: 'Run the server on your computer from claude_desktop_config.json, with a key',
    method: 'config-json',
    transport: 'stdio',
    build({ projectId, projectName, apiKey, endpoint, features, pinSpec }) {
      const name = projectId
        ? projectServerName(projectId, projectName)
        : `mushi-${projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24)}`
      const env: Record<string, string> = {
        MUSHI_API_ENDPOINT: endpoint,
        MUSHI_API_KEY: apiKey,
      }
      if (features) env.MUSHI_FEATURES = featuresQueryString(features)
      if (projectId) env.MUSHI_PROJECT_ID = projectId
      const desktopConfig = {
        mcpServers: {
          [name]: { command: 'npx', args: ['-y', pinOf(pinSpec)], env },
        },
      }
      // macOS: ~/Library/Application Support/Claude/claude_desktop_config.json
      // Windows: %APPDATA%\Claude\claude_desktop_config.json
      return {
        kind: 'config',
        filePath: '~/Library/Application Support/Claude/claude_desktop_config.json',
        json: JSON.stringify(desktopConfig, null, 2),
      }
    },
  },

  // ── Zed ──────────────────────────────────────────────────────────────────────
  {
    id: 'zed',
    label: 'Zed',
    description: 'Copy config into ~/.config/zed/settings.json',
    method: 'config-json',
    transport: 'stdio',
    cliIde: 'zed',
    build({ projectId, projectName, apiKey, endpoint, features, pinSpec }) {
      const name = projectId
        ? projectServerName(projectId, projectName)
        : `mushi-${projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24)}`
      const env: Record<string, string> = {
        MUSHI_API_ENDPOINT: endpoint,
        MUSHI_API_KEY: apiKey,
      }
      if (features) env.MUSHI_FEATURES = featuresQueryString(features)
      if (projectId) env.MUSHI_PROJECT_ID = projectId
      const zedConfig = {
        context_servers: {
          [name]: {
            command: {
              path: 'npx',
              args: ['-y', pinOf(pinSpec)],
              env,
            },
            settings: {},
          },
        },
      }
      return {
        kind: 'config',
        filePath: '~/.config/zed/settings.json',
        json: JSON.stringify(zedConfig, null, 2),
      }
    },
  },

  // ── Any MCP client ───────────────────────────────────────────────────────────
  {
    id: 'any',
    label: 'Any MCP client',
    description: 'Streamable HTTP URL — works with OpenClaw, Hermes, Gemini CLI, ChatGPT, and more',
    method: 'remote-url',
    transport: 'http',
    build({ projectId, apiKey, mcpHttpUrl, features, readOnly }) {
      const url = withReadOnly(
        appendFeaturesToUrl(mcpHttpUrl, features ?? DEFAULT_FEATURE_GROUPS),
        readOnly,
      )
      const headerSnippet = [
        `Authorization: Bearer ${apiKey}`,
        projectId ? `X-Mushi-Project-Id: ${projectId}` : '',
      ]
        .filter(Boolean)
        .join('\n')
      return { kind: 'remote-url', url, headerSnippet }
    },
  },

  // ── Lovable ──────────────────────────────────────────────────────────────────
  // A custom MCP server in Lovable's Connectors, with OAuth: no key to copy.
  // Steps from docs quickstart/lovable-mcp (Lovable docs: integrations/custom-mcp).
  {
    id: 'lovable',
    label: 'Lovable',
    description: 'Add Mushi Mushi as a custom connector, then ask Lovable "what did my users report?"',
    method: 'remote-url',
    transport: 'http',
    keyless: true,
    build() {
      return {
        kind: 'remote-url',
        url: LOVABLE_MCP_URL,
        headerSnippet: '',
        steps: [
          'In Lovable, open Connectors, select Add custom, then MCP server.',
          'Server name: Mushi. Server URL: the URL above. Authentication: OAuth (the default). Click Add & authorize.',
          'Sign in to Mushi Mushi, choose the projects Lovable may see, and click Approve. You never copy a key.',
          'In a project chat, ask: "Using the Mushi connector, what did my users report this week?"',
        ],
      }
    },
  },
]

// ─── OAuth install variant (public surfaces) ──────────────────────────────────
//
// The landing page and the public /connect page cannot hold a key, and a
// static `Authorization` header tells an MCP client that OAuth is not needed,
// so its sign-in never runs. These installs are URL-only: on first use the
// client opens the Mushi consent page, which mints a revocable account key
// for all, selected or one project (ADR 0026). Same entry shape the CLI writes
// (packages/cli/src/mcp-config.ts `buildHostedMcpServerBlock`). The URL must be
// the kensaur.us hosted-mcp URL (MUSHI_CANONICAL_URLS.hostedMcp): its host
// root serves the OAuth metadata, a supabase.co one does not.

/** Clients with a URL-only (OAuth) install. */
export type McpOAuthClientId = 'cursor' | 'vscode' | 'vscode-insiders' | 'windsurf' | 'claude-code' | 'any'

export const MCP_OAUTH_CLIENT_IDS: readonly McpOAuthClientId[] = [
  'cursor',
  'vscode',
  'vscode-insiders',
  'claude-code',
  'windsurf',
  'any',
]

/** Server name written into the client's config by an OAuth install. */
export const MCP_OAUTH_SERVER_NAME = 'mushi'

export interface McpOAuthInstallInput {
  /** Hosted MCP URL that runs the client's own OAuth sign-in. */
  mcpOAuthUrl: string
  /** Defaults to MCP_OAUTH_SERVER_NAME. */
  serverName?: string
}

/**
 * Keyless install artifact for one client. Nothing it returns carries a key
 * or a header; the client's OAuth sign-in supplies the credential.
 */
export function buildOAuthInstall(id: McpOAuthClientId, input: McpOAuthInstallInput): McpBuildResult {
  const name = input.serverName ?? MCP_OAUTH_SERVER_NAME
  const url = input.mcpOAuthUrl
  switch (id) {
    case 'cursor':
      // mcp.json remote entry; the payload is the entry itself, no name.
      return { kind: 'deeplink', url: encodeCursorDeeplink(name, { url }) }
    case 'vscode':
    case 'vscode-insiders':
      // Documented form: vscode:mcp/install?{url-encoded JSON with name}
      // (code.visualstudio.com/api/extension-guides/ai/mcp, read 2026-10-14).
      return { kind: 'deeplink', url: `${id}:mcp/install?${encodeURIComponent(JSON.stringify({ name, type: 'http', url }))}` }
    case 'claude-code':
      return { kind: 'command', text: `claude mcp add --transport http ${name} ${url}` }
    case 'windsurf':
      return {
        kind: 'config',
        filePath: '~/.codeium/windsurf/mcp_config.json',
        // Windsurf reads `serverUrl`, not `url`.
        json: JSON.stringify({ mcpServers: { [name]: { serverUrl: url } } }, null, 2),
      }
    case 'any':
      return { kind: 'remote-url', url, headerSnippet: '' }
  }
}

/** Look up a client by id — throws if not found. */
export function getMcpClient(id: McpClientId): McpClientDef {
  const client = MCP_CLIENTS.find((c) => c.id === id)
  if (!client) throw new Error(`Unknown MCP client id: ${id}`)
  return client
}

// ─── Re-export low-level helpers for consumers that build custom configs ─────

export { buildStdioConfigObj as buildRawStdioConfig, buildHttpConfigObj as buildRawHttpConfig }
