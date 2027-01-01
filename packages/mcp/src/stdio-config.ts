/**
 * FILE: packages/mcp/src/stdio-config.ts
 * PURPOSE: Where the stdio binary's credentials come from, and what it says
 *          when there are none. Pure (no process access) so every branch is
 *          unit-tested; src/index.ts passes in `process.env` and the parsed
 *          CLI config.
 *
 *          A client that does not expand variables in its config hands the
 *          server the literal text `${MUSHI_API_KEY}`. That string used to be
 *          sent to the API as the key, and every tool failed with an auth
 *          error that never mentioned the config. A placeholder now counts as
 *          unset, and the setup-mode report names the client-side fix.
 */

/** What `mushi login` wrote, as read by src/index.ts. */
export interface CliConfigSnapshot {
  apiKey?: string
  projectId?: string
  endpoint?: string
  /** The server `apiKey` was saved for, when the CLI's endpoint was changed afterwards (packages/cli/src/config.ts). */
  apiKeyEndpoint?: string
  /** Absolute path that was checked — quoted verbatim in the report. */
  path: string
  /** True when the file existed and parsed (it may still lack an apiKey). */
  found: boolean
  /** The profile read, when the file holds several. */
  profile?: string
}

const isRow = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The saved sign-in in the CLI's parsed config file. `mushi login` writes
 * named profiles (`{ version: 2, activeProfile, profiles }`); an older file is
 * flat and is the `default` profile. This server read only the flat shape, so
 * on a machine with profiles it found no key at all (2027-01-01).
 *
 * The profile is the CLI's choice (packages/cli/src/config.ts
 * resolveProfileName: MUSHI_PROFILE, then activeProfile, then `default`), with
 * one addition: when this server's entry names a project and the active
 * profile is for another one, the profile saved for that project is used. A
 * MUSHI_PROFILE that does not exist is never replaced by another profile.
 */
export function cliConfigFrom(
  parsed: unknown,
  path: string,
  env: Readonly<Record<string, string | undefined>>,
): CliConfigSnapshot {
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : undefined)
  const snapshot = (row: Record<string, unknown>, profile?: string): CliConfigSnapshot => ({
    apiKey: text(row.apiKey),
    projectId: text(row.projectId),
    endpoint: text(row.endpoint),
    apiKeyEndpoint: text(row.apiKeyEndpoint),
    path,
    found: true,
    ...(profile ? { profile } : {}),
  })
  const file = isRow(parsed) ? parsed : {}
  const named = env.MUSHI_PROFILE?.trim()
  if (!isRow(file.profiles)) return named && named !== 'default' ? snapshot({}, named) : snapshot(file)
  const profiles = Object.entries(file.profiles).filter((entry): entry is [string, Record<string, unknown>] => isRow(entry[1]))
  const rowOf = (name: string) => profiles.find(([n]) => n === name)?.[1]
  const active = named || text(file.activeProfile) || 'default'
  const project = env.MUSHI_PROJECT_ID?.trim()
  const forProject =
    !named && project && rowOf(active)?.projectId !== project
      ? profiles.find(([, row]) => row.projectId === project && text(row.apiKey))?.[0]
      : undefined
  const name = forProject ?? active
  return snapshot(rowOf(name) ?? {}, name)
}

/** Where the saved key is, for a message: the file, and the profile when it has several. Never the key. */
export function savedKeyPlace(cli: CliConfigSnapshot): string {
  return cli.profile ? `${cli.path} (profile "${cli.profile}")` : cli.path
}

/** The env vars this binary reads credentials and routing from. */
type CredentialEnvVar = 'MUSHI_API_KEY' | 'MUSHI_PROJECT_ID' | 'MUSHI_API_ENDPOINT'

/**
 * True when `value` is a variable reference the MCP client passed through
 * unexpanded: `${VAR}`, `${env:VAR}`, `${input:id}`, `${VAR:-default}`,
 * `$VAR`, `%VAR%` or `{{VAR}}`. No Mushi key, UUID or URL has any of these
 * shapes, so a match is never a real value.
 */
function isUnexpandedPlaceholder(value: string): boolean {
  const v = value.trim()
  return (
    /^\$\{[^}]*\}$/.test(v) ||
    /^\$[A-Za-z_][A-Za-z0-9_]*$/.test(v) ||
    /^%[A-Za-z_][A-Za-z0-9_]*%$/.test(v) ||
    /^\{\{[^}]*\}\}$/.test(v)
  )
}

