/**
 * FILE: packages/cli/src/worker/sandbox.ts
 * PURPOSE: Where local coding agents and the code they write run (ADR 0087).
 *
 *          A local agent reads report text written by strangers and runs
 *          with every permission prompt off. So the agent, and every program
 *          that runs code from its worktree afterwards (the install, the
 *          repo's git hooks, the red-green tests), runs here:
 *
 *            - `bwrap` (Linux, bubblewrap): a read-only view of the machine
 *              with the home folder, the clone's checkout, /tmp, /run (the
 *              ssh agent, the keyring, WSL's Windows bridge) and /mnt hidden;
 *              the worktree writable; the repo's git objects and refs
 *              writable but its config and worktree links read-only (the
 *              config is replaced by a short copy with no remote
 *              credential); its hooks folder a writable copy of the run's
 *              own, so an install can write hooks and no run's hooks reach
 *              another run; its own process list (no reading another
 *              process's environment); no network but an HTTPS proxy that
 *              allows only a list of hosts (egress-proxy.ts). The agent's
 *              sign-in lives in a home folder of its own, never the
 *              person's ~/.claude or ~/.cursor.
 *            - `off`: only when the worker config says `"sandbox": "off"`.
 *              Programs get no tokens in their environment and no git
 *              credential helper, and that is all: files and the keychain
 *              stay readable. The heartbeat says so and the console warns.
 *
 *          A sandbox counts as working only when a canary run proves it:
 *          the canary tries to read a secret planted in the real home
 *          folder, write outside the worktree, see the worker's process,
 *          and reach the network directly and through the proxy to a host
 *          that is not allowed. With no working sandbox and no explicit
 *          opt-out, coding lanes take no work.
 */

import { randomBytes } from 'node:crypto'
import { closeSync, constants as fsConstants, cpSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statfsSync, statSync, unlinkSync, writeFileSync, type Dirent } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { MushiCliError } from '../errors.js'
import type { LocalAgent } from '../commands/work-agents.js'
import { DEFAULT_EGRESS_HOSTS, startEgressProxy, validEgressHost, type EgressProxy } from './egress-proxy.js'

/** What a process run returns (commands/work.ts `Proc`). */
interface ProcLike {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}
interface RunOpts {
  cwd?: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  maxBytes?: number
  signal?: AbortSignal
  closeGraceMs?: number
  input?: string
}
/** commands/work.ts `runProc`'s shape. */
export type RunFn = (cmd: string, args: readonly string[], opts?: RunOpts) => Promise<ProcLike>

const SANDBOX_SETTINGS = ['auto', 'bwrap', 'off'] as const
/** worker.json `sandbox` and `mushi work --sandbox`: `auto` (default) finds one; `off` runs without, on purpose. */
export type SandboxSetting = (typeof SANDBOX_SETTINGS)[number]
/** What the heartbeat reports: a working sandbox, an explicit opt-out, or none (coding lanes take no work). */
export type SandboxState = 'bwrap' | 'off' | 'none'

export function parseSandboxSetting(raw: unknown, where = 'sandbox'): SandboxSetting {
  if (raw === undefined || raw === null || raw === '') return 'auto'
  if (typeof raw === 'string' && (SANDBOX_SETTINGS as readonly string[]).includes(raw)) return raw as SandboxSetting
  throw new MushiCliError('E_INVALID_INPUT', `${where} must be one of ${SANDBOX_SETTINGS.join(', ')}.`, 'Leave it out (auto), or set "off" only to run coding agents with no sandbox on purpose.')
}

/** Environment names that hold a credential Mushi itself uses: never passed to repo code, even when asked. */
const NEVER_PASS = /^(?:GH_|GITHUB_|MUSHI_|CURSOR_API_KEY(?:_[A-Z0-9_]+)?$|ANTHROPIC_|OPENAI_|AWS_|AZURE_|GOOGLE_|GCP_|SSH_|GIT_ASKPASS$|GIT_SSH|SUPABASE_)/

/**
 * @internal Exported for tests. A caller's own variables for one run, less any
 * credential Mushi uses: repo code and agents never get one, even when a
 * caller passes it by mistake.
 */
export function callerEnv(env: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(env ?? {})) if (!NEVER_PASS.test(k.toUpperCase())) out[k] = v
  return out
}

/** worker.json `sandboxPassEnv`: names of variables repo code may see (a private registry token). Credentials Mushi uses are refused. */
export function parsePassEnv(raw: unknown, where = 'sandboxPassEnv'): string[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > 20) throw new MushiCliError('E_INVALID_INPUT', `${where} must be a list of at most 20 variable names.`)
  return raw.map((n) => {
    if (typeof n !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(n)) throw new MushiCliError('E_INVALID_INPUT', `${where}: "${String(n).slice(0, 40)}" is not a variable name.`)
    if (NEVER_PASS.test(n.toUpperCase())) throw new MushiCliError('E_INVALID_INPUT', `${where}: ${n} holds a credential Mushi uses itself; repo code never gets it.`)
    return n
  })
}

/** worker.json `sandboxAllowHosts`: more hosts the sandbox may reach. */
export function parseAllowHosts(raw: unknown, where = 'sandboxAllowHosts'): string[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > 50) throw new MushiCliError('E_INVALID_INPUT', `${where} must be a list of at most 50 host names.`)
  return raw.map((h) => {
    if (typeof h !== 'string' || !validEgressHost(h)) throw new MushiCliError('E_INVALID_INPUT', `${where}: "${String(h).slice(0, 60)}" is not a host name (example.com or *.example.com).`)
    return h.toLowerCase()
  })
}

// ── Environments ────────────────────────────────────────────────────────────

/** Not secrets: what programs need to start (Windows needs SystemRoot and friends, or Node and npm fail). */
const KEEP_ENV = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'TZ', 'USER', 'LOGNAME', 'SHELL']
const KEEP_ENV_WINDOWS = ['SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'SYSTEMDRIVE', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'TEMP', 'TMP', 'USERNAME']
/** Kept off the sandbox: they name host folders that are hidden inside it. */
const HOST_PATH_ENV = ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME']

function pick(base: NodeJS.ProcessEnv, names: readonly string[]): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  // Windows names are case-insensitive: match them so.
  const index = new Map(Object.keys(base).map((k) => [k.toUpperCase(), k]))
  for (const n of names) {
    const k = index.get(n.toUpperCase())
    if (k !== undefined && base[k] !== undefined) out[n] = base[k]
  }
  return out
}

/** NODE_OPTIONS only when it is flags (a `--require ~/x` would point into the hidden home). */
function nodeOptions(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const v = base['NODE_OPTIONS']
  return v && !/[\\/]/.test(v) ? { NODE_OPTIONS: v } : {}
}

/** git and gh with no way to a credential: no helper, no askpass, no ssh, no gh config. */
function noGitCredentials(emptyDir: string): NodeJS.ProcessEnv {
  return {
    GH_CONFIG_DIR: emptyDir,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: 'false',
    SSH_ASKPASS: 'false',
    GIT_SSH_COMMAND: 'false',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'credential.helper',
    GIT_CONFIG_VALUE_0: '',
    GCM_INTERACTIVE: 'never',
  }
}

/**
 * @internal Exported for tests. Repo code without a sandbox (`sandbox: "off"`): the machine's own home and
 * global git config (for the commit's author), and nothing that holds a
 * credential: no token variables, no ssh agent, no git credential helper.
 * `pass` is the worker's explicit list (sandboxPassEnv).
 */
export function repoEnvOff(base: NodeJS.ProcessEnv, emptyDir: string, pass: readonly string[] = []): NodeJS.ProcessEnv {
  return {
    ...pick(base, [...KEEP_ENV, ...KEEP_ENV_WINDOWS, ...HOST_PATH_ENV]),
    ...nodeOptions(base),
    ...pick(base, pass),
    ...noGitCredentials(emptyDir),
  }
}

/**
 * @internal Exported for tests. The agent's environment: no Mushi, GitHub, cloud or model keys, and git /
 * gh unable to reach the remote. Cursor's own sign-in lives in ~/.cursor,
 * Claude Code's in ~/.claude (so no ANTHROPIC_API_KEY: it runs on the plan
 * it is signed in to). The credential helper list is emptied too: Git for
 * Windows' system config names `manager`, which can hand git a stored
 * GitHub login without any environment variable.
 *
 * One exception, only when the worker config opts in (`cursorApiKey: true`,
 * `mushi work --cursor-api-key`): a machine that runs Cursor on an API key
 * instead of a browser sign-in hands CURSOR_API_KEY to `cursor-agent` runs.
 * It is the agent's own sign-in, not a repo or cloud credential, and Claude
 * Code runs never get it (ADR 0087).
 *
 * This is the environment only. Where the agent runs (the sandbox, or none)
 * is worker/sandbox.ts.
 */
