// SPDX-License-Identifier: MIT
/**
 * Mushi Mushi VS Code extension — registers the Mushi MCP server with VS Code
 * agent mode via the finalized `vscode.lm.registerMcpServerDefinitionProvider`
 * API (VS Code 1.101+).
 *
 * Config/env shapes mirror the canonical builders in
 * `packages/mcp/src/clients.ts` + `feature-groups.ts`. This extension is a
 * standalone Marketplace artifact (published via vsce/ovsx, not npm), so the
 * small shapes are inlined here rather than imported across the workspace —
 * keep them in sync with clients.ts.
 */
import * as vscode from 'vscode'

const PROVIDER_ID = 'mushiMushi'
const SECRET_KEY = 'mushiMushi.apiKey'
const SERVER_LABEL_STDIO = 'Mushi Mushi (npx)'
const SERVER_LABEL_HTTP = 'Mushi Mushi (hosted)'
const VERSION = '0.17.0'
// Pinned MCP npm spec — synced to packages/mcp/package.json by scripts/sync-mcp-pin.mjs.
const MCP_PIN_SPEC = '@mushi-mushi/mcp@^0.37'
const DEFAULT_API = 'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api'
const DEFAULT_MCP = 'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/mcp'

/** Feature subset the read-only demo is locked to (excludes write-heavy groups). */
const DEMO_FEATURES = 'triage,docs'

interface MushiConfig {
  transport: 'stdio' | 'http'
  endpoint: string
  mcpHttpUrl: string
  projectId: string
  features: string
  useDemo: boolean
  demoApiKey: string
}

/**
 * A setting that decides where the saved key is sent: the person's own value
 * or the default, never a project folder's. package.json gives these the
 * `application` scope, which makes VS Code ignore a folder's value; reading
 * only the person's value here keeps the rule if that ever changes.
 */
function personalSetting<T>(cfg: vscode.WorkspaceConfiguration, name: string, fallback: T): T {
  const all = cfg.inspect<T>(name)
  return all?.globalValue ?? all?.defaultValue ?? fallback
}

function readConfig(): MushiConfig {
  const cfg = vscode.workspace.getConfiguration('mushiMushi')
  return {
    transport: personalSetting<'stdio' | 'http'>(cfg, 'transport', 'stdio'),
    endpoint: personalSetting(cfg, 'endpoint', DEFAULT_API),
    mcpHttpUrl: personalSetting(cfg, 'mcpHttpUrl', DEFAULT_MCP),
    projectId: cfg.get<string>('projectId', '').trim(),
    features: cfg.get<string>('features', 'triage,fixes,inventory,setup,docs').trim(),
    useDemo: cfg.get<boolean>('useDemo', false),
    demoApiKey: cfg.get<string>('demoApiKey', '').trim(),
  }
}

function effectiveFeatures(config: MushiConfig): string {
  return config.useDemo ? DEMO_FEATURES : config.features || 'triage,fixes,inventory,setup,docs'
}

function buildHttpUri(config: MushiConfig): vscode.Uri {
  const base = vscode.Uri.parse(config.mcpHttpUrl)
  const params = new URLSearchParams()
  params.set('features', effectiveFeatures(config))
  if (config.useDemo) params.set('read_only', '1')
  return base.with({ query: params.toString() })
}

function buildStdioEnv(config: MushiConfig, apiKey: string): Record<string, string> {
  const env: Record<string, string> = {
    MUSHI_API_ENDPOINT: config.endpoint,
    MUSHI_API_KEY: apiKey,
    MUSHI_FEATURES: effectiveFeatures(config),
  }
  if (config.projectId) env.MUSHI_PROJECT_ID = config.projectId
  return env
}

function buildHttpHeaders(config: MushiConfig, apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'X-Mushi-Api-Key': apiKey,
  }
  if (config.projectId) headers['X-Mushi-Project-Id'] = config.projectId
  return headers
}

/**
 * Build the definition for the configured transport. Key may be empty here —
 * the editor calls `provideMcpServerDefinitions` eagerly and we must not block
 * on user input. The real key is injected in `resolveMcpServerDefinition`.
 */
