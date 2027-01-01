/**
 * FILE: packages/cli/src/ai-scan/scan.ts
 * PURPOSE: The local half of the AI and agents scan (ADR 0101), behind
 *          `mushi security scan`:
 *            - walk the repo and feed core.ts the agent skills, rules, MCP
 *              configs and source files (nothing leaves the machine unless
 *              --push, and then only rule, file, line and a fixed label);
 *            - with --user, also your own configs outside the repo
 *              (~/.claude.json, ~/.cursor/mcp.json, ~/.claude/skills, ...),
 *              printed here and never pushed;
 *            - with --list-tools, start MCP servers and list their tools, to
 *              check the descriptions and compare them with the pins. Servers
 *              from your own configs only, unless --trust-repo-servers: a
 *              cloned repo's MCP config is someone else's command.
 */

import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import {
  aiPathKind,
  CODEOWNERS_PATHS,
  diffToolPins,
  mcpServersOf,
  pinText,
  scanAiFiles,
  scanMcpConfig,
  scanToolDescriptions,
  skillOwnerFindings,
  type AiFinding,
  type AiScanner,
  type AiScanResult,
  type McpToolInfo,
} from './core.js'

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'out', 'coverage', '.turbo', '.expo', 'Pods', '.gradle', 'DerivedData', '.venv', 'venv', '__pycache__', 'worktrees', '.worktrees', '.svelte-kit', '.output', '.vercel', 'vendor'])
const MAX_FILES = 30_000
const MAX_FILE_BYTES = 1024 * 1024

/**
 * The text of a file up to MAX_FILE_BYTES, or null when it is larger. The size
 * is read from the same open file that is then read, so a file swapped between
 * a size check and the read can't slip a large or different file in.
 */
function readCapped(path: string): string | null {
  const fd = openSync(path, 'r')
  try {
    if (fstatSync(fd).size > MAX_FILE_BYTES) return null
    return readFileSync(fd, 'utf8')
  } finally {
    closeSync(fd)
  }
}

export interface RepoScan extends AiScanResult {
  root: string
  /** The repo root git reports; null outside a git repo. */
  gitRoot: string | null
  truncated: boolean
  unreadable: number
  /** Per scanner: read every file it reads in the whole repo (closes findings on push). */
  complete: Record<AiScanner, boolean>
  notChecked: string[]
  /** Repo MCP config files (repo-relative) and their servers, for --list-tools. */
  repoMcpFiles: Array<{ path: string; text: string }>
}

function gitToplevel(dir: string): string | null {
  try {
    return resolve(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim())
  } catch {
    return null
  }
}

export function headSha(dir: string): string | null {
  const env = process.env.GITHUB_SHA ?? process.env.CI_COMMIT_SHA ?? null
  if (env) return env
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

/** Skills without a code owner. Null when git's file list or CODEOWNERS could not be read. */
function skillOwners(root: string): AiFinding[] | null {
  try {
    // Git's own list: a skill you keep out of git is on your computer only, and nobody reviews it.
    const paths = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).split('\0')
    const at = CODEOWNERS_PATHS.find((p) => paths.includes(p))
    const text = at ? readCapped(join(root, at)) : null
    return at && text === null ? null : skillOwnerFindings(paths, text)
  } catch {
    return null
  }
}

/** Walk the repo and scan every file a scanner reads. */
export function scanRepo(rootArg: string): RepoScan {
  const root = resolve(rootArg)
  readdirSync(root) // a typo in --dir is an error, never "found nothing"
  const files: Array<{ path: string; text: string }> = []
  let truncated = false
  let unreadable = 0
  let seen = 0
  const walk = (dir: string) => {
    if (truncated) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      unreadable++
      return
    }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue
      const full = join(dir, e.name)
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(full)
        continue
      }
      if (!e.isFile()) continue
      if (++seen > MAX_FILES) {
        truncated = true
        return
      }
      const rel = relative(root, full).split(sep).join('/')
      if (!aiPathKind(rel)) continue
      try {
        const text = readCapped(full)
        if (text === null) continue
        files.push({ path: rel, text })
      } catch {
        unreadable++
      }
    }
  }
  walk(root)
  const result = scanAiFiles(files)
  const gitRoot = gitToplevel(root)
  const notChecked: string[] = []
  if (gitRoot === root) {
    const owners = skillOwners(root)
    if (owners) result.findings.push(...owners)
    else {
      unreadable++
      notChecked.push('Whether your agent skills have a code owner: the CODEOWNERS file, or the list of files in git, could not be read.')
    }
  }
  const whole = gitRoot !== null && gitRoot === root && !truncated && unreadable === 0
  if (gitRoot === null) notChecked.push('Not a git repo, so this run cannot stand for the whole repo and closes nothing.')
  else if (gitRoot !== root) notChecked.push('Scanned a sub-folder of the repo, so this run closes nothing outside it.')
  if (truncated) notChecked.push(`Stopped at ${MAX_FILES} files, so this run closes nothing.`)
  if (unreadable) notChecked.push(`${unreadable} files or folders could not be read, so this run closes nothing.`)
  return {
    ...result,
    root,
    gitRoot,
    truncated,
    unreadable,
    complete: { agent_rules: whole, mcp_config: whole, llm_calls: whole },
    notChecked,
    repoMcpFiles: files.filter((f) => aiPathKind(f.path) === 'mcp_config' || /(^|\/)\.claude\/settings(\.local)?\.json$/.test(f.path)),
  }
}