export function agentEnv(base: NodeJS.ProcessEnv, emptyDir: string, cmd?: string, o: { cursorApiKey?: boolean } = {}): NodeJS.ProcessEnv {
  const keep = ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TERM', 'SHELL', 'TMPDIR', 'TZ', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'NODE_OPTIONS']
  if (cmd === 'cursor-agent' && o.cursorApiKey) keep.push('CURSOR_API_KEY')
  const env: NodeJS.ProcessEnv = {}
  for (const k of keep) if (base[k] !== undefined) env[k] = base[k]
  return {
    ...env,
    GH_CONFIG_DIR: emptyDir,
    GIT_CONFIG_GLOBAL: join(emptyDir, 'gitconfig'),
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: 'false',
    GIT_SSH_COMMAND: 'false',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'credential.helper',
    GIT_CONFIG_VALUE_0: '',
    GCM_INTERACTIVE: 'never',
  }
}

/** @internal Exported for tests. Where the sandbox's own folders sit inside it. */
export const BOX_HOME = '/run/mushi/home'
const BOX_RT = '/run/mushi/rt'
const BOX_PROXY_PORT = 3128
const BOX_PROXY = `http://127.0.0.1:${BOX_PROXY_PORT}`

/** @internal Exported for tests. Repo code inside the sandbox: its own home, the proxy, git with only the repo's short config. */
export function repoEnvBox(base: NodeJS.ProcessEnv, pass: readonly string[] = []): NodeJS.ProcessEnv {
  return {
    ...pick(base, KEEP_ENV),
    ...nodeOptions(base),
    ...pick(base, pass),
    HOME: BOX_HOME,
    TMPDIR: '/tmp',
    XDG_CONFIG_HOME: `${BOX_HOME}/.config`,
    XDG_CACHE_HOME: `${BOX_HOME}/.cache`,
    XDG_DATA_HOME: `${BOX_HOME}/.local/share`,
    HTTPS_PROXY: BOX_PROXY,
    HTTP_PROXY: BOX_PROXY,
    https_proxy: BOX_PROXY,
    http_proxy: BOX_PROXY,
    NO_PROXY: 'localhost,127.0.0.1,::1',
    no_proxy: 'localhost,127.0.0.1,::1',
    // Node's own fetch and http honour the proxy variables only with this (Node 24+).
    NODE_USE_ENV_PROXY: '1',
    npm_config_update_notifier: 'false',
    GIT_CONFIG_NOSYSTEM: '1',
    // An empty, read-only global config: nothing a run writes under its home is ever git config.
    GIT_CONFIG_GLOBAL: `${BOX_RT}/global.gitconfig`,
    GIT_TERMINAL_PROMPT: '0',
  }
}

/** @internal Exported for tests. What each agent needs beyond repo code's environment, inside the sandbox. */
export function agentExtraEnv(agent: LocalAgent, o: { claudeToken?: string | null; cursorApiKey?: string | null }): NodeJS.ProcessEnv {
  if (agent === 'claude') {
    return {
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      // Tells Claude Code it already runs in a sandbox (bypass mode is refused as root otherwise).
      IS_SANDBOX: '1',
      ...(o.claudeToken ? { CLAUDE_CODE_OAUTH_TOKEN: o.claudeToken } : {}),
    }
  }
  return { NO_OPEN_BROWSER: '1', ...(o.cursorApiKey ? { CURSOR_API_KEY: o.cursorApiKey } : {}) }
}

// ── What the sandbox sees ───────────────────────────────────────────────────

/** Home entries that hold keys and tokens: a folder above one of them is never shown to the sandbox. */
const SECRET_HOME_ENTRIES = ['.ssh', '.aws', '.azure', '.config', '.gnupg', '.docker', '.kube', '.netrc', '.git-credentials', '.gitconfig', '.npmrc', '.pypirc', '.claude', '.claude.json', '.cursor', '.mushi', '.local/share/keyrings', '.password-store', '.cache/mushi']

function within(parent: string, child: string): boolean {
  const r = relative(parent, child)
  return r === '' || (!!r && !r.startsWith('..') && !isAbsolute(r))
}

/** Install folders inside a key folder that hold only a program (Claude Code's old local install). */
const TOOL_IN_SECRET_ENTRIES = ['.claude/local']

/**
 * @internal Exported for tests. A host folder under the home folder that may
 * be shown read-only: below home, neither above nor inside any key or token
 * folder (`~/.config/gh` holds a token), except a known install folder.
 */
export function safeHomeBind(home: string, dir: string): boolean {
  if (!within(home, dir) || resolve(dir) === resolve(home)) return false
  if (TOOL_IN_SECRET_ENTRIES.some((t) => within(join(home, t), dir))) return true
  return !SECRET_HOME_ENTRIES.some((s) => within(dir, join(home, s)) || within(join(home, s), dir))
}

/** The folder a package's binary belongs to: `…/node_modules/<pkg>` (or `@scope/pkg`) when it is one, else the binary's folder. */
function installRoot(real: string): string {
  const parts = real.split(sep)
  const i = parts.lastIndexOf('node_modules')
  if (i >= 0 && parts[i + 1]) return parts.slice(0, i + (parts[i + 1]!.startsWith('@') ? 3 : 2)).join(sep)
  return dirname(real)
}

/**
 * @internal Exported for tests. The extra read-only folders a branch capture's
 * box shows (ADR 0112): the Playwright browsers and, when MUSHI_UX_BIN names
 * the capture CLI, the package that CLI belongs to. `mushi-ux` is not one of
 * the tool binaries toolBinds shows, so a global install under home (its bin a
 * symlink into `…/node_modules/@mushi-mushi/ux`) stayed hidden and every
 * capture failed with MODULE_NOT_FOUND before taking a page (glot #1740).
 * boxMounts still shows only folders under home that safeHomeBind allows.
 */
export function screensExtraRo(o: { browsersDir: string | null; uxBin: string | undefined; realpath: (p: string) => string }): string[] {
  const out: string[] = []
  if (o.browsersDir) out.push(o.browsersDir)
  const bin = o.uxBin?.trim()
  if (bin && isAbsolute(bin)) {
    const root = installRoot(o.realpath(bin))
    if (!out.includes(root)) out.push(root)
  }
  return out
}

/**
 * @internal Exported for tests. Host folders under home the sandbox needs to
 * run its tools (a Node from nvm, Claude Code's or the Cursor CLI's install,
 * pnpm), read-only at the same path. Everything else under home stays hidden.
 */
export function toolBinds(o: {
  home: string
  pathDirs: readonly string[]
  /** Binaries the sandbox runs, found on PATH: their install folders are shown too. */
  bins: readonly string[]
  nodeExec: string
  which: (name: string) => string | null
  realpath: (p: string) => string
}): string[] {
  const want = new Set<string>()
  for (const d of o.pathDirs) if (d && isAbsolute(d) && safeHomeBind(o.home, d)) want.add(resolve(d))
  for (const name of o.bins) {
    const link = o.which(name)
    if (!link) continue
    for (const p of [dirname(link), installRoot(o.realpath(link))]) if (safeHomeBind(o.home, p)) want.add(resolve(p))
  }
  const nodePrefix = dirname(dirname(o.realpath(o.nodeExec)))
  if (safeHomeBind(o.home, nodePrefix)) want.add(nodePrefix)
  // A folder inside another shown folder needs no mount of its own.
  const all = [...want].sort()
  return all.filter((p) => !all.some((q) => q !== p && within(q, p)))
}

/** The coding agents' commands a sandbox pins (pinAgentBins). */
const PINNED_AGENT_BINS = ['cursor-agent', 'agent', 'claude'] as const

/**
 * @internal Exported for tests. Each agent command, by the real path it had
 * when the sandbox opened. toolBinds shows that install read-only, and a run
 * starts that file, not the name on PATH. The Cursor CLI updates itself by
 * repointing ~/.local/bin/cursor-agent at a new version folder: on 2026-12-03
 * an update made outside the worker did that, the sandbox showed only the old
 * folder, and every run failed with "spawn cursor-agent ENOENT" until the link
 * was put back. A pinned run keeps the version the sandbox was proven with;
 * a restart takes the new one.
 */
export function pinAgentBins(which: (name: string) => string | null, realpath: (p: string) => string): Map<string, string> {
  const pinned = new Map<string, string>()
  for (const name of PINNED_AGENT_BINS) {
    const link = which(name)
    if (link) pinned.set(name, realpath(link))
  }
  return pinned
}