export interface ResolvedStdioCredentials {
  apiKey: string
  projectId: string
  endpoint: string
  /**
   * False when the key comes from the environment and the project only from the
   * saved sign-in: the two may be for different apps.
   */
  projectNamed: boolean
  /** Where the key came from — '' when there is none. */
  apiKeySource: 'env' | 'cli-config' | ''
  /** Env vars whose value was an unexpanded placeholder, with that literal value. */
  placeholders: Array<{ name: CredentialEnvVar; value: string }>
  /**
   * Set when the configured endpoint is not https:// (or http:// to this machine). `endpoint` is then
   * '' — the key is never sent anywhere, and never to the default endpoint
   * instead of the one the operator meant.
   */
  endpointError: string | null
  /** Set when MUSHI_ALLOW_INSECURE_HTTP=1 lets the key go over plain http:// to a private-network address. */
  endpointWarning: string | null
  /**
   * Set when the CLI config has a key for another server than `endpoint`. The
   * key is then left out: it goes only to the server it was saved for.
   */
  savedKeyFor: string | null
  /**
   * The CLI's saved key for this same server when MUSHI_API_KEY is set to
   * another one, else ''. key-scopes.ts chooseKey uses it when the env key
   * turns out to be an SDK key.
   */
  savedKey: string
}

/** Whether two addresses are the same server (scheme, host and port). */
function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return false
  }
}

/**
 * This machine, by name or address: localhost, 127.0.0.0/8
 * and ::1. A copy of the CLI's rule (packages/cli/src/endpoint.ts); both are
 * held to the same cases by their tests.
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

/**
 * Whether the key may be sent to `value`: `safe` for an https: URL or http:
 * to this machine; `lan` for http: to the private network, allowed only with
 * MUSHI_ALLOW_INSECURE_HTTP=1; `no` otherwise (plain http: to a public host
 * would carry the key unencrypted).
 * @internal Exported for tests only.
 */
export function endpointKeySafety(value: string): 'safe' | 'lan' | 'no' {
  try {
    const u = new URL(value)
    if (u.protocol === 'https:' || (u.protocol === 'http:' && isLoopbackHost(u.hostname))) return 'safe'
    return u.protocol === 'http:' && privateNetworkHost(u.hostname) ? 'lan' : 'no'
  } catch {
    return 'no'
  }
}

/**
 * The only endpoints the key may be sent to without the switch: an https:
 * URL, or http: to this machine.
 * @internal Exported for tests only.
 */
export function isKeySafeEndpoint(value: string): boolean {
  return endpointKeySafety(value) === 'safe'
}

/**
 * Precedence: env var → CLI config → default. An empty env value falls
 * through (manifest configs use `${MUSHI_API_KEY:-}`, which expands to '' when
 * unset), and so does an unexpanded placeholder — it is never a usable value.
 * A configured endpoint that is not https:// (or http:// to this machine) is
 * an error, not a reason to fall back. The CLI config's key is used only for the server it was saved
 * for; a key in the env goes with whatever address is configured.
 */
export function resolveStdioCredentials(
  env: Readonly<Record<string, string | undefined>>,
  cli: CliConfigSnapshot,
  defaultEndpoint: string,
): ResolvedStdioCredentials {
  const placeholders: ResolvedStdioCredentials['placeholders'] = []
  const fromEnv = (name: CredentialEnvVar): string => {
    const raw = env[name]?.trim() ?? ''
    if (raw && isUnexpandedPlaceholder(raw)) {
      placeholders.push({ name, value: raw })
      return ''
    }
    return raw
  }
  const envKey = fromEnv('MUSHI_API_KEY')
  const envProject = fromEnv('MUSHI_PROJECT_ID')
  const envEndpoint = fromEnv('MUSHI_API_ENDPOINT')
  const cliKey = cli.apiKey?.trim() ?? ''
  const cliEndpoint = cli.endpoint?.trim() ?? ''
  const configured = envEndpoint || cliEndpoint
  const safety = configured ? endpointKeySafety(configured) : 'safe'
  const allowLan = safety === 'lan' && env.MUSHI_ALLOW_INSECURE_HTTP === '1'
  const endpointError =
    safety !== 'safe' && !allowLan
      ? `${envEndpoint ? 'MUSHI_API_ENDPOINT' : `"endpoint" in ${cli.path}`} is not an https:// URL (plain http:// works only for this machine: localhost, 127.0.0.1, [::1]` +
        `${safety === 'lan' ? '; for this private-network address set MUSHI_ALLOW_INSECURE_HTTP=1 in the server\'s env block' : ''}): ${JSON.stringify(configured.slice(0, 200))}`
      : null
  const endpointWarning = allowLan
    ? `Sending the key to ${configured.slice(0, 200)} over plain http:// (MUSHI_ALLOW_INSECURE_HTTP=1); anyone on that network can read it.`
    : null
  const endpoint = endpointError ? '' : configured || defaultEndpoint
  const keyServer = cli.apiKeyEndpoint?.trim() || cliEndpoint || defaultEndpoint
  const keyIsForThisServer = !!endpoint && sameOrigin(endpoint, keyServer)
  const savedKeyFor = !envKey && cliKey && endpoint && !keyIsForThisServer ? keyServer : null
  const usableCliKey = savedKeyFor ? '' : cliKey
  return {
    apiKey: envKey || usableCliKey,
    projectId: envProject || cli.projectId?.trim() || '',
    projectNamed: !!envProject || (!envKey && !!cli.projectId?.trim()),
    endpoint,
    apiKeySource: envKey ? 'env' : usableCliKey ? 'cli-config' : '',
    placeholders,
    endpointError,
    endpointWarning,
    savedKeyFor,
    savedKey: envKey && cliKey !== envKey && keyIsForThisServer ? cliKey : '',
  }
}

