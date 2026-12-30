import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { Command } from 'commander'
import { requireConfig } from '../cli-shared.js'
import { loadConfig } from '../config.js'
import { printErrText } from '../print.js'

/** `mushi ux …` runs the `mushi-ux` bin of @mushi-mushi/ux (kept out of this CLI: it ships Playwright). MUSHI_UX_BIN = local build. */
// The tool starts in the version named here. scripts/sync-ux-pin.mjs writes it with each release, so do
// not raise it by hand: an unpublished version breaks every `mushi ux` run (MUSHI_UX_BIN runs a local
// build). ux.test.ts fails when it is not the workspace's ux.
/** The worker's captures and their browser install run it too. */
export const UX_PACKAGE = '@mushi-mushi/ux@0.8.2'

interface UxSpawn {
  cmd: string
  argv: string[]
  shell: boolean
}

function cmdQuote(arg: string): string {
  return /^[\w./:=@-]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '""')}"`
}

/**
 * Where npm's npx-cli.js sits next to the running Node: beside node.exe on
 * Windows, under <prefix>/lib/node_modules on Linux and macOS (CI found only
 * the Windows layout and fell back to a bare `npx`, 2026-10-07).
 */
const NPX_CLI_CANDIDATES: readonly string[] = [
  join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js'),
  join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js'),
]

/** How to start `mushi-ux`; the local worker (worker/fresh-eyes.ts) runs first-time user tests through it too. */
export function uxCommandLine(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  npxCli: string | readonly string[] = NPX_CLI_CANDIDATES,
  hasFile: (p: string) => boolean = existsSync,
): UxSpawn {
  const local = env.MUSHI_UX_BIN?.trim()
  // Absolute, because the worker starts it from uxFolder().
  if (local) return { cmd: process.execPath, argv: [isAbsolute(local) ? local : resolve(local), ...args], shell: false }
  const npxArgs = ['--yes', '--package', UX_PACKAGE, 'mushi-ux', ...args]
  const found = (typeof npxCli === 'string' ? [npxCli] : npxCli).find((p) => hasFile(p))
  if (found) return { cmd: process.execPath, argv: [found, ...npxArgs], shell: false }
  if (platform === 'win32') return { cmd: 'npx', argv: npxArgs.map(cmdQuote), shell: true }
  return { cmd: 'npx', argv: npxArgs, shell: false }
}

/** The tool starts in its own folder. */
export function uxFolder(home = homedir()): string {
  const dir = join(home, '.cache', 'mushi', 'ux')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
  for (const name of readdirSync(dir)) if (name !== 'package.json') rmSync(join(dir, name), { recursive: true, force: true })
  const manifest = join(dir, 'package.json')
  // Only when it differs: another mushi-ux may be starting from here.
  if (!existsSync(manifest) || readFileSync(manifest, 'utf8') !== '{}\n') writeFileSync(manifest, '{}\n')
  return dir
}

/**
 * @internal Exported for tests only. Pure: whether this `mushi ux` command gets the CLI login. 'required' stops without one
 * (`mushi login` says how); 'offered' passes it when there is one. `upload`, `scorecard` and
 * `clips` used to be told "not signed in" by a tool whose own advice was to run it through here.
 */
export function uxLogin(args: readonly string[]): 'required' | 'offered' | 'none' {
  if (args.some((a) => a === '--help' || a === '-h')) return 'none'
  const has = (flag: string) => args.some((a) => a === flag || a.startsWith(`${flag}=`))
  if (has('--sync') || has('--mint-account')) return 'required'
  if (args[0] === 'ui' || has('--file')) return 'offered'
  if (args[0] === 'upload') return 'offered'
  if (args[0] === 'clips') return has('--release') && !has('--no-upload') ? 'offered' : 'none'
  if (args[0] === 'scorecard') {
    const at = args.indexOf('--score-via')
    const via = at >= 0 ? args[at + 1] : args.find((a) => a.startsWith('--score-via='))?.split('=')[1]
    return via === undefined || via === 'server' ? 'offered' : 'none'
  }
  return 'none'
}

export function registerUxCommands(program: Command): void {
  program
    .command('ux')
    .description('Find what is wrong on the screens of your app, and let your coding agent repair them (runs on this computer, uses @mushi-mushi/ux)')
    .argument('[args...]', 'What to do: ui, audit, login and more; `mushi ux` alone lists them all')
    .allowUnknownOption()
    .helpOption(false)
    .addHelpText(
      'after',
      `
Examples:
  mushi ux                                      # everything it can do, with an example each
  mushi ux ui                                   # the studio: pick agent and pages, watch each repair
  mushi ux audit --url http://localhost:5173    # what is wrong with your running app; no AI, files nothing
  mushi ux models --agent cursor                # models your Cursor account can use
  mushi ux discover --url http://localhost:5173
  mushi ux run --dev "pnpm dev --port {port}" --agent claude-code
  mushi ux run --dev "pnpm dev --port {port}" --agent cursor --model <id from \`agent --list-models\`>
  mushi ux fresh-eyes --url https://your-app.com --goal "get my first report" --dry-run
                                                # a first-time visitor: time the path, file what stops them
  mushi ux --help`,
    )
    .action((args: string[]) => {
      const { cmd, argv, shell } = uxCommandLine(args)
      // How the person typed it, so the commands mushi-ux prints can be copied as they are.
      let env: NodeJS.ProcessEnv = { ...process.env, MUSHI_UX_TYPED_AS: process.env.npm_command === 'exec' ? 'npx mushi-mushi ux' : 'mushi ux' }
      // The CLI login rides in the child's env; mushi-ux strips MUSHI_* before any agent runs.
      const login = uxLogin(args)
      const config = login === 'required' ? requireConfig({ needsProject: true }) : login === 'offered' ? loadConfig() : null
      if (config?.apiKey && config.projectId) {
        env = { ...env, MUSHI_API_KEY: config.apiKey, MUSHI_PROJECT_ID: config.projectId, ...(config.endpoint ? { MUSHI_API_ENDPOINT: config.endpoint } : {}) }
      }
      const child = spawn(cmd, argv, { stdio: 'inherit', shell, env })
      child.on('error', (err) => {
        printErrText(`error: could not start mushi-ux (${err.message}). Install it with: npm i -g @mushi-mushi/ux\n`)
        process.exit(1)
      })
      // Ctrl+C reaches mushi-ux too, and it stops its agent and dev server first: wait for it
      // instead of handing the prompt back while it still prints.
      process.removeAllListeners('SIGINT')
      process.on('SIGINT', () => undefined)
      child.on('exit', (code, signal) => process.exit(code ?? (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1)))
    })
}