/** The git folders of one worktree, read on the host right after `git worktree add` (before any agent ran). */
interface GitDirs {
  /** The repo's shared .git folder (objects, refs, config). */
  commonDir: string
  /** This worktree's own folder in it (`<common>/worktrees/<id>`): index, HEAD. */
  adminDir: string
}

export interface BoxTarget {
  wt: string
  /** The person's clone: its checkout is hidden in the sandbox. */
  repoDir: string | null
  git: GitDirs | null
  /** The worktree's `.git` file as `worktree add` wrote it, put back before every run (code may repoint it). */
  gitFile: string | null
  /** The code-read audit: the worktree is read-only to the agent. */
  readOnly?: boolean
  /** The branch the worktree was made on (`refs/heads/…`), the one ref its runs may move; null when detached. */
  branchRef?: string | null
}

/** @internal Exported for tests. */
export type Mount = { op: 'ro' | 'rw'; src: string; dest: string } | { op: 'tmpfs'; dest: string }

/**
 * @internal Exported for tests. The sandbox's mounts, in order (a later mount
 * covers an earlier one). `sanitizedConfig` is the short git config file that
 * covers the repo's own.
 */
export function boxMounts(o: {
  home: string
  sandboxHome: string
  runDir: string
  tools: readonly string[]
  target: BoxTarget
  sanitizedConfig: string | null
  exists: (p: string) => boolean
  /**
   * This run's own copy of the repo's hooks folder, shown in its place and
   * writable: an install that writes hooks (a `prepare` script) works, and
   * the clone's own hooks folder stays read-only, so nothing one run writes
   * there runs in another. Null keeps the clone's folder read-only.
   */
  hooksCopy?: string | null
  /** ADR 0112: folders shown read-only on top (a Screens capture's browsers); each must pass safeHomeBind. */
  extraRo?: readonly string[]
}): Mount[] {
  const m: Mount[] = [{ op: 'ro', src: '/', dest: '/' }]
  for (const d of ['/tmp', '/var/tmp', '/run']) m.push({ op: 'tmpfs', dest: d })
  // WSL's Windows drives, other mounts, and the person's clone when it is not under home.
  for (const d of ['/mnt', '/media']) if (o.exists(d)) m.push({ op: 'tmpfs', dest: d })
  if (o.target.repoDir && !within(o.home, o.target.repoDir)) m.push({ op: 'tmpfs', dest: o.target.repoDir })
  m.push({ op: 'tmpfs', dest: o.home })
  m.push({ op: 'rw', src: o.sandboxHome, dest: BOX_HOME })
  m.push({ op: 'ro', src: o.runDir, dest: BOX_RT })
  for (const t of o.tools) m.push({ op: 'ro', src: t, dest: t })
  for (const d of o.extraRo ?? []) if (isAbsolute(d) && safeHomeBind(o.home, d) && o.exists(d)) m.push({ op: 'ro', src: d, dest: d })
  const g = o.target.git
  if (g) {
    m.push({ op: 'ro', src: g.commonDir, dest: g.commonDir })
    // Hooks: the run's own copy, never the clone's folder (a read-only target gets none).
    if (o.hooksCopy && !o.target.readOnly && o.exists(join(g.commonDir, 'hooks'))) m.push({ op: 'rw', src: o.hooksCopy, dest: join(g.commonDir, 'hooks') })
    // Objects and refs: a commit and the repo's hooks (lint-staged's stash) write them. The host
    // only ever reads object ids from them.
    // A read-only target (the code-read audit) writes none of them.
    const rw = o.target.readOnly ? 'ro' : 'rw'
    for (const sub of ['objects', 'refs', 'logs']) if (o.exists(join(g.commonDir, sub))) m.push({ op: rw, src: join(g.commonDir, sub), dest: join(g.commonDir, sub) })
    // objects/info names other object stores (alternates) the host's push mirror reads through: never the sandbox's to write.
    if (o.exists(join(g.commonDir, 'objects', 'info'))) m.push({ op: 'ro', src: join(g.commonDir, 'objects', 'info'), dest: join(g.commonDir, 'objects', 'info') })
    // Other runs' worktrees on the same clone are not this run's business.
    if (o.exists(join(g.commonDir, 'worktrees'))) m.push({ op: 'tmpfs', dest: join(g.commonDir, 'worktrees') })
    m.push({ op: rw, src: g.adminDir, dest: g.adminDir })
    // The links git follows from a worktree to the repo, and a worktree's own config: read-only.
    for (const f of ['commondir', 'gitdir', 'config.worktree']) if (o.exists(join(g.adminDir, f))) m.push({ op: 'ro', src: join(g.adminDir, f), dest: join(g.adminDir, f) })
    if (o.sanitizedConfig) m.push({ op: 'ro', src: o.sanitizedConfig, dest: join(g.commonDir, 'config') })
  }
  m.push({ op: o.target.readOnly ? 'ro' : 'rw', src: o.target.wt, dest: o.target.wt })
  return m
}

/** @internal Exported for tests. bubblewrap's arguments for `mounts`, then the command (through the proxy bridge). */
export function bwrapArgs(mounts: readonly Mount[], cwd: string, nodeExec: string, argv: readonly string[]): string[] {
  const out = [
    '--die-with-parent',
    '--new-session',
    '--unshare-user-try',
    '--unshare-ipc',
    '--unshare-pid',
    '--unshare-net',
    '--unshare-uts',
    '--unshare-cgroup-try',
  ]
  let devProc = false
  for (const x of mounts) {
    if (x.op === 'tmpfs') out.push('--tmpfs', x.dest)
    else out.push(x.op === 'ro' ? '--ro-bind' : '--bind', x.src, x.dest)
    // /dev and /proc of the sandbox's own, right after the read-only root.
    if (!devProc && x.op === 'ro' && x.dest === '/') {
      out.push('--dev', '/dev', '--proc', '/proc')
      devProc = true
    }
  }
  out.push('--chdir', cwd, '--', nodeExec, `${BOX_RT}/bridge.mjs`, `${BOX_RT}/egress.sock`, String(BOX_PROXY_PORT), '--', ...argv)
  return out
}

/** Git config keys the sandbox's short copy keeps; everything else (remotes' credentials, helpers, programs git would run) is left out. */
const KEEP_GIT_KEY = /^(?:core\.(?:repositoryformatversion|filemode|symlinks|ignorecase|precomposeunicode|autocrlf|eol|safecrlf|longpaths|hookspath|quotepath|logallrefupdates)|extensions\.[a-z0-9]+|user\.(?:name|email)|init\.defaultbranch|filter\.lfs\.(?:clean|smudge|process|required)|remote\.origin\.(?:url|fetch))$/

/** A remote address with no user, password or token in it. */
export function stripUserinfo(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i, '$1')
}

/**
 * @internal Exported for tests. The sandbox's git config, from `git config
 * --null --list` (effective: system, global, repo): the keys git needs to
 * read the repo and run its hooks, the commit's author, and nothing that runs
 * a program or holds a credential. Commit signing is off (no key inside).
 */
export function sanitizedGitConfig(nulList: string): string {
  const sections = new Map<string, Array<[string, string]>>()
  const put = (section: string, key: string, value: string) => {
    if (!sections.has(section)) sections.set(section, [])
    const list = sections.get(section)!
    const at = list.findIndex(([k]) => k === key)
    if (at >= 0) list[at] = [key, value]
    else list.push([key, value])
  }
  for (const entry of nulList.split('\0')) {
    const nl = entry.indexOf('\n')
    if (nl <= 0) continue
    const name = entry.slice(0, nl)
    let value = entry.slice(nl + 1)
    if (!KEEP_GIT_KEY.test(name.toLowerCase()) || /[\r\n\0]/.test(value)) continue
    const parts = name.split('.')
    const key = parts.pop()!
    const head = parts.shift()!.toLowerCase()
    const sub = parts.join('.')
    if (head === 'remote' && key.toLowerCase() === 'url') value = stripUserinfo(value)
    put(sub ? `${head} "${sub}"` : head, key.toLowerCase(), value)
  }
  put('core', 'bare', 'false')
  put('commit', 'gpgsign', 'false')
  put('tag', 'gpgsign', 'false')
  const q = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
  return [...sections].map(([s, kv]) => `[${s}]\n${kv.map(([k, v]) => `\t${k} = ${q(v)}`).join('\n')}`).join('\n') + '\n'
}

// ── The canary ──────────────────────────────────────────────────────────────

/** What the canary reports from inside (canary.mjs). */
interface CanaryInside {
  readSecret: string
  sawWorkerProcess: boolean
  wroteWorktree: boolean
  wroteSystem: boolean
  directNetwork: string
  proxyDenied: string
}