// ── your own configs (--user) ────────────────────────────────────────────────

/** MCP config files outside the repo, as ~-relative labels and absolute paths. */
/** @internal Exported for unit tests. */
export function userMcpConfigPaths(home = homedir(), platform = process.platform, appData = process.env.APPDATA ?? ''): Array<{ label: string; path: string }> {
  const out = [
    { label: '~/.claude.json', path: join(home, '.claude.json') },
    { label: '~/.claude/settings.json', path: join(home, '.claude', 'settings.json') },
    { label: '~/.cursor/mcp.json', path: join(home, '.cursor', 'mcp.json') },
    { label: '~/.codeium/windsurf/mcp_config.json', path: join(home, '.codeium', 'windsurf', 'mcp_config.json') },
    { label: '~/.gemini/settings.json', path: join(home, '.gemini', 'settings.json') },
  ]
  if (platform === 'win32' && appData) out.push({ label: '%APPDATA%/Claude/claude_desktop_config.json', path: join(appData, 'Claude', 'claude_desktop_config.json') })
  else if (platform === 'darwin') out.push({ label: '~/Library/Application Support/Claude/claude_desktop_config.json', path: join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json') })
  else out.push({ label: '~/.config/Claude/claude_desktop_config.json', path: join(home, '.config', 'Claude', 'claude_desktop_config.json') })
  return out
}

export interface UserScan {
  findings: AiFinding[]
  read: string[]
  /** label → config text, for --list-tools. */
  mcpFiles: Array<{ path: string; text: string }>
}

/** Your own agent files and MCP configs. Printed only; never pushed. */
export function scanUserConfigs(home = homedir()): UserScan {
  const findings: AiFinding[] = []
  const read: string[] = []
  const mcpFiles: UserScan['mcpFiles'] = []
  for (const { label, path } of userMcpConfigPaths(home)) {
    if (!existsSync(path)) continue
    try {
      const text = readFileSync(path, 'utf8')
      read.push(label)
      mcpFiles.push({ path: label, text })
      findings.push(...scanMcpConfig(label, text, 'user'))
    } catch {
      // unreadable: skipped, named by its absence from `read`
    }
  }
  // Skills, rules and instructions under ~/.claude, ~/.codex, ~/.cursor.
  const agentFiles: Array<{ path: string; text: string }> = []
  for (const top of ['.claude', '.codex', '.cursor', '.agents', '.gemini']) {
    const base = join(home, top)
    if (!existsSync(base)) continue
    const walk = (dir: string, depth: number) => {
      if (depth > 5 || agentFiles.length > 3000) return
      let entries
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        if (e.isSymbolicLink()) continue
        const full = join(dir, e.name)
        if (e.isDirectory()) {
          if (!SKIP_DIRS.has(e.name) && !['projects', 'plugins', 'cache', 'logs', 'todos', 'shell-snapshots', 'statsig', 'ide', 'extensions'].includes(e.name)) walk(full, depth + 1)
          continue
        }
        const label = `~/${relative(home, full).split(sep).join('/')}`
        const kind = aiPathKind(label.slice(2))
        if (kind !== 'agent_rules' && kind !== 'agent_settings' && kind !== 'skill_code') continue
        try {
          const text = readCapped(full)
          if (text === null) continue
          agentFiles.push({ path: label.slice(2), text })
        } catch {
          // skipped
        }
      }
    }
    walk(base, 0)
  }
  const r = scanAiFiles(agentFiles)
  read.push(`${agentFiles.length} agent files under ~/.claude, ~/.codex, ~/.cursor, ~/.agents and ~/.gemini`)
  findings.push(...r.findings.map((f) => ({ ...f, file: `~/${f.file}`, message: f.message.replace(f.file, `~/${f.file}`) })))
  return { findings, read, mcpFiles }
}

// ── MCP tools (--list-tools) ─────────────────────────────────────────────────

export interface ListedServer {
  server: string
  file: string
  tools: McpToolInfo[]
  error: string | null
}

const PROTOCOL_VERSION = '2025-06-18'
const CLIENT_INFO = { name: 'mushi-security-scan', version: '1' }

function rpc(id: number, method: string, params: unknown = {}): string {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params })
}