function buildDefinition(config: MushiConfig, apiKey: string): vscode.McpServerDefinition {
  if (config.transport === 'http') {
    return new vscode.McpHttpServerDefinition(
      SERVER_LABEL_HTTP,
      buildHttpUri(config),
      buildHttpHeaders(config, apiKey),
      VERSION,
    )
  }
  return new vscode.McpStdioServerDefinition(
    SERVER_LABEL_STDIO,
    'npx',
    ['-y', MCP_PIN_SPEC],
    buildStdioEnv(config, apiKey),
    VERSION,
  )
}

/**
 * This machine, by name or address: localhost, 127.0.0.0/8
 * and ::1. A copy of the CLI's rule (packages/cli/src/endpoint.ts).
 */
function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  // Only `localhost` itself: a `*.localhost` name can reach DNS where no local resolver maps it.
  if (host === 'localhost') return true
  if (host === '[::1]') return true
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  return !!v4 && v4[1] === '127' && v4.slice(1).every((o) => Number(o) <= 255)
}

/**
 * A machine on the private network: RFC 1918 IPv4, `*.local` or
 * `host.docker.internal`. A copy of the CLI's privateNetworkHost.
 */
function privateNetworkHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  if (host === 'host.docker.internal' || host.endsWith('.local')) return true
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (!v4 || !v4.slice(1).every((o) => Number(o) <= 255)) return false
  const [a, b] = [Number(v4[1]), Number(v4[2])]
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}

const warnedServers = new Set<string>()

/**
 * The server (scheme, host and port) the key goes to with this config; ''
 * when the address is not a URL, or is plain http:// to another machine
 * (the key would travel unencrypted). Then no key is sent. Plain http:// to
 * a private-network address is allowed when VS Code was started with
 * MUSHI_ALLOW_INSECURE_HTTP=1, with a warning.
 */
function serverOf(address: string): string {
  try {
    const u = new URL(address)
    if (u.protocol === 'https:' || (u.protocol === 'http:' && isLoopbackHost(u.hostname))) return u.origin
    if (u.protocol === 'http:' && privateNetworkHost(u.hostname) && process.env.MUSHI_ALLOW_INSECURE_HTTP === '1') {
      if (!warnedServers.has(u.origin)) {
        warnedServers.add(u.origin)
        void vscode.window.showWarningMessage(`Mushi Mushi: sending your key to ${u.origin} over plain http:// (MUSHI_ALLOW_INSECURE_HTTP=1); anyone on that network can read it.`)
      }
      return u.origin
    }
    return ''
  } catch {
    return ''
  }
}

const NOT_KEY_SAFE =
  'the server address in your settings is not an https:// URL (plain http:// works only for this machine: localhost, 127.0.0.1, [::1]; for a private-network address, start VS Code with MUSHI_ALLOW_INSECURE_HTTP=1)'

function keyDestination(config: MushiConfig): string {
  return serverOf(config.transport === 'http' ? config.mcpHttpUrl : config.endpoint)
}

interface SavedKey {
  key: string
  /** The server the key was saved for. */
  server: string
}

/** The stored key. One saved before the server was kept with it is plain text and belongs to Mushi Mushi Cloud. */
async function readSavedKey(context: vscode.ExtensionContext): Promise<SavedKey | null> {
  const raw = await context.secrets.get(SECRET_KEY)
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as Partial<SavedKey> | null
    if (v && typeof v.key === 'string' && typeof v.server === 'string') return { key: v.key, server: v.server }
  } catch {
    // plain text
  }
  return { key: raw, server: serverOf(DEFAULT_API) }
}

async function saveKey(context: vscode.ExtensionContext, saved: SavedKey): Promise<void> {
  await context.secrets.store(SECRET_KEY, JSON.stringify(saved))
}

/** The stored key when it was saved for the server this config sends it to. */
async function savedKeyFor(context: vscode.ExtensionContext, config: MushiConfig): Promise<string> {
  const saved = await readSavedKey(context)
  const server = keyDestination(config)
  return saved && server !== '' && saved.server === server ? saved.key : ''
}

/** Resolve the API key without prompting (demo key or stored secret). */
async function peekApiKey(context: vscode.ExtensionContext, config: MushiConfig): Promise<string> {
  if (!keyDestination(config)) return ''
  if (config.useDemo) return config.demoApiKey
  return savedKeyFor(context, config)
}