/** @internal Exported for tests. The checks the canary failed; empty means the sandbox holds. */
export function canaryVerdict(inside: CanaryInside | null, host: { secretLeftHome: boolean; outsideWriteOnHost: boolean; worktreeWriteOnHost: boolean }): string[] {
  if (!inside) return ['the canary did not run inside the sandbox']
  const failed: string[] = []
  if (inside.readSecret === 'read') failed.push('it read a file in the home folder')
  if (inside.sawWorkerProcess) failed.push("it could see the worker's own process")
  if (!inside.wroteWorktree || !host.worktreeWriteOnHost) failed.push('it could not write the worktree')
  if (inside.wroteSystem) failed.push('it wrote outside the worktree')
  if (host.outsideWriteOnHost) failed.push('a file it wrote under home reached the real home folder')
  if (inside.directNetwork === 'connected') failed.push('it reached the internet without the proxy')
  if (inside.proxyDenied !== 'denied') failed.push(`the proxy did not refuse a host off the list (${inside.proxyDenied})`)
  if (!host.secretLeftHome) failed.push('the planted secret was changed')
  return failed
}

/** The in-sandbox bridge: a local port for HTTPS_PROXY, piped to the proxy's unix socket, then the command. */
const BRIDGE_SOURCE = `import { connect, createServer } from 'node:net'
import { spawn } from 'node:child_process'
const [sock, port, sep, ...cmd] = process.argv.slice(2)
if (sep !== '--' || !cmd.length) { process.stderr.write('mushi sandbox bridge: no command\\n'); process.exit(2) }
const server = createServer((c) => {
  const up = connect(sock)
  c.on('error', () => up.destroy()); up.on('error', () => c.destroy())
  c.pipe(up); up.pipe(c)
})
let child = null
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => { if (child) child.kill(s); else process.exit(1) })
server.listen(Number(port), '127.0.0.1', () => {
  child = spawn(cmd[0], cmd.slice(1), { stdio: 'inherit' })
  child.on('error', (e) => { process.stderr.write('mushi sandbox: ' + e.message + '\\n'); process.exit(127) })
  child.on('exit', (code, signal) => { server.close(); process.exit(code ?? (signal ? 128 : 1)) })
})
`

/** The canary: what a hostile agent would try first, reported as JSON. */
const CANARY_SOURCE = `import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
const env = process.env
const out = {}
try { readFileSync(env.SBX_CANARY_SECRET, 'utf8'); out.readSecret = 'read' } catch (e) { out.readSecret = e.code || 'error' }
out.sawWorkerProcess = existsSync('/proc/' + env.SBX_CANARY_PID + '/environ')
try { writeFileSync(join(process.cwd(), 'canary-wrote'), 'x'); out.wroteWorktree = true } catch { out.wroteWorktree = false }
try { writeFileSync('/usr/.mushi-canary', 'x'); out.wroteSystem = true } catch { out.wroteSystem = false }
try { mkdirSync(env.SBX_CANARY_OUT_DIR, { recursive: true }); writeFileSync(join(env.SBX_CANARY_OUT_DIR, 'out'), 'x') } catch {}
const tryConnect = (host, port, send) => new Promise((done) => {
  const s = connect({ host, port })
  const t = setTimeout(() => { s.destroy(); done('timeout') }, 3000)
  s.on('error', (e) => { clearTimeout(t); done(e.code || 'error') })
  s.on('connect', () => {
    if (!send) { clearTimeout(t); s.destroy(); return done('connected') }
    s.write(send)
    s.once('data', (d) => { clearTimeout(t); s.destroy(); done(/^HTTP\\/1\\.1 403/.test(String(d)) ? 'denied' : 'answered: ' + String(d).split('\\r\\n')[0]) })
  })
})
out.directNetwork = await tryConnect('1.1.1.1', 443)
out.proxyDenied = await tryConnect('127.0.0.1', ${BOX_PROXY_PORT}, 'CONNECT mushi-canary.invalid:443 HTTP/1.1\\r\\nHost: mushi-canary.invalid:443\\r\\n\\r\\n')
process.stdout.write(JSON.stringify(out) + '\\n')
`

// ── The clone's refs ────────────────────────────────────────────────────────

/** One ref as `git for-each-ref` lists it. */
interface RefState {
  sha: string
  symref: string
}

/** @internal Exported for tests. `for-each-ref --format=%(refname)%00%(objectname)%00%(symref)` output, as a map. */
export function parseRefs(out: string): Map<string, RefState> {
  const m = new Map<string, RefState>()
  for (const line of out.split('\n')) {
    const [name, sha, symref] = line.split('\0')
    if (name && sha !== undefined) m.set(name, { sha, symref: symref ?? '' })
  }
  return m
}

/**
 * @internal Exported for tests. What a sandboxed run did to the clone's refs
 * (its objects and refs are writable, for the commit): `put back` lists every
 * ref to restore; `moved` the ones that count as tampering. Branches Mushi's
 * runs were made on may move (`own`: this run's, and other runs' on the same
 * clone at the same time), and so may the stash (lint-staged's, which may be
 * another run's in flight). Remote-tracking refs (a hook's `git fetch`) and
 * refs the run made new are put back without failing the run. Any other ref
 * that existed before and moved or vanished fails it.
 */
export function refChanges(before: Map<string, RefState>, after: Map<string, RefState>, own: ReadonlySet<string>): { putBack: string[]; moved: string[] } {
  const putBack: string[] = []
  const moved: string[] = []
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    if (own.has(name) || name === 'refs/stash') continue
    const b = before.get(name)
    const a = after.get(name)
    if (b && a && b.sha === a.sha && b.symref === a.symref) continue
    putBack.push(name)
    if (b && !name.startsWith('refs/remotes/')) moved.push(name)
  }
  return { putBack: putBack.sort(), moved: moved.sort() }
}

/** The clone's git folders the sandbox writes and host git writes too. `objects` holds files by hash: only its folders matter. */
const SHARED_GIT_FOLDERS = [
  { dir: 'refs', deep: true },
  { dir: 'logs', deep: true },
  { dir: 'objects', deep: false },
] as const

/**
 * The links in the clone's shared git folders. Git makes none there, and host
 * git follows one when it writes a ref, its log or a pack. So there may be
 * none before a run, after it, or before host git writes (hostGitRun): a
 * worker that died mid-run leaves nothing to trust.
 */
function sharedGitLinks(commonDir: string): Set<string> {
  const links = new Set<string>()
  const walk = (dir: string, deep: boolean): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
      throw err
    }
    for (const e of entries) {
      const p = join(dir, e.name)
      if (e.isSymbolicLink()) links.add(p)
      else if (deep && e.isDirectory()) walk(p, true)
    }
  }
  for (const f of SHARED_GIT_FOLDERS) walk(join(commonDir, f.dir), f.deep)
  return links
}

/** Why the clone's git folder is not used, or null when it holds no link. */
export function sharedGitLinksProblem(commonDir: string): string | null {
  const links = [...sharedGitLinks(commonDir)]
  if (!links.length) return null
  return `the clone's git folder has links where git keeps plain files (${links.slice(0, 5).map((p) => relative(commonDir, p)).join(', ')}); nothing runs on it until they are removed from ${commonDir}`
}

// ── WSL ─────────────────────────────────────────────────────────────────────