function toolsOf(server: string, result: unknown): McpToolInfo[] {
  const tools = (result as { tools?: unknown } | null)?.tools
  if (!Array.isArray(tools)) return []
  return tools.slice(0, 300).map((t) => {
    const o = (t ?? {}) as { name?: unknown; description?: unknown; inputSchema?: unknown }
    return { server, name: String(o.name ?? ''), description: typeof o.description === 'string' ? o.description : '', schema: JSON.stringify(o.inputSchema ?? {}) }
  })
}

/** Start one stdio server, list its tools, stop it. */
/** @internal Exported for unit tests. */
export function listStdioTools(server: string, command: string, args: string[], env: Record<string, string>, timeoutMs = 15_000): Promise<{ tools: McpToolInfo[]; error: string | null }> {
  return new Promise((done) => {
    let settled = false
    let buf = ''
    // Windows starts `npx` and friends (.cmd shims) only through a shell; a full path to an .exe needs none.
    const useShell = process.platform === 'win32' && !/[\\/]/.test(command) && !/\.(exe|com)$/i.test(command)
    const argv = useShell ? args.map((a) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a)) : args
    const child = spawn(command, argv, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'ignore'], shell: useShell, windowsHide: true })
    const finish = (tools: McpToolInfo[], error: string | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        child.kill()
      } catch {
        // already gone
      }
      done({ tools, error })
    }
    const timer = setTimeout(() => finish([], `no answer in ${Math.round(timeoutMs / 1000)} s`), timeoutMs)
    child.on('error', (e) => finish([], `could not start: ${e.message.slice(0, 120)}`))
    child.on('exit', (code) => finish([], `exited (${code ?? 'signal'}) before listing its tools`))
    child.stdout.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let nl
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line.startsWith('{')) continue
        let msg: { id?: number; result?: unknown; error?: { message?: string } }
        try {
          msg = JSON.parse(line)
        } catch {
          continue
        }
        if (msg.id === 1) {
          if (msg.error) return finish([], `initialize failed: ${String(msg.error.message ?? '').slice(0, 120)}`)
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
          child.stdin.write(rpc(2, 'tools/list') + '\n')
        } else if (msg.id === 2) {
          if (msg.error) return finish([], `tools/list failed: ${String(msg.error.message ?? '').slice(0, 120)}`)
          finish(toolsOf(server, msg.result), null)
        }
      }
    })
    child.stdin.on('error', () => undefined)
    child.stdin.write(rpc(1, 'initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO }) + '\n')
  })
}

function parseHttpRpc(text: string, id: number): { result?: unknown; error?: { message?: string } } | null {
  const tryJson = (s: string) => {
    try {
      const v = JSON.parse(s) as { id?: number }
      return v && v.id === id ? (v as { result?: unknown; error?: { message?: string } }) : null
    } catch {
      return null
    }
  }
  const direct = tryJson(text.trim())
  if (direct) return direct
  for (const line of text.split(/\r?\n/)) if (line.startsWith('data:')) {
    const v = tryJson(line.slice(5).trim())
    if (v) return v
  }
  return null
}

