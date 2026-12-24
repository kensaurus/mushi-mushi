/**
 * FILE: apps/admin/src/lib/cliSetupCommands.ts
 * PURPOSE: Pure helpers for CLI copy blocks shown in Connect + post-create panels.
 *
 * NOTES:
 * - `mushi connect` writes .env.local + Cursor MCP by default; `--write-env`
 *   and `--wire-ide` are explicit aliases for copy-paste clarity.
 * - The endpoint is required: callers pass `RESOLVED_EXTERNAL_API_URL`, the API
 *   this console talks to. A Mushi Cloud default sent self-hosted operators'
 *   apps to the cloud (QA bug 142).
 * - Every other command the console shows goes through `cliCommand`.
 */

import { ownServerAddress } from './ownServer'

/** The CLI's commands that declare `--endpoint`; cliEndpoint.test.ts compares it with the CLI. The others use the
 *  server you signed in to and stop with "unknown option" when they get one.
 *  @internal Exported for tests. */
export const TAKES_ENDPOINT: ReadonlySet<string> = new Set([
  'init', 'login', 'setup', 'connect', 'fix', 'project create', 'selfhost up', 'selfhost doctor', 'sourcemaps upload', 'worker install',
])

/** `command` as somebody should run it: on your own server it names that server. */
export function cliCommand(command: string, endpoint?: string): string {
  const own = ownServerAddress(endpoint)
  if (!own || command.includes('--endpoint')) return command
  const [, bin, first = '', second = ''] = /^(npx mushi-mushi|npx @mushi-mushi\/cli\S*|mushi)(?: ([a-z][\w-]*))?(?: ([a-z][\w-]*))?/.exec(command) ?? []
  // `npx mushi-mushi` with no command is the setup wizard, which takes it too.
  const takes = (bin === 'npx mushi-mushi' && !first) || TAKES_ENDPOINT.has(first) || TAKES_ENDPOINT.has(`${first} ${second}`)
  return takes ? `${command} --endpoint ${own}` : command
}

export function buildMushiInitCommand(projectId: string, apiKey?: string | null): string {
  return cliCommand(`mushi init --project-id ${projectId}${apiKey ? ` --api-key ${apiKey}` : ''}`)
}

export function buildMushiConnectCommand(projectId: string, endpoint: string): string {
  return (
    `MUSHI_API_KEY=YOUR_SDK_KEY mushi connect --project-id ${projectId} ` +
    `--endpoint ${endpoint} --write-env --wire-ide --wait`
  )
}

/**
 * `mushi doctor` runs both tracks; each command below skips the other one.
 * The CLI declares only `--no-server` / `--no-ingest` (commander), so the
 * `--ingest` / `--server` forms the console used to copy exit with
 * "unknown option" (QA bug 122).
 */
export const DOCTOR_INGEST_ONLY = 'mushi doctor --no-server'
export const DOCTOR_DISPATCH_ONLY = 'mushi doctor --no-ingest'