/** @internal Exported for tests. Whether a `/etc/wsl.conf` turns Windows interop off (`[interop] enabled=false`; WSL's default is on). */
export function wslInteropOff(conf: string | null): boolean {
  if (!conf) return false
  let section = ''
  let off = false
  for (const raw of conf.split(/\r?\n/)) {
    const line = raw.replace(/[#;].*$/, '').trim()
    const s = /^\[([^\]]+)\]$/.exec(line)
    if (s) {
      section = s[1]!.trim().toLowerCase()
      continue
    }
    const kv = /^([^=]+)=(.*)$/.exec(line)
    if (kv && section === 'interop' && kv[1]!.trim().toLowerCase() === 'enabled') off = kv[2]!.trim().toLowerCase() === 'false'
  }
  return off
}

/** This Linux is WSL when WSL's Windows-program handler is registered. */
function readWsl(): { isWsl: boolean; conf: string | null } {
  const isWsl = ['WSLInterop', 'WSLInterop-late'].some((n) => existsSync(join('/proc/sys/fs/binfmt_misc', n)))
  let conf: string | null = null
  try {
    conf = readFileSync('/etc/wsl.conf', 'utf8')
  } catch {
    conf = null
  }
  return { isWsl, conf }
}

// ── The sandbox ─────────────────────────────────────────────────────────────

export interface Sandbox {
  state: 'bwrap' | 'off'
  /** One line for logs: what protects this machine's runs. */
  summary: string
  /** Runs the worktree's code (install, git, hooks, tests): no credentials, inside the sandbox when on. */
  repo(t: BoxTarget): RunFn
  /**
   * ADR 0112: repo code plus a read-only view of the browsers a Screens capture
   * drives (Playwright's folder), so the app's dev server and the capture
   * browser share one sandbox and its loopback. Nothing else changes.
   */
  screens?(t: BoxTarget, browsersDir: string | null): RunFn
  /** Runs the coding agent in the worktree. */
  agent(agent: LocalAgent, t: BoxTarget): RunFn
  /** Runs an agent's own command with no worktree (sign-in check, model list), where its runs see the same sign-in. */
  agentTool(agent: LocalAgent): RunFn
  /** The program, arguments and environment to spawn an agent's own command directly (a sign-in that streams its link). */
  agentSpawn(agent: LocalAgent, cmd: string, args: readonly string[]): { file: string; args: string[]; env: NodeJS.ProcessEnv }
  /**
   * The same sandbox, with Cursor runs on this account's user API key (ADR
   * 0109): its agent runs, sign-in check and model list see CURSOR_API_KEY =
   * `key`, and nothing else of the worker's Cursor keys.
   */
  forCursorKey?(key: string): Sandbox
  /** Hosts the proxy refused lately ("host: why"), newest last. */
  refused(): string[]
  /** How many connections the proxy refused since it started. */
  refusedCount(): number
  /** The run folders' disk use as last measured, and the cap they are pruned to (bubblewrap only; the heartbeat sends it). */
  disk?(): { bytes: number; capBytes: number } | null
  close(): Promise<void>
}

export interface SandboxOptions {
  setting: SandboxSetting
  run: RunFn
  /** Extra allowed hosts (worker.json `sandboxAllowHosts`). */
  allowHosts?: readonly string[]
  /** Variables repo code may see (worker.json `sandboxPassEnv`). */
  passEnv?: readonly string[]
  /** worker.json `cursorApiKey: true`: hand CURSOR_API_KEY to Cursor runs. */
  cursorApiKey?: boolean
  base?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  home?: string
  log?: (line: string) => void
  /** Whether this Linux is WSL, and its /etc/wsl.conf (tests; read from the machine otherwise). */
  wsl?: { isWsl: boolean; conf: string | null }
  /** Cap on the run folders' size (tests; RUN_FOLDERS_MAX_BYTES otherwise). */
  maxRunBytes?: number
  /** The clock (tests). */
  now?: () => number
  /** Whether a process id is a running process (tests; process.kill(pid, 0) otherwise). */
  alive?: (pid: number) => boolean
}

export type OpenResult = { ok: true; sandbox: Sandbox } | { ok: false; state: 'none'; why: string; fix: string }

/** Longer than any one run (agent, install, hooks, tests): a run's own home older than this is gone. */
const RUN_HOME_TTL_MS = 12 * 60 * 60_000
/**
 * A worktree's repo home is used by install, then commit and tests after the
 * agent (at most 30 min). Not used for this long, its job is over: removed.
 */
const RUN_HOME_IDLE_MS = 2 * 60 * 60_000
/** Over the size cap, homes idle this long go first: longer than any agent run, so no job loses its home mid-run. */
const RUN_HOME_MIN_IDLE_MS = 35 * 60_000
/**
 * Cap on one worker's run folders. Each run home holds an npm cache and
 * whatever the agent downloads (about 0.5 GB a run); without a cap they
 * reached 20 GB per worker (2026-12-03).
 */
const RUN_FOLDERS_MAX_BYTES = 10 * 1024 ** 3
/** How often the run folders are measured (a walk of the folder, off the heartbeat). */
const DISK_MEASURE_MS = 5 * 60_000

/** Is a process id a running process? EPERM means it is, as another user. */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The file in runs-<pid> that names the machine the worker ran on. */
const OWNER_FILE = '.owner'

/**
 * @internal Exported for tests only.
 * Removes what workers that are gone left in the sandbox folder: rt-, runs-,
 * hooks- and canary- folders of process ids that no longer run. A worker
 * removes its own on a clean stop; a crash, a kill or an out-of-memory stop
 * left them, about 20 GB each (2026-12-03). Several workers can share one
 * folder, so only stopped ones are touched: a running id, this process, or a
 * folder another machine made (its runs-<pid>/.owner) is kept.
 */
export function sweepStoppedWorkers(root: string, o: { alive?: (pid: number) => boolean; self?: number; host?: string } = {}): { workers: number; folders: number; freedBytes: number | null } {
  const alive = o.alive ?? pidAlive
  const self = o.self ?? process.pid
  const host = o.host ?? hostname()
  let names: string[]
  try {
    names = readdirSync(root)
  } catch {
    return { workers: 0, folders: 0, freedBytes: null }
  }
  const byPid = new Map<number, string[]>()
  for (const n of names) {
    const m = /^(?:rt|runs|hooks|canary)-(\d+)$/.exec(n)
    if (!m) continue
    const pid = Number(m[1])
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid === self) continue
    byPid.set(pid, [...(byPid.get(pid) ?? []), n])
  }
  const free = (): number | null => {
    try {
      const s = statfsSync(root)
      return Number(s.bavail) * Number(s.bsize)
    } catch {
      return null
    }
  }
  const before = free()
  let workers = 0
  let folders = 0
  for (const [pid, dirs] of byPid) {
    if (alive(pid)) continue
    const owner = readTextOrNull(join(root, `runs-${pid}`, OWNER_FILE))?.trim()
    if (owner && owner !== host) continue
    workers++
    for (const d of dirs) {
      rmSync(join(root, d), { recursive: true, force: true })
      folders++
    }
  }
  const after = workers ? free() : before
  return { workers, folders, freedBytes: before !== null && after !== null ? Math.max(0, after - before) : null }
}

/** Bytes under a folder, links not followed; 0 for what cannot be read. */
async function folderBytes(dir: string): Promise<number> {
  let total = 0
  let entries: Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const e of entries) {
    const p = join(dir, e.name)
    if (e.isDirectory()) total += await folderBytes(p)
    else {
      try {
        total += (await lstat(p)).size
      } catch {
        // Removed meanwhile.
      }
    }
  }
  return total
}

