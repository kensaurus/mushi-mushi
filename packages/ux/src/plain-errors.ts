// SPDX-License-Identifier: MIT
/**
 * What a person who mistypes, forgets or has not set something up reads in the
 * terminal: one sentence that says what is wrong, and the command to type next.
 * Checked values for the options live here too, so a wrong one stops the command
 * before a browser opens. `--max-pages abc` used to map nothing and end with
 * "0 screen(s)" and exit code 0, which reads as "all fine".
 */

import { connect } from 'node:net'
import { InvalidArgumentError } from 'commander'

/** The ways this tool can be started, as a person types them. */
const TYPED_AS = ['mushi ux', 'npx mushi-mushi ux', 'npx @mushi-mushi/ux'] as const

/**
 * Pure: how this command was typed, so the next command we print can be copied.
 * `mushi ux` says so itself (MUSHI_UX_TYPED_AS); npx leaves npm_command.
 */
export function typedAs(env: NodeJS.ProcessEnv = process.env): string {
  const told = TYPED_AS.find((t) => t === env.MUSHI_UX_TYPED_AS)
  if (told) return told
  return env.npm_command === 'exec' ? 'npx @mushi-mushi/ux' : 'mushi-ux'
}

/** Pure: `mushi-ux <command>` in a text becomes what the person types. Branch names (mushi-ux/…) stay. */
export function inTyped(text: string, as: string = typedAs()): string {
  return as === 'mushi-ux' ? text : text.replace(/(?<![\w@/.-])mushi-ux (?=[a-z-])/g, `${as} `)
}

const LOOPBACK_RE = /^(localhost|127(?:\.\d+){3}|\[::1\]|0\.0\.0\.0|.+\.localhost)$/i
const PRIVATE_RE = /^(10(?:\.\d+){3}|192\.168(?:\.\d+){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d+){2}|.+\.local)$/i

