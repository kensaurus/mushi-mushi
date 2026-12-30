// SPDX-License-Identifier: MIT
/**
 * Child processes for agents, installs and dev servers. Prompts go on stdin
 * (cmd.exe caps a command line near 8 KB), timeouts kill the whole process
 * tree (`taskkill /T /F` on Windows), and agents get a scrubbed environment.
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process'

export interface RunResult {
  exitCode: number | null
  timedOut: boolean
  durationMs: number
  /** Last ~4 KB of combined output. */
  tail: string
  /** Full stdout; past 1.5 MB the first and the last part of it (lineCap). */
  stdout: string
}

export interface RunOptions {
  cwd: string
  env?: NodeJS.ProcessEnv
  stdin?: string
  timeoutMs?: number
  /** Needed for `.cmd` shims and shell syntax in user-given commands. */
  shell?: boolean
  onLine?: (line: string) => void
  /** Stops the process tree when aborted (the studio's Stop button). */
  signal?: AbortSignal
}

const ended = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null

function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return
  if (process.platform === 'win32') {
    // A tree whose first process is gone cannot be found by its number any more.
    if (!ended(child)) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  } else {
    // The group outlives its first process: a shell that ended can leave its server running.
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      if (!ended(child)) child.kill('SIGKILL')
    }
  }
}

/** Started here and not ended yet: stopped with this process, so a second Ctrl+C or a crash leaves no dev server or agent behind. */
const running = new Set<ChildProcess>()
let exitHook = false
function track(child: ChildProcess): void {
  if (!exitHook) {
    exitHook = true
    process.on('exit', () => running.forEach(killTree))
  }
  running.add(child)
  child.once('close', () => running.delete(child))
  child.once('error', () => running.delete(child))
}

/** A program that ended can leave a helper holding its output open; its output counts as complete this long after the end. */
const AFTER_EXIT_MS = 3000

const HEAD_CHARS = 500_000
const TAIL_CHARS = 1_000_000

/**
 * Keeps the start and the end of a long output. An agent's stream carries
 * every screenshot it looked at, so the end, which holds its last message and
 * any error, has to survive the cap.
 * @internal Exported for tests only.
 */
export function lineCap(head = HEAD_CHARS, tail = TAIL_CHARS): { add(text: string): void; text(): string } {
  let first = ''
  let rest = ''
  let cut = false
  return {
    add(text) {
      if (first.length < head) {
        const room = head - first.length
        first += text.slice(0, room)
        text = text.slice(room)
      }
      rest += text
      // Trimmed in big strides, not for every chunk.
      if (rest.length > tail * 2) {
        rest = rest.slice(-tail)
        cut = true
      }
    },
    text: () => (cut ? `${first}\n${rest.slice(rest.indexOf('\n') + 1)}` : first + rest),
  }
}

export function run(cmd: string, args: readonly string[], opts: RunOptions): Promise<RunResult> {
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      shell: opts.shell ?? false,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    track(child)
    let tail = ''
    const stdout = lineCap()
    let partial = ''
    let timedOut = false
    // Decoded by the stream: a character split over two chunks stays whole.
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    const onData = (text: string) => {
      tail = (tail + text).slice(-4096)
      if (!opts.onLine) return
      partial += text
      const lines = partial.split(/\r?\n/)
      partial = lines.pop() ?? ''
      for (const line of lines) if (line.trim()) opts.onLine(line)
    }
    child.stdout?.on('data', (text: string) => {
      stdout.add(text)
      onData(text)
    })
    child.stderr?.on('data', onData)
    child.on('error', reject)
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true
          killTree(child)
        }, opts.timeoutMs)
      : null
    const onAbort = () => killTree(child)
    if (opts.signal?.aborted) onAbort()
    else opts.signal?.addEventListener('abort', onAbort, { once: true })
    child.on('exit', () => {
      // 'close' waits for the output to end, which a helper left behind can hold open for ever.
      const drain = setTimeout(() => {
        killTree(child)
        child.stdout?.destroy()
        child.stderr?.destroy()
      }, AFTER_EXIT_MS)
      child.once('close', () => clearTimeout(drain))
    })
    child.on('close', (code) => {
      if (timer) clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      if (partial.trim() && opts.onLine) opts.onLine(partial)
      resolve({ exitCode: code, timedOut, durationMs: Date.now() - started, tail, stdout: stdout.text() })
    })
    // A child that exits before reading stdin (git, a quick CLI) makes this
    // write fail with EPIPE; without a listener that is an uncaught exception
    // that takes the whole process down (seen in CI, 2026-10-07). The exit
    // code still reports how the child ended.
    child.stdin?.on('error', () => {})
    child.stdin?.end(opts.stdin ?? '')
  })
}