/** Ask for a key for `server` and store it with that server. Returns '' on cancel. */
async function askForKey(context: vscode.ExtensionContext, server: string, prompt: string): Promise<string> {
  const entered = await vscode.window.showInputBox({
    title: 'Mushi Mushi API key',
    prompt,
    password: true,
    ignoreFocusOut: true,
    placeHolder: 'mushi_...',
  })
  const key = entered?.trim()
  if (!key) return ''
  await saveKey(context, { key, server })
  return key
}

/** Resolve the API key, prompting + persisting if needed. Returns '' on cancel. */
async function ensureApiKey(context: vscode.ExtensionContext, config: MushiConfig): Promise<string> {
  const server = keyDestination(config)
  if (!server) {
    void vscode.window.showErrorMessage(`Mushi Mushi: ${NOT_KEY_SAFE}, so no key is sent.`)
    return ''
  }
  if (config.useDemo) {
    if (!config.demoApiKey) {
      void vscode.window.showErrorMessage(
        'Mushi Mushi: "Use demo" is on but no demo key is set. Set `mushiMushi.demoApiKey` or turn off the demo and add your own key.',
      )
    }
    return config.demoApiKey
  }

  const existing = await savedKeyFor(context, config)
  if (existing) return existing
  const other = await readSavedKey(context)
  return askForKey(
    context,
    server,
    other
      ? `Your saved key is for ${other.server}. Paste a key for ${server}; it replaces the saved one. Leave empty to cancel.`
      : 'Paste a Mushi MCP key (Console → Connect & Update → Add to VS Code). Leave empty to cancel.',
  )
}

export function activate(context: vscode.ExtensionContext): void {
  const didChange = new vscode.EventEmitter<void>()
  context.subscriptions.push(didChange)

  const provider: vscode.McpServerDefinitionProvider = {
    onDidChangeMcpServerDefinitions: didChange.event,
    provideMcpServerDefinitions: async () => {
      const config = readConfig()
      const apiKey = await peekApiKey(context, config)
      return [buildDefinition(config, apiKey)]
    },
    resolveMcpServerDefinition: async (server) => {
      const config = readConfig()
      const apiKey = await ensureApiKey(context, config)
      if (!apiKey) return undefined

      if (server instanceof vscode.McpStdioServerDefinition) {
        server.env = buildStdioEnv(config, apiKey)
      } else if (server instanceof vscode.McpHttpServerDefinition) {
        server.uri = buildHttpUri(config)
        server.headers = buildHttpHeaders(config, apiKey)
      }
      return server
    },
  }

  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider(PROVIDER_ID, provider))

  context.subscriptions.push(
    vscode.commands.registerCommand('mushiMushi.setApiKey', async () => {
      const server = keyDestination(readConfig())
      if (!server) {
        void vscode.window.showErrorMessage(`Mushi Mushi: ${NOT_KEY_SAFE}. Fix it first, then set the key.`)
        return
      }
      if (!(await askForKey(context, server, `Paste a Mushi MCP key for ${server}. Stored securely in VS Code SecretStorage.`))) return
      didChange.fire()
      void vscode.window.showInformationMessage('Mushi Mushi: API key saved. Refresh MCP servers to connect.')
    }),
  )

  context.subscriptions.push(
    vscode.commands.registerCommand('mushiMushi.clearApiKey', async () => {
      await context.secrets.delete(SECRET_KEY)
      didChange.fire()
      void vscode.window.showInformationMessage('Mushi Mushi: API key cleared.')
    }),
  )

  context.subscriptions.push(
    vscode.commands.registerCommand('mushiMushi.useDemo', async () => {
      await vscode.workspace
        .getConfiguration('mushiMushi')
        .update('useDemo', true, vscode.ConfigurationTarget.Global)
      didChange.fire()
      void vscode.window.showInformationMessage(
        'Mushi Mushi: read-only demo enabled. Refresh MCP servers to try it (no signup).',
      )
    }),
  )

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('mushiMushi')) didChange.fire()
    }),
  )
}

export function deactivate(): void {
  // no-op — subscriptions are disposed by VS Code via context.subscriptions
}
