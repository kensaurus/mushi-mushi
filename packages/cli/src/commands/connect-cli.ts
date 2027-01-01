import type { Command } from 'commander';
import { loadConfig } from '../config.js';
import { CLOUD_API_ENDPOINT } from '../endpoint.js';
import { runConnect } from '../connect.js';
import { printErrLine, printLine } from '../print.js';

export function registerConnectCommand(program: Command): void {
  program
    .command('connect')
    .description('Save credentials, merge env vars, wire Cursor MCP, optionally wait for SDK heartbeat')
    .option('--api-key <key>', 'Mushi API key (mushi_…) saved to the CLI config — or set MUSHI_API_KEY to keep it out of shell history. Default: the key `npx mushi-mushi` or `npx mushi-mushi login` saved')
    .option(
      '--sdk-key <key>',
      'Ingest-only (report:write) key for the SDK env vars — or set MUSHI_SDK_KEY. Default: the key saved for this project, else --api-key if it is ingest-only',
    )
    .option('--project-id <id>', 'Project UUID. Default: the project you signed in to')
    .option('--endpoint <url>', 'Your server, when you host it yourself. Default: the one you signed in to, else Mushi Mushi Cloud')
    .option('--cwd <path>', 'Target repo')
    .option('--write-env', 'Force-write SDK env vars to .env.local, or .env for a Node server (default; overrides --no-env)')
    .option('--wire-ide', 'Force-wire Cursor MCP into .cursor/mcp.json (default; overrides --no-ide)')
    .option('--no-env', 'Skip writing .env.local')
    .option('--no-ide', 'Skip writing .cursor/mcp.json')
    .option('--wait', 'Poll ingest-setup until SDK heartbeat lands')
    .option('--wait-timeout <sec>', 'Max seconds for --wait', '120')
    .option('--json', 'Machine-readable output')
    .addHelpText('after', `
Examples:
  npx mushi-mushi connect --wait                # after npx mushi-mushi: everything else is saved
  MUSHI_API_KEY=mushi_xxx npx mushi-mushi connect --project-id <uuid> --endpoint https://<ref>.supabase.co/functions/v1/api --wait
  npx mushi-mushi connect --api-key mushi_xxx --project-id <uuid> --endpoint <url> --no-ide
  MUSHI_API_KEY=mushi_cli MUSHI_SDK_KEY=mushi_ingest npx mushi-mushi connect --project-id <uuid> --endpoint <url>

SDK env vars (VITE_ / NEXT_PUBLIC_ / EXPO_PUBLIC_ …) ship inside your app bundle,
so connect only writes a key the backend confirms is ingest-only (report:write).
A key that can read reports is refused for .env.local; it still works for the CLI and MCP.`)
    .action(async (opts: {
      apiKey?: string
      sdkKey?: string
      projectId?: string
      endpoint?: string
      cwd?: string
      env?: boolean
      ide?: boolean
      writeEnv?: boolean
      wireIde?: boolean
      wait?: boolean
      waitTimeout: string
      json?: boolean
    }) => {
      const saved = loadConfig(undefined, { endpoint: opts.endpoint })
      // The setup wizard and `mushi login` already saved a key: use it, so the
      // command the wizard prints works as it is.
      const apiKey = process.env.MUSHI_API_KEY ?? opts.apiKey ?? saved.apiKey
      if (!apiKey) {
        printErrLine('No API key found. Run `npx mushi-mushi` or `npx mushi-mushi login` first, or set MUSHI_API_KEY (recommended) or pass --api-key <key>.')
        process.exit(1)
      }
      const projectId = opts.projectId ?? saved.projectId
      if (!projectId) {
        printErrLine('No project saved yet. Run `npx mushi-mushi login` first (it lets you pick one), or pass --project-id <uuid>.')
        process.exit(2)
      }
      const result = await runConnect({
        apiKey,
        sdkKey: process.env.MUSHI_SDK_KEY?.trim() || opts.sdkKey,
        projectId,
        endpoint: opts.endpoint ?? saved.endpoint ?? CLOUD_API_ENDPOINT,
        cwd: opts.cwd,
        writeEnv: opts.writeEnv === true ? true : opts.env !== false,
        wireIde: opts.wireIde === true ? true : opts.ide !== false,
        wait: opts.wait,
        waitTimeoutSec: parseInt(opts.waitTimeout, 10) || 120,
        json: opts.json,
      }, saved)
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2))
      } else {
        for (const line of result.messages) printLine(line)
      }
      if (!result.ok) process.exit(1)
    })
}