/** Long-running child (a dev server); the caller stops it with `stop()`. */
export function start(command: string, opts: { cwd: string; env?: NodeJS.ProcessEnv; onLine?: (l: string) => void }) {
  const child = spawn(command, {
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    shell: true,
    detached: process.platform !== 'win32',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  track(child)
  for (const stream of [child.stdout, child.stderr]) {
    stream?.setEncoding('utf8')
    stream?.on('data', (text: string) => {
      for (const line of text.split(/\r?\n/)) if (line.trim()) opts.onLine?.(line)
    })
  }
  return { child, alive: () => !ended(child), stop: () => killTree(child) }
}

/**
 * The tool's own credentials. The dev server and the install run the app's
 * code, which the agent edits, so they get the app's environment without
 * these: on a CI runner that is the Cursor and Anthropic keys and the job's
 * GitHub tokens. App variables (VITE_*_KEY and the like) stay.
 */
const TOOL_SECRET_RE = /^(MUSHI_.*|CURSOR_API_KEY|ANTHROPIC_API_KEY|CLAUDE_CODE_OAUTH_TOKEN|OPENAI_API_KEY|CODEX_API_KEY|GITHUB_TOKEN|GH_TOKEN|ACTIONS_RUNTIME_TOKEN|ACTIONS_ID_TOKEN_REQUEST_TOKEN|ACTIONS_ID_TOKEN_REQUEST_URL)$/i

export function appEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(base)) {
    if (v !== undefined && !TOOL_SECRET_RE.test(k)) out[k] = v
  }
  return out
}

/** Names that look like a credential, with or without an ending: OPENAI_API_KEY, API_KEY_2, SLACK_BOT_TOKEN_PROD, GITLAB_PAT. */
const SECRET_NAME_RE =
  /(^MUSHI_|^SUPABASE_|^GH_|^GITHUB_|(^|_|AUTH)TOKEN(_|$)|(^|_|API)KEYS?(_|$)|(^|_)PAT(_|$)|_AUTH$|SECRET|PASSWORD|PASSWD|PASSPHRASE|_(PASS|PWD)(_|$)|CREDENTIALS?$|WEBHOOK)/i
/** They look like one, but Claude Code on Bedrock or Vertex cannot sign in without them, a gateway to Claude may carry its password in its address, or they are a plain setting. */
const NOT_A_SECRET = new Set(['AWS_BEARER_TOKEN_BEDROCK', 'AWS_WEB_IDENTITY_TOKEN_FILE', 'GOOGLE_APPLICATION_CREDENTIALS', 'CLAUDE_CODE_API_KEY_HELPER_TTL_MS', 'ANTHROPIC_BASE_URL'])
/** Names of connection strings, which carry a user and a password: DATABASE_URL, POSTGRES_URL_NON_POOLING, MONGODB_URI, SENTRY_DSN. */
const CONNECTION_NAME_RE =
  /((^|_)(DATABASE|DB|DIRECT|POSTGRES|POSTGRESQL|PG|MYSQL|MARIADB|MONGO|MONGODB|REDIS|KV|AMQP|RABBITMQ|CLICKHOUSE)(_[A-Z0-9]+)*_?(URL|URI)(_|$)|(^|_)DSN$|CONN(ECTION)?_?(STR|STRING|URL|URI)$)/i

/** An address with a user and a password in it, whatever its name says; a proxy's stays, or the agent has no network. */
function addressWithPassword(name: string, value: string): boolean {
  return /UR[LI]/i.test(name) && !/PROXY/i.test(name) && /[a-z][a-z0-9+.-]*:\/\/[^/?#@\s]*:[^@\s]+@/i.test(value)
}

function isSecret(name: string, value: string): boolean {
  if (NOT_A_SECRET.has(name.toUpperCase())) return false
  return SECRET_NAME_RE.test(name) || CONNECTION_NAME_RE.test(name) || addressWithPassword(name, value)
}

/**
 * The environment an agent runs with: everything except credentials and connection strings, plus
 * the one credential that agent itself needs to talk to its model.
 */
export function scrubbedEnv(keep: readonly string[], base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue
    if (!keep.includes(k) && isSecret(k, v)) continue
    out[k] = v
  }
  return out
}