/** Option value: a web address. `localhost:5173` and `example.com` get their scheme. */
export function webAddress(raw: string): string {
  const v = raw.trim()
  const say = () => new InvalidArgumentError('Use a web address like http://localhost:5173 or https://example.com.')
  let full = v
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) {
    const host = v.split(/[/?#]/)[0]!.replace(/:\d+$/, '')
    const port = /:\d+$/.test(v.split(/[/?#]/)[0]!)
    if (!host || /[\s\\]/.test(v) || (!port && !host.includes('.') && !LOOPBACK_RE.test(host))) throw say()
    full = `${port || LOOPBACK_RE.test(host) || PRIVATE_RE.test(host) ? 'http' : 'https'}://${v}`
  }
  let url: URL
  try {
    url = new URL(full)
  } catch {
    throw say()
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) throw say()
  return full
}

/** Option value: a whole number in a range, kept as text (the commands turn it into a number). */
export function wholeNumber(min: number, max = Number.MAX_SAFE_INTEGER): (raw: string) => string {
  return (raw) => {
    const n = Number(raw)
    if (!/^\d+$/.test(raw.trim()) || n < min || n > max) {
      throw new InvalidArgumentError(max === Number.MAX_SAFE_INTEGER ? `Use a whole number, ${min} or more.` : `Use a whole number from ${min} to ${max}.`)
    }
    return raw.trim()
  }
}

/** Option value: more than nothing, fractions allowed (minutes, megabytes). */
export function moreThanZero(raw: string): string {
  const n = Number(raw)
  if (!raw.trim() || !Number.isFinite(n) || n <= 0) throw new InvalidArgumentError('Use a number above 0.')
  return raw.trim()
}

/** Option value: `desktop`, `phone` or both. An unknown name used to leave nothing to look at, and the audit called the page clean. */
export function viewportNames(raw: string): string {
  const names = raw.split(',').map((v) => v.trim().toLowerCase()).filter(Boolean)
  const wrong = names.filter((n) => n !== 'desktop' && n !== 'phone' && n !== 'mobile')
  if (!names.length || wrong.length) throw new InvalidArgumentError('Use desktop, phone, or desktop,phone.')
  return names.join(',')
}

/** Nothing listens on this port of this computer. Any other doubt (slow, a certificate, another host) is for the browser to settle. */
async function refusedHere(url: URL, timeoutMs: number): Promise<boolean> {
  if (!LOOPBACK_RE.test(url.hostname)) return false
  const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80)
  return new Promise((resolve) => {
    const socket = connect({ host: url.hostname.replace(/^\[|\]$/g, ''), port })
    const done = (refused: boolean) => {
      socket.destroy()
      resolve(refused)
    }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.once('connect', () => done(false))
    socket.once('error', (err: NodeJS.ErrnoException) => done(err.code === 'ECONNREFUSED'))
  })
}

/** What to say about an address nothing answers at. */
function nothingAnswers(url: string): string {
  const u = new URL(url)
  return LOOPBACK_RE.test(u.hostname)
    ? `Nothing is running at ${u.origin}. Start your app first (often \`npm run dev\`), check the address it prints, then run the same command with that address.`
    : `Nothing answers at ${u.origin}. Check the address and your internet connection, then run the same command again.`
}

/** Stops with a plain sentence when the app on this computer is not running, before a browser opens. */
export async function mustAnswer(url: string, timeoutMs = 3000): Promise<void> {
  if (await refusedHere(new URL(url), timeoutMs)) throw new Error(nothingAnswers(url))
}

/** The app shows its sign-in form where its pages should be. */
export class SignedOutError extends Error {
  constructor(url: string) {
    super(`${url} shows a sign-in form, so its pages cannot be checked. Sign in once with \`mushi-ux login --url ${new URL(url).origin}\`, then run the same command again, without --profile-dir or --no-profile (scorecard, explore and audit --review: with --signed-in).`)
    this.name = 'SignedOutError'
  }
}

/** Terminal colours in an installer's or a browser's output. */
const ANSI_RE = new RegExp(String.raw`\u001b\[[0-9;]*m`, 'g')

/** Pure: what went wrong, without boxes, colours, call logs or a stack, and with the next step where we know it. */
export function plainError(err: unknown): string {
  const raw = (err instanceof Error ? err.message : String(err)).replace(ANSI_RE, '')
  if (err instanceof Error && err.message === 'fetch failed') {
    // Node hides which address and why in the cause.
    const c = err.cause as { code?: string; hostname?: string; address?: string; port?: number } | undefined
    const where = c?.hostname ?? (c?.address ? `${c.address}${c.port ? `:${c.port}` : ''}` : 'the server')
    return `Could not reach ${where}${c?.code ? ` (${c.code})` : ''}. Check your internet connection, then run the same command again.`
  }
  const net = /net::(ERR_[A-Z_]+)(?: at (\S+))?/.exec(raw)
  if (net) {
    const at = net[2]
    if (/ERR_(CONNECTION_REFUSED|NAME_NOT_RESOLVED|ADDRESS_UNREACHABLE|INTERNET_DISCONNECTED)/.test(net[1]!) && at && URL.canParse(at)) return nothingAnswers(at)
    if (/ERR_CERT|ERR_SSL/.test(net[1]!)) return `The browser does not trust the certificate of ${at ?? 'this address'} (${net[1]}). For an app on this computer, use its http:// address.`
    if (net[1] === 'ERR_UNSAFE_PORT') return `Browsers refuse to open the port in ${at ?? 'this address'}. Start your app on another port, such as 3000 or 5173.`
  }
  if (/ProcessSingleton|existing browser session|user data directory is already in use|profile appears to be in use/i.test(raw)) {
    return 'That browser profile is open in another window. Close that window, then run the same command again.'
  }
  if (/distribution 'chrome' is not found/i.test(raw)) {
    return 'Google Chrome is not installed on this computer, and --profile-dir opens a Chrome profile. Install Chrome, or add `--channel chromium` for a profile Chromium made.'
  }
  if (/^browserType\.|^page\.|^browser\.|^browserContext\./.test(raw)) {
    const timeout = /Timeout (\d+)ms exceeded/.exec(raw)
    const to = /navigating to "([^"]+)"/.exec(raw)
    if (timeout && to) return `${to[1]} did not open within ${Math.round(Number(timeout[1]) / 1000)} seconds. Open it in your own browser to see whether it loads, then run the same command again.`
  }
  // Playwright adds a call log or a box under its first line.
  return raw.split(/\r?\n(?:Call log:|\s*[╔║]|\s+at )/)[0]!.trim()
}

const AGENT_CLI = {
  'cursor-agent': { name: 'The Cursor CLI', get: 'https://cursor.com/cli', signIn: 'cursor-agent login' },
  claude: { name: 'Claude Code', get: 'https://claude.com/claude-code', signIn: 'claude' },
} as const

/**
 * Pure: the sentence for an agent command that is not installed, else null. `code` is Node's own spawn
 * error (Linux, macOS); on Windows cmd.exe quotes the name it does not know, in whatever language
 * Windows speaks. Asking again cannot help, so callers stop at once.
 */
export function agentMissing(cmd: keyof typeof AGENT_CLI, said: string, code?: string): string | null {
  const cli = AGENT_CLI[cmd]
  const missing = code === 'ENOENT' || said.trimStart().startsWith(`'${cmd}'`) || new RegExp(`${cmd}: (command )?not found`).test(said)
  return missing ? `${cli.name} is not installed on this computer. Get it at ${cli.get}, then sign in with \`${cli.signIn}\`.` : null
}

/** Pure: what to add after an agent's own words when they mean "signed out", else nothing. */
export function agentSignIn(cmd: keyof typeof AGENT_CLI, said: string): string {
  const cli = AGENT_CLI[cmd]
  return /not logged in|not authenticated|authentication required|please run \/login|agent login/i.test(said) ? `. ${cli.name} is not signed in: run \`${cli.signIn}\`, sign in, then run the same command again.` : ''
}