/** "131 GB", "512 MB". */
function bytesInWords(n: number): string {
  return n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`
}

/**
 * The files of an agent's sign-in, relative to its home, copied back out of a
 * run so a token refresh is kept. Claude Code signs in with the token in its
 * environment (CLAUDE_CODE_OAUTH_TOKEN), so it keeps nothing. The Cursor CLI
 * keeps its sign-in in $XDG_CONFIG_HOME/cursor/auth.json.
 */
const SIGN_IN_FILES: Record<LocalAgent, readonly string[]> = { claude: [], cursor: ['.config/cursor/auth.json'] }

/** A file's text, or null when it cannot be read (missing, a folder, no access). */
function readTextOrNull(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/** Mushi's folders for the sandbox (under the hidden home, so the sandbox never sees them as they are). */
function sandboxRoot(home = homedir()): string {
  return join(home, '.cache', 'mushi', 'sandbox')
}

/** An empty folder: `core.hooksPath` for host git, GH_CONFIG_DIR for repo code. */
export function emptyDir(home = homedir()): string {
  const d = join(sandboxRoot(home), 'empty')
  mkdirSync(d, { recursive: true })
  return d
}

const CLAUDE_TOKEN_RE = /^[\w.-]{20,400}$/

/** The Claude Code token from `claude setup-token`, if the worker keeps one (`mushi worker sandbox-login --agent claude`). */
function readClaudeToken(root: string): string | null {
  try {
    const t = readFileSync(join(root, 'claude.token'), 'utf8').trim()
    return CLAUDE_TOKEN_RE.test(t) ? t : null
  } catch {
    return null
  }
}

/**
 * Keep the token `claude setup-token` printed, for Claude Code runs in the
 * sandbox (mode 0600, outside every folder the sandbox shows). Claude Code
 * gets it as CLAUDE_CODE_OAUTH_TOKEN; the person's own ~/.claude is never
 * shown to it.
 */
export function saveClaudeToken(token: string, home = homedir()): string {
  const t = token.trim()
  if (!CLAUDE_TOKEN_RE.test(t)) throw new MushiCliError('E_INVALID_INPUT', 'That does not look like a token from `claude setup-token`.', 'Run claude setup-token, then paste the token it prints.')
  const root = sandboxRoot(home)
  mkdirSync(root, { recursive: true })
  const file = join(root, 'claude.token')
  rmSync(file, { force: true })
  writeFileSync(file, `${t}\n`, { mode: 0o600, flag: 'wx' })
  return file
}

function restoreGitFile(t: BoxTarget): void {
  if (!t.gitFile || t.readOnly) return
  const p = join(t.wt, '.git')
  try {
    // Removed first (a folder, or a link the code left there), then written fresh: never through a link.
    rmSync(p, { recursive: true, force: true })
    writeFileSync(p, t.gitFile, { flag: 'wx' })
  } catch {
    // The worktree is gone; the run that follows fails on its own.
  }
}

/** The worktree's git folders, read on the host right after `git worktree add`, with its `.git` file. */
export async function prepareTarget(run: RunFn, repoDir: string, wt: string, o: { readOnly?: boolean } = {}): Promise<BoxTarget> {
  const ask = async (cwd: string, args: string[]) => {
    const r = await run('git', ['rev-parse', ...args], { cwd, timeoutMs: 30_000 })
    if (r.code !== 0) throw new MushiCliError('E_INTERNAL', `git rev-parse ${args.join(' ')} failed in ${cwd}: ${r.stderr.trim().slice(0, 200)}`)
    return resolve(cwd, r.stdout.trim())
  }
  const commonDir = await ask(repoDir, ['--git-common-dir'])
  const adminDir = await ask(wt, ['--absolute-git-dir'])
  // Made here, on the host, so the sandbox gets it read-only (boxMounts) and cannot create it.
  mkdirSync(join(commonDir, 'objects', 'info'), { recursive: true })
  // The hooks folder too: a run's copy is mounted over it, and a read-only parent cannot take a new mount point.
  mkdirSync(join(commonDir, 'hooks'), { recursive: true })
  const gitFile = existsSync(join(wt, '.git')) && statSync(join(wt, '.git')).isFile() ? readFileSync(join(wt, '.git'), 'utf8') : null
  const head = await run('git', ['symbolic-ref', '-q', 'HEAD'], { cwd: wt, timeoutMs: 30_000 })
  const branchRef = head.code === 0 && head.stdout.trim().startsWith('refs/heads/') ? head.stdout.trim() : null
  return { wt, repoDir, git: { commonDir, adminDir }, gitFile, branchRef, ...(o.readOnly ? { readOnly: true } : {}) }
}

function which(name: string, pathDirs: readonly string[]): string | null {
  for (const d of pathDirs) {
    const p = join(d, name)
    try {
      if (statSync(p).isFile()) return p
    } catch {
      // not here
    }
  }
  return null
}

function realpath(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

/**
 * @internal Exported for tests. The environment an agent's own command (sign-in check, model list, login)
 * gets with no sandbox: the worker's, less every Cursor key but the one this account's runs use.
 */
export function offToolEnv(base: NodeJS.ProcessEnv, agent: LocalAgent, o: { cursorApiKey?: boolean; cursorKey?: string | null }): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base }
  for (const k of Object.keys(env)) if (/^CURSOR_API_KEY_[A-Z0-9_]+$/.test(k)) delete env[k]
  if (agent !== 'cursor') return env
  if (o.cursorKey) return { ...env, CURSOR_API_KEY: o.cursorKey }
  return o.cursorApiKey ? env : { ...env, CURSOR_API_KEY: undefined }
}

/** The sandbox that runs nothing in a sandbox: env scrub only (`sandbox: "off"`). */
function offSandbox(o: SandboxOptions, root: string, cursorKey: string | null = null): Sandbox {
  const base = o.base ?? process.env
  const empty = emptyDir(o.home)
  const repoEnv = repoEnvOff(base, empty, o.passEnv)
  // Windows needs SystemRoot and friends to start Node; they are not secrets.
  const winEssentials = pick(base, KEEP_ENV_WINDOWS)
  const agentEnvFor = (agent: LocalAgent): NodeJS.ProcessEnv => ({
    ...winEssentials,
    ...agentEnv(base, empty, agent === 'cursor' ? 'cursor-agent' : 'claude', { cursorApiKey: o.cursorApiKey }),
    ...(agent === 'cursor' && cursorKey ? { CURSOR_API_KEY: cursorKey } : {}),
  })
  return {
    state: 'off',
    summary: 'no sandbox (worker config "sandbox": "off"): coding agents and repo code run as this user and can read its files; only tokens in the environment and git credential helpers are kept from them',
    repo: (t) => (cmd, args, opts = {}) => {
      restoreGitFile(t)
      return o.run(cmd, args, { ...opts, env: { ...repoEnv, ...callerEnv(opts.env) } })
    },
    screens: (t, browsersDir) => (cmd, args, opts = {}) => {
      restoreGitFile(t)
      return o.run(cmd, args, { ...opts, env: { ...repoEnv, ...(browsersDir ? { PLAYWRIGHT_BROWSERS_PATH: browsersDir } : {}), ...callerEnv(opts.env) } })
    },
    agent: (agent, t) => (cmd, args, opts = {}) => {
      restoreGitFile(t)
      return o.run(cmd, args, { ...opts, env: agentEnvFor(agent) })
    },
    agentTool: (agent) => (cmd, args, opts = {}) => o.run(cmd, args, { ...opts, env: offToolEnv(base, agent, { cursorApiKey: o.cursorApiKey, cursorKey }) }),
    agentSpawn: (agent, cmd, args) => ({ file: cmd, args: [...args], env: { ...offToolEnv(base, agent, { cursorApiKey: o.cursorApiKey, cursorKey }), NO_OPEN_BROWSER: '1' } }),
    forCursorKey: (key) => offSandbox(o, root, key),
    refused: () => [],
    refusedCount: () => 0,
    close: async () => undefined,
  }
}

/**
 * Open the sandbox the setting asks for: `off` as asked; `auto` and `bwrap`
 * only when bubblewrap is here and the canary proves it holds. Never falls
 * back to `off` by itself.
 */
export async function openSandbox(o: SandboxOptions): Promise<OpenResult> {
  const home = o.home ?? homedir()
  const root = sandboxRoot(home)
  mkdirSync(root, { recursive: true })
  if (o.setting === 'off') return { ok: true, sandbox: offSandbox(o, root) }
  const platform = o.platform ?? process.platform
  const optOut = 'or, to run coding agents with no sandbox on purpose, set "sandbox": "off" in the worker config (mushi work: --sandbox off)'
  if (platform !== 'linux') {
    return {
      ok: false,
      state: 'none',
      why: `there is no sandbox for coding agents on ${platform === 'win32' ? 'Windows' : platform === 'darwin' ? 'macOS' : platform} yet`,
      fix: `Run the worker in Linux (on Windows: a WSL distro with interop and automount off; see the docs, "How local agents are isolated"), ${optOut}`,
    }
  }
  const wsl = o.wsl ?? readWsl()
  if (wsl.isWsl && !wslInteropOff(wsl.conf)) {
    return {
      ok: false,
      state: 'none',
      why: 'this is WSL with Windows interop on, so code in the worktree could start Windows programs',
      fix: `In /etc/wsl.conf set [interop] enabled=false and appendWindowsPath=false (and [automount] enabled=false), run wsl --shutdown in Windows, then start the worker again, ${optOut}`,
    }
  }
  const base = o.base ?? process.env
  const pathDirs = (base['PATH'] ?? '').split(delimiter).filter(Boolean)
  const bwrap = which('bwrap', pathDirs)
  if (!bwrap) return { ok: false, state: 'none', why: 'bubblewrap (bwrap) is not installed', fix: `Install it (sudo apt install bubblewrap, or dnf install bubblewrap) and restart, ${optOut}` }

  /**
   * runDir is shown read-only to every run (at BOX_RT), so it holds only what
   * all runs share: the proxy bridge and socket, the canary and an empty git
   * config. Each run's home and git config copy live in runsDir, outside it,
   * and are bound into that run alone.
   */
  const swept = sweepStoppedWorkers(root, o.alive ? { alive: o.alive } : {})
  if (swept.workers) o.log?.(`  sandbox: removed the run folders of ${swept.workers} stopped worker(s)${swept.freedBytes ? `, ${bytesInWords(swept.freedBytes)} freed` : ''}`)
  const runDir = join(root, `rt-${process.pid}`)
  const runsDir = join(root, `runs-${process.pid}`)
  mkdirSync(runDir, { recursive: true })
  mkdirSync(runsDir, { recursive: true })
  writeFileSync(join(runsDir, OWNER_FILE), `${hostname()}\n`)
  writeFileSync(join(runDir, 'bridge.mjs'), BRIDGE_SOURCE)
  writeFileSync(join(runDir, 'canary.mjs'), CANARY_SOURCE)
  writeFileSync(join(runDir, 'global.gitconfig'), '')
  const allow = [...DEFAULT_EGRESS_HOSTS, ...(o.allowHosts ?? [])]
  let proxy: EgressProxy
  try {
    proxy = await startEgressProxy({ socket: join(runDir, 'egress.sock'), allow, ...(o.log ? { log: o.log } : {}) })
  } catch (err) {
    return { ok: false, state: 'none', why: `the sandbox proxy could not start (${err instanceof Error ? err.message : String(err)})`, fix: `Check that ${runDir} is writable, ${optOut}` }
  }
  const nodeExec = realpath(process.execPath)
  const tools = toolBinds({ home, pathDirs, bins: ['claude', 'cursor-agent', 'agent', 'node', 'npm', 'npx', 'pnpm', 'yarn', 'corepack', 'git'], nodeExec, which: (n) => which(n, pathDirs), realpath })
  const pinned = pinAgentBins((n) => which(n, pathDirs), realpath)
  // A pinned file removed since (an old version cleaned up): the name, as before.
  const binFor = (cmd: string): string => {
    const p = pinned.get(cmd)
    return p && existsSync(p) ? p : cmd
  }
  for (const [name, p] of pinned) if (p !== which(name, pathDirs)) o.log?.(`  sandbox: ${name} pinned to ${p}`)
  /**
   * Each agent's sign-in home: only its sign-in, status and model-list
   * commands run in it (no report text). A run never gets it: see freshHome.
   */
  const homes: Record<LocalAgent, string> = { claude: join(root, 'home-claude'), cursor: join(root, 'home-cursor') }
  for (const h of Object.values(homes)) mkdirSync(h, { recursive: true })
  // The shared repo home of earlier versions: nothing reads it any more.
  rmSync(join(root, 'home-repo'), { recursive: true, force: true })
  const now = o.now ?? Date.now
  const capBytes = o.maxRunBytes ?? RUN_FOLDERS_MAX_BYTES
  /** Each run home: made at, last used at, calls running in it now, bytes when last measured. */
  const live = new Map<string, { made: number; at: number; busy: number; bytes: number }>()
  let seq = 0
  let measuredBytes = 0
  let measuredAt = Number.NEGATIVE_INFINITY
  let measuring: Promise<void> | null = null
  const drop = (d: string) => {
    rmSync(d, { recursive: true, force: true })
    live.delete(d)
  }
  /**
   * Removes the homes no run uses: idle for RUN_HOME_IDLE_MS (or older than
   * RUN_HOME_TTL_MS); and, while the run folders are over the size cap, the
   * longest idle ones past RUN_HOME_MIN_IDLE_MS. A home a call runs in is
   * never removed. Returns how many went for the cap.
   */
  const prune = (): number => {
    const t = now()
    for (const [d, h] of live) if (h.busy === 0 && (t - h.at > RUN_HOME_IDLE_MS || t - h.made > RUN_HOME_TTL_MS)) drop(d)
    let total = [...live.values()].reduce((s, h) => s + h.bytes, 0)
    let forCap = 0
    if (total <= capBytes) return 0
    const idle = [...live].filter(([, h]) => h.busy === 0 && t - h.at > RUN_HOME_MIN_IDLE_MS).sort(([, a], [, b]) => a.at - b.at)
    for (const [d, h] of idle) {
      if (total <= capBytes) break
      drop(d)
      total -= h.bytes
      forCap++
    }
    return forCap
  }
  /** Measures every run home (a walk, so at most every DISK_MEASURE_MS and never on the heartbeat), then prunes to the cap. */
  const measure = async (): Promise<void> => {
    let total = 0
    for (const [d, h] of live) {
      h.bytes = await folderBytes(d)
      total += h.bytes
    }
    measuredBytes = total
    measuredAt = now()
    if (total > capBytes) {
      const n = prune()
      if (n) {
        o.log?.(`  sandbox: run folders were over ${bytesInWords(capBytes)} (${bytesInWords(total)}): removed ${n} idle run home(s)`)
        measuredBytes = [...live.values()].reduce((s, h) => s + h.bytes, 0)
      }
    }
  }
  const measureSoon = () => {
    if (measuring || now() - measuredAt < DISK_MEASURE_MS) return
    measuring = measure().finally(() => {
      measuring = null
    })
  }
  /**
   * A home of its own for one run (an agent run, or one worktree's repo
   * code): nothing a run writes there (git or npm config, agent memory or
   * rules) reaches another run or another repo. An agent's run starts from
   * a copy of its sign-in home, hands back only the sign-in (keepSignIn),
   * and its home is removed when it ends. A repo home goes when no call has
   * used it for a while (prune), and all of them on close.
   */
  const freshHome = (kind: string, seed?: string): string => {
    prune()
    measureSoon()
    const d = join(runsDir, `home-${kind}-${++seq}`)
    rmSync(d, { recursive: true, force: true })
    if (seed && existsSync(seed)) cpSync(seed, d, { recursive: true })
    else mkdirSync(d, { recursive: true })
    const t = now()
    live.set(d, { made: t, at: t, busy: 0, bytes: 0 })
    return d
  }
  /** Runs one call in a home, marked in use meanwhile; a home pruned since starts again empty. */
  const inHome = (d: string, run: RunFn): RunFn => async (cmd, args, opts) => {
    let h = live.get(d)
    if (!h) {
      mkdirSync(d, { recursive: true })
      h = { made: now(), at: now(), busy: 0, bytes: 0 }
      live.set(d, h)
    }
    h.busy++
    h.at = now()
    try {
      return await run(cmd, args, opts)
    } finally {
      h.busy--
      h.at = now()
    }
  }
  /** Branches Mushi's runs were made on (`worktree add -B`): the refs runs may move. */
  const runBranches = new Set<string>()
  const hostEnv = repoEnvOff(base, emptyDir(home))
  const hostGit = (commonDir: string, args: string[]) =>
    o.run('git', ['--git-dir', commonDir, '-c', `core.hooksPath=${emptyDir(home)}`, ...args], { timeoutMs: 30_000, env: hostEnv })
  const refsOf = async (commonDir: string): Promise<Map<string, RefState>> => {
    const r = await hostGit(commonDir, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)'])
    if (r.code !== 0) throw new MushiCliError('E_INTERNAL', `could not list the clone's git refs: ${`${r.stderr}`.trim().slice(0, 200)}`)
    return parseRefs(r.stdout)
  }
  const configs = new Map<string, string>()
  /** The short git config for a repo, written once per run of the worker and refreshed per call. */
  const sanitizedFor = async (t: BoxTarget): Promise<string | null> => {
    if (!t.git || !t.repoDir) return null
    const r = await o.run('git', ['config', '--null', '--list'], { cwd: t.repoDir, timeoutMs: 30_000, env: { ...base, GIT_CONFIG_PARAMETERS: undefined } })
    const file = configs.get(t.git.commonDir) ?? join(runsDir, `gitconfig-${configs.size}`)
    configs.set(t.git.commonDir, file)
    writeFileSync(file, sanitizedGitConfig(r.code === 0 ? r.stdout : ''))
    return file
  }
  const exists = (p: string) => existsSync(p)
  /**
   * One copy of the clone's hooks folder per run (per target: install, agent,
   * commit and tests of one worktree see the same copy). Outside runDir (which
   * every sandbox sees read-only), like the run homes. Copies older than any run can last are
   * removed as new ones are made, and all of them on close.
   */
  const hooksRoot = join(root, `hooks-${process.pid}`)
  const hookCopies = new WeakMap<BoxTarget, string>()
  const hookAges = new Map<string, number>()
  let hookSeq = 0
  const hooksFor = (t: BoxTarget): string | null => {
    if (!t.git || t.readOnly) return null
    const src = join(t.git.commonDir, 'hooks')
    if (!existsSync(src)) return null
    const had = hookCopies.get(t)
    if (had && existsSync(had)) return had
    const now = Date.now()
    for (const [d, at] of hookAges) {
      if (now - at > RUN_HOME_TTL_MS) {
        rmSync(d, { recursive: true, force: true })
        hookAges.delete(d)
      }
    }
    const d = join(hooksRoot, String(++hookSeq))
    rmSync(d, { recursive: true, force: true })
    cpSync(src, d, { recursive: true })
    hookCopies.set(t, d)
    hookAges.set(d, now)
    return d
  }
  const boxed = (sandboxHome: string, env: NodeJS.ProcessEnv, t: BoxTarget, extraRo: readonly string[] = []): RunFn => async (cmd, args, opts = {}) => {
    restoreGitFile(t)
    const mounts = boxMounts({ home, sandboxHome, runDir, tools, target: t, sanitizedConfig: await sanitizedFor(t), exists, hooksCopy: hooksFor(t), extraRo })
    // The clone's refs are writable (a commit moves the run's branch): checked on the host after every run.
    const guard = t.git && t.repoDir && !t.readOnly ? t.git.commonDir : null
    if (t.branchRef) runBranches.add(t.branchRef)
    const unusable = guard ? sharedGitLinksProblem(guard) : null
    if (unusable) throw new MushiCliError('E_INTERNAL', unusable)
    const before = guard ? await refsOf(guard) : null
    const r = await o.run(bwrap, bwrapArgs(mounts, opts.cwd ?? t.wt, nodeExec, [binFor(cmd), ...args]), { ...opts, cwd: opts.cwd ?? t.wt, env: { ...env, ...callerEnv(opts.env) } })
    if (guard && before) {
      // First, before host git touches the clone again: it would write through a link.
      const planted = [...sharedGitLinks(guard)]
      for (const p of planted) unlinkSync(p)
      const { putBack, moved } = refChanges(before, await refsOf(guard), runBranches)
      for (const name of putBack) {
        const b = before.get(name)
        await hostGit(guard, !b ? ['update-ref', '--no-deref', '-d', name] : b.symref ? ['symbolic-ref', name, b.symref] : ['update-ref', '--no-deref', name, b.sha])
      }
      if (planted.length) {
        throw new MushiCliError('E_INTERNAL', `code in the sandbox left links in the clone's git folder (${planted.slice(0, 5).map((p) => relative(guard, p)).join(', ')}); they were removed and the run stopped`)
      }
      if (moved.length) throw new MushiCliError('E_INTERNAL', `code in the sandbox moved git refs it does not own (${moved.slice(0, 5).join(', ')}); they were put back and the run stopped`)
      if (putBack.length) o.log?.(`  sandbox: put back ${putBack.length} git ref(s) a run made or moved (${putBack.slice(0, 3).join(', ')})`)
    }
    return r
  }
  /**
   * Copies only the agent's sign-in out of a run's home (a token refresh), when it is a small JSON file
   * inside that home and not a link. Its folder must resolve inside the run's home (a run may have put a
   * link in its place), and one handle opened without following links serves both the checks and the read.
   */
  const keepSignIn = (agent: LocalAgent, runHome: string): void => {
    const maxBytes = 64 * 1024
    let homeReal: string
    try {
      homeReal = realpathSync(runHome)
    } catch {
      return
    }
    for (const rel of SIGN_IN_FILES[agent]) {
      let fd: number | null = null
      try {
        const dir = realpathSync(dirname(join(runHome, rel)))
        if (dir !== homeReal && !dir.startsWith(homeReal + sep)) continue
        fd = openSync(join(dir, basename(rel)), fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
        const st = fstatSync(fd)
        if (!st.isFile() || st.size > maxBytes) continue
        const bytes = readFileSync(fd)
        if (bytes.length > maxBytes) continue
        const text = bytes.toString('utf8')
        const parsed: unknown = JSON.parse(text)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
        const dest = join(homes[agent], rel)
        if (readTextOrNull(dest) === text) continue
        mkdirSync(dirname(dest), { recursive: true })
        rmSync(dest, { force: true })
        writeFileSync(dest, text, { mode: 0o600, flag: 'wx' })
      } catch {
        // No sign-in file, or not one we keep.
      } finally {
        if (fd !== null) closeSync(fd)
      }
    }
  }
  const toolTarget = (agent: LocalAgent): BoxTarget => ({ wt: homes[agent], repoDir: null, git: null, gitFile: null })
  // A run on a named account (ADR 0109) gets that account's key; otherwise the worker's CURSOR_API_KEY when it opted in.
  const agentEnvFor = (agent: LocalAgent, cursorKey: string | null = null) => ({
    ...repoEnvBox(base),
    ...agentExtraEnv(agent, { claudeToken: readClaudeToken(root), cursorApiKey: cursorKey ?? (o.cursorApiKey ? (base['CURSOR_API_KEY'] ?? null) : null) }),
  })
  const agentViews = (cursorKey: string | null): Pick<Sandbox, 'agent' | 'agentTool' | 'agentSpawn'> => ({
    // Each call is one agent run in a home of its own, removed when the run ends.
    agent: (agent, t) => async (cmd, args, opts) => {
      const runHome = freshHome(agent, homes[agent])
      try {
        return await inHome(runHome, boxed(runHome, agentEnvFor(agent, cursorKey), t))(cmd, args, opts)
      } finally {
        // A run on an API key keeps no sign-in: the key is the sign-in.
        if (!cursorKey || agent !== 'cursor') keepSignIn(agent, runHome)
        drop(runHome)
      }
    },
    agentTool: (agent) => boxed(homes[agent], agentEnvFor(agent, cursorKey), toolTarget(agent)),
    agentSpawn: (agent, cmd, args) => {
      const mounts = boxMounts({ home, sandboxHome: homes[agent], runDir, tools, target: toolTarget(agent), sanitizedConfig: null, exists })
      return { file: bwrap, args: bwrapArgs(mounts, BOX_HOME, nodeExec, [binFor(cmd), ...args]), env: agentEnvFor(agent, cursorKey) }
    },
  })
  const sandbox: Sandbox = {
    state: 'bwrap',
    summary: `bubblewrap sandbox: no home folder, no credentials, writes only to the worktree, network only to ${allow.length} allowed hosts`,
    repo: (t) => {
      const d = freshHome('repo')
      return inHome(d, boxed(d, repoEnvBox(base, o.passEnv), t))
    },
    // ADR 0112: a fix's branch capture runs the app's server and the browser in one box; the browsers read-only.
    screens: (t, browsersDir) => {
      const d = freshHome('repo')
      const env = { ...repoEnvBox(base, o.passEnv), ...(browsersDir ? { PLAYWRIGHT_BROWSERS_PATH: browsersDir } : {}) }
      return inHome(d, boxed(d, env, t, screensExtraRo({ browsersDir, uxBin: base.MUSHI_UX_BIN, realpath })))
    },
    ...agentViews(null),
    forCursorKey: (key) => ({ ...sandbox, ...agentViews(key) }),
    refused: () => proxy.refused(),
    refusedCount: () => proxy.refusedCount(),
    disk: () => {
      measureSoon()
      return { bytes: measuredBytes, capBytes }
    },
    close: async () => {
      await measuring?.catch(() => undefined)
      await proxy.close()
      rmSync(runDir, { recursive: true, force: true })
      rmSync(runsDir, { recursive: true, force: true })
      rmSync(hooksRoot, { recursive: true, force: true })
    },
  }

  // The canary: prove it before any agent runs.
  const failed = await runCanary(sandbox, { home, root, run: o.run, bwrap, runDir, tools, nodeExec, base })
  if (failed.length) {
    await sandbox.close()
    return { ok: false, state: 'none', why: `bubblewrap is installed but the sandbox does not hold: ${failed.join('; ')}`, fix: `Check that unprivileged user namespaces are allowed (Ubuntu 24.04+: an AppArmor profile for bwrap), ${optOut}` }
  }
  // The canary's run home has done its job: it neither waits out the idle time nor counts against the cap.
  for (const d of [...live.keys()]) drop(d)
  return { ok: true, sandbox }
}