/**
 * How to fix a placeholder, per client. Clients differ in the syntax they
 * expand, and one of them expands none, so the report names each.
 */
export function placeholderFixLines(placeholders: ResolvedStdioCredentials['placeholders']): string[] {
  if (placeholders.length === 0) return []
  return [
    '  Your MCP client did not expand the variable reference in its config, so the server',
    '  received the literal text instead of a value:',
    ...placeholders.map(({ name, value }) => `    ${name} = ${value}`),
    '',
    '  Fix it in the MCP client config (not in your shell):',
    '    • Claude Desktop does not expand variables — put the key itself in the "env" block.',
    '    • Cursor and VS Code expand ${env:MUSHI_API_KEY} (not ${MUSHI_API_KEY}).',
    '    • Claude Code expands ${MUSHI_API_KEY} in .mcp.json when it is set in the shell',
    '      that launched it.',
    '    • Or drop the variable from the "env" block and run `mushi login` — the server then',
    '      reads the key from the CLI config file that command writes.',
  ]
}

export interface MissingKeyReportInput {
  env: Readonly<Record<string, string | undefined>>
  cli: CliConfigSnapshot
  resolved: ResolvedStdioCredentials
}

/**
 * Everything an operator needs to fix a missing key, printed as one block on
 * stderr and returned by setup mode's diagnose_setup. It says WHICH file was
 * checked and WHERE the env block lives, so a config written under another
 * XDG root, a key set in the shell instead of the client's `env` block, a
 * file without an `apiKey` field, and an unexpanded `${…}` all read
 * differently in the client's log pane.
 */
export function missingApiKeyReport({ env, cli, resolved }: MissingKeyReportInput): string {
  const keyPlaceholder = resolved.placeholders.find((p) => p.name === 'MUSHI_API_KEY')
  const envState =
    env.MUSHI_API_KEY === undefined
      ? 'not set'
      : keyPlaceholder
        ? `set to the unexpanded placeholder ${keyPlaceholder.value}`
        : env.MUSHI_API_KEY.trim() === ''
          ? 'set but empty'
          : 'set'
  const cliState = !cli.found
    ? 'no file at this path'
    : resolved.savedKeyFor
      ? `has a key for ${resolved.savedKeyFor}, which is not sent to ${resolved.endpoint}`
      : cli.apiKey
      ? 'present'
      : cli.profile
        ? `no key in profile "${cli.profile}"`
        : 'file exists but has no "apiKey" field'
  const endpointEnv = env.MUSHI_API_ENDPOINT?.trim()
  const placeholderLines = placeholderFixLines(resolved.placeholders)
  return [
    '',
    '[mushi-mcp] No API key — serving setup mode: only search_mushi_docs, get_mushi_doc and',
    '            diagnose_setup are available until a key is configured.',
    '',
    '  Sources checked, in precedence order:',
    `    1. env MUSHI_API_KEY        → ${envState}`,
    `    2. CLI config file          → ${cliState}`,
    `       ${cli.path}`,
    '',
    ...(placeholderLines.length > 0 ? [...placeholderLines, ''] : []),
    '  Fix either one:',
    resolved.savedKeyFor
      ? `    • Run \`mushi login --endpoint ${resolved.endpoint}\` to sign in to that server, or`
      : '    • Run `mushi login` (writes the config file above), or',
    '    • Add the key to the "env" block of your MCP client config',
    '      (.cursor/mcp.json · claude_desktop_config.json · .vscode/mcp.json):',
    '',
    '        { "mcpServers": { "mushi-mushi": {',
    '            "command": "npx", "args": ["-y", "@mushi-mushi/mcp"],',
    '            "env": { "MUSHI_API_KEY": "mushi_…", "MUSHI_PROJECT_ID": "<uuid>" } } } }',
    '',
    '      A key exported in your shell does NOT reach the server: MCP clients',
    '      spawn this process with only the env block they are given.',
    '',
    '  Other env vars this server reads:',
    `    MUSHI_API_ENDPOINT  ${endpointEnv && !isUnexpandedPlaceholder(endpointEnv) ? '= ' + endpointEnv : `unset → ${resolved.endpoint}`}`,
    `    MUSHI_PROJECT_ID    ${resolved.projectId ? '= ' + resolved.projectId : 'unset (account mode)'}`,
    '    MUSHI_SCOPES        optional CSV: mcp:read,mcp:write',
    '    MUSHI_FEATURES      optional CSV of tool groups, or "all"',
    '    MUSHI_MCP_TIMEOUT_MS  optional per-request timeout in ms (default 15000)',
    '',
    '  Mint a key: Console → Manage apps → New key.',
    '',
  ].join('\n')
}