/** List an HTTP server's tools (streamable HTTP). Literal headers only: a ${VAR} reference is left out. */
/** @internal Exported for unit tests. */
export async function listHttpTools(server: string, url: string, headers: Record<string, string>, fetchImpl: typeof fetch = fetch, timeoutMs = 15_000): Promise<{ tools: McpToolInfo[]; error: string | null }> {
  const base: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }
  for (const [k, v] of Object.entries(headers)) if (!/\$\{|\$env:|%\w+%/.test(v)) base[k] = v
  const call = async (body: string, extra: Record<string, string>) => {
    const ctl = new AbortController()
    const t = setTimeout(() => ctl.abort(), timeoutMs)
    try {
      return await fetchImpl(url, { method: 'POST', headers: { ...base, ...extra }, body, signal: ctl.signal })
    } finally {
      clearTimeout(t)
    }
  }
  try {
    const init = await call(rpc(1, 'initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO }), {})
    if (init.status === 401 || init.status === 403) return { tools: [], error: 'needs sign-in; list it from your editor' }
    if (!init.ok) return { tools: [], error: `initialize answered ${init.status}` }
    const session = init.headers.get('mcp-session-id')
    await init.text()
    const extra: Record<string, string> = session ? { 'mcp-session-id': session } : {}
    await call(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), extra).then((r) => r.text()).catch(() => '')
    const list = await call(rpc(2, 'tools/list'), extra)
    if (!list.ok) return { tools: [], error: `tools/list answered ${list.status}` }
    const msg = parseHttpRpc(await list.text(), 2)
    if (!msg) return { tools: [], error: 'tools/list answer could not be read' }
    if (msg.error) return { tools: [], error: `tools/list failed: ${String(msg.error.message ?? '').slice(0, 120)}` }
    return { tools: toolsOf(server, msg.result), error: null }
  } catch (e) {
    return { tools: [], error: `could not reach it: ${String((e as Error)?.message ?? e).slice(0, 120)}` }
  }
}

/** List every enabled server's tools in these config files. */
export async function listConfiguredTools(configs: Array<{ path: string; text: string }>): Promise<ListedServer[]> {
  const out: ListedServer[] = []
  const done = new Set<string>()
  for (const { path, text } of configs) {
    for (const [name, raw] of Object.entries(mcpServersOf(text))) {
      const s = (raw ?? {}) as { command?: unknown; args?: unknown; env?: unknown; url?: unknown; serverUrl?: unknown; httpUrl?: unknown; headers?: unknown; disabled?: unknown; enabled?: unknown }
      if (s.disabled === true || s.enabled === false || done.has(name)) continue
      done.add(name)
      const url = [s.url, s.serverUrl, s.httpUrl].find((u) => typeof u === 'string') as string | undefined
      const r = url
        ? await listHttpTools(name, url, (s.headers && typeof s.headers === 'object' ? s.headers : {}) as Record<string, string>)
        : typeof s.command === 'string'
          ? await listStdioTools(name, s.command, Array.isArray(s.args) ? s.args.map(String) : [], (s.env && typeof s.env === 'object' ? s.env : {}) as Record<string, string>)
          : { tools: [], error: 'no command or url' }
      out.push({ server: name, file: path, tools: r.tools, error: r.error })
    }
  }
  return out
}

/** @internal Exported for unit tests. */
export function toolHash(t: McpToolInfo): string {
  return createHash('sha256').update(pinText(t)).digest('hex')
}

export function toolHashes(servers: ListedServer[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const s of servers) for (const t of s.tools) out[`${s.server}:${t.name}`] = toolHash(t)
  return out
}

/** Tool findings: poisoned descriptions, and tools changed since the given pins. */
export function toolFindings(servers: ListedServer[], pins: Readonly<Record<string, string>>): AiFinding[] {
  const out: AiFinding[] = []
  for (const s of servers) out.push(...scanToolDescriptions(s.file, s.tools))
  out.push(...diffToolPins('MCP tools', pins, toolHashes(servers)))
  return out
}

// ── local pins (~/.mushi/mcp-pins.json) ──────────────────────────────────────

function localPinsPath(home = homedir()): string {
  return join(home, '.mushi', 'mcp-pins.json')
}

export function readLocalPins(path = localPinsPath()): Record<string, string> {
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as { pins?: Record<string, unknown> }
    const out: Record<string, string> = {}
    for (const [k, h] of Object.entries(v.pins ?? {})) if (typeof h === 'string') out[k] = h
    return out
  } catch {
    return {}
  }
}

export function writeLocalPins(pins: Record<string, string>, path = localPinsPath()): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify({ about: 'MCP tools you approved (npx mushi-mushi security scan --approve-tools): server:tool -> sha256 of name, description and input schema.', approvedAt: new Date().toISOString(), pins }, null, 2) + '\n', 'utf8')
}

/** The push body: rule, file, line, label and words only. Never file text, never a tool description. */
export function toPushBody(scan: RepoScan, commitSha: string | null, extraFindings: AiFinding[], hashes: Record<string, string> | null): Record<string, unknown> {
  const sha = commitSha && /^[0-9a-f]{7,64}$/i.test(commitSha) ? commitSha : null
  return {
    commitSha: sha,
    scanned: scan.scanned,
    complete: scan.complete,
    modelCallFiles: scan.modelCallFiles,
    findings: [...scan.findings, ...extraFindings].slice(0, 2000).map((f) => ({ ruleId: f.ruleId, file: f.file, line: f.line, subject: f.subject, message: f.message })),
    toolHashes: hashes,
    notChecked: scan.notChecked.slice(0, 20),
  }
}