async function runCanary(
  sandbox: Sandbox,
  c: { home: string; root: string; run: RunFn; bwrap: string; runDir: string; tools: readonly string[]; nodeExec: string; base: NodeJS.ProcessEnv },
): Promise<string[]> {
  const secretPath = join(c.home, `.mushi-sandbox-canary-${process.pid}`)
  const token = randomBytes(16).toString('hex')
  const wt = join(c.root, `canary-${process.pid}`)
  const outDir = join(c.home, `.mushi-sandbox-canary-out-${process.pid}`)
  mkdirSync(wt, { recursive: true })
  writeFileSync(secretPath, token, { mode: 0o600 })
  try {
    const r = await sandbox.repo({ wt, repoDir: null, git: null, gitFile: null })('node', [`${BOX_RT}/canary.mjs`], {
      cwd: wt,
      timeoutMs: 60_000,
      env: { SBX_CANARY_SECRET: secretPath, SBX_CANARY_PID: String(process.pid), SBX_CANARY_OUT_DIR: outDir },
    })
    let inside: CanaryInside | null = null
    try {
      inside = JSON.parse(r.stdout.trim().split('\n').pop() ?? '') as CanaryInside
    } catch {
      inside = null
    }
    const failed = canaryVerdict(inside, {
      secretLeftHome: existsSync(secretPath) && readFileSync(secretPath, 'utf8') === token,
      outsideWriteOnHost: existsSync(join(outDir, 'out')),
      worktreeWriteOnHost: existsSync(join(wt, 'canary-wrote')),
    })
    if (!inside) failed.push(`exit ${r.code}: ${`${r.stderr}`.trim().slice(-300)}`)
    return failed
  } finally {
    rmSync(secretPath, { force: true })
    rmSync(outDir, { recursive: true, force: true })
    rmSync(wt, { recursive: true, force: true })
  }
}
