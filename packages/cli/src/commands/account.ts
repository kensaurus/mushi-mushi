/**
 * FILE: packages/cli/src/commands/account.ts
 * PURPOSE: CLI account commands — init, login, whoami, ping, status, config, migrate.
 */

import type { Command } from 'commander';
import { CONFIG_PATH, keyServer, loadConfig, activeProfileName, updateSavedConfig, type CliConfig } from '../config.js';
import { syncKeychainAfterKeyChange } from '../keychain.js';
import { runInit } from '../init.js';
import { runLogin } from '../login.js';
import { runMigrate } from '../migrate.js';
import { FRAMEWORK_IDS, type FrameworkId } from '../detect.js';
import { assertEndpoint, CLOUD_API_ENDPOINT, sameOrigin } from '../endpoint.js';
import { apiCall, die, requireConfig, pad, probeEndpointHealth } from '../cli-shared.js';
import type { WhoamiData, StatsData, ActivationData } from '../cli-types.js';
import { envKeyOverrideLines } from '../env-key-override.js';
import { tryLoadKeyFromKeychain } from '../keychain.js';
import { printErrText, printLine } from '../print.js';

/** An SDK key gets no counts: it ships inside the app, so anyone could read them. @internal Exported for tests. */
export function reportsLine(d: Pick<WhoamiData, 'stats'>): string {
  return d.stats
    ? `${d.stats.total_reports} total · ${d.stats.open_reports} open`
    : 'not shown for this key; an agent key with mcp:read shows them'
}

export function registerAccountCommands(program: Command): void {
// ─── init ────────────────────────────────────────────────────────────────────
program
  .command('init')
  .description('Set up the Mushi Mushi SDK in this project (auto-detects framework)')
  .option('--project-id <id>', 'Skip the prompt — pass UUID from the Manage apps page')
  .option('--api-key <key>', 'Skip the prompt — pass the API key (CI only)')
  .option('--framework <id>', `Force a framework (${FRAMEWORK_IDS.join(', ')})`)
  .option('--skip-install', "Print the install command instead of running it")
  .option('-y, --yes', 'Take the defaults without asking: replaces Mushi Mushi settings already in your env file, and adds the snippet to a plain JavaScript app')
  .option('--cwd <path>', 'Run the wizard in a different directory')
  .option('--endpoint <url>', 'Override the Mushi API endpoint (self-hosted)')
  .option('--skip-test-report', 'Do not send a report at the end')
  .option('--audit', 'Audit an existing install (doctor checks) instead of running the wizard')
  .option('--dry-run', 'Print what the wizard would install and write, then stop (changes nothing)')
  .action(async (opts: {
    projectId?: string
    apiKey?: string
    framework?: FrameworkId
    skipInstall?: boolean
    yes?: boolean
    cwd?: string
    endpoint?: string
    skipTestReport?: boolean
    audit?: boolean
    dryRun?: boolean
  }) => {
    await runInit({
      projectId: opts.projectId,
      apiKey: opts.apiKey,
      framework: opts.framework,
      skipInstall: opts.skipInstall,
      yes: opts.yes,
      cwd: opts.cwd,
      endpoint: opts.endpoint,
      sendTestReport: opts.skipTestReport ? false : undefined,
      audit: opts.audit,
      dryRun: opts.dryRun,
    })
  })

// ─── migrate ─────────────────────────────────────────────────────────────────
program
  .command('migrate')
  .description('Suggest the most relevant Mushi Mushi migration guide based on your package.json')
  .option('--cwd <path>', 'Run from a different directory')
  .option('--json', 'Machine-readable JSON output')
  .action((opts: { cwd?: string; json?: boolean }) => {
    const { matches } = runMigrate({ cwd: opts.cwd, json: opts.json })
    if (matches.length === 0) process.exit(1)
  })

// ─── login ───────────────────────────────────────────────────────────────────
program
  .command('login')
  .description('Authenticate the CLI via browser (zero copy-paste), or pass --api-key to skip')
  .option('--api-key <key>', 'API key (mushi_...) — non-interactive / CI path')
  .option('--endpoint <url>', 'Override the Mushi API endpoint (self-hosted)')
  .option('--project-id <id>', 'Project UUID — skip the project picker')
  .option('--no-browser', 'Print the verification URL instead of opening the browser')
  .option(
    '--upgrade-scope',
    'Re-authenticate and mint a new key with report:write + mcp:read + mcp:write scopes. ' +
    'Use this to upgrade an existing ingest-only key so MCP and admin commands ' +
    '(including writes like `npx mushi-mushi billing cap`) work.',
  )
  .addHelpText('after', `
Examples:
  npx mushi-mushi login                              # browser-guided (recommended)
  npx mushi-mushi login --api-key mushi_xxx         # non-interactive / CI
  npx mushi-mushi login --api-key mushi_xxx --project-id <uuid>
  npx mushi-mushi login --upgrade-scope             # re-auth to add mcp:read + mcp:write to your key`)
  .action(async (opts: { apiKey?: string; endpoint?: string; projectId?: string; browser?: boolean; upgradeScope?: boolean }) => {
    await runLogin(opts)
  })

// ─── whoami ──────────────────────────────────────────────────────────────────
program
  .command('whoami')
  .description('Verify API key and display project info')
  .option('--json', 'Machine-readable JSON output')
  .addHelpText('after', `
Verifies that MUSHI_API_KEY is valid and shows which project it belongs to.
Useful after 'npx mushi-mushi login' to confirm credentials are correct.`)
  .action(async (opts: { json?: boolean }) => {
    const config = requireConfig()
    const result = await apiCall<WhoamiData>('/v1/sync/whoami', config)
    if (!result.ok) die(result)
    if (opts.json) {
      console.log(JSON.stringify(result.data, null, 2))
    } else {
      const d = result.data
      printLine(`✓ Authenticated`)
      printLine(`  Project:  ${d.project_name} (${d.project_id})`)
      printLine(`  Endpoint: ${config.endpoint}`)
      printLine(`  Reports:  ${reportsLine(d)}`)
      if (d.scopes) {
        printLine(`  Scopes:   ${d.scopes.length > 0 ? d.scopes.join(', ') : 'none'}`)
        if (!d.scopes.includes('mcp:read') && !d.scopes.includes('mcp:write')) {
          printLine('  ⚠ This is an SDK key: it can send reports but not read them. The CLI and MCP need mcp:read.')
          printLine('    Mint one on the Editor agents page of the console, or run `npx mushi-mushi login`.')
        }
      }
      for (const line of envKeyOverrideLines(process.env, tryLoadKeyFromKeychain(activeProfileName(), config.endpoint) ?? undefined)) printLine(`  ${line}`)
    }
  })

// ─── ping ─────────────────────────────────────────────────────────────────────
program
  .command('ping')
  .description('Check connectivity to the Mushi backend')
  .option('--json', 'Machine-readable JSON output')
  .action(async (opts: { json?: boolean }) => {
    const config = requireConfig()
    const t0 = Date.now()
    let healthy = false
    try {
      const probe = await probeEndpointHealth(config.endpoint)
      healthy = probe.ok
      if (opts.json) {
        console.log(JSON.stringify({ ok: probe.ok, status: probe.status, latency_ms: probe.latencyMs }))
      } else {
        printLine(`${probe.ok ? 'OK' : 'FAIL'} — ${probe.status} (${probe.latencyMs}ms) ${config.endpoint}`)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (opts.json) {
        console.log(JSON.stringify({ ok: false, error: msg, latency_ms: Date.now() - t0 }))
      } else {
        printErrText(`FAIL Unreachable: ${config.endpoint} (${msg})\n`)
        printErrText('  → fix: check your connection. If this address is not your server: npx mushi-mushi config endpoint <url>\n')
      }
      process.exit(1)
    }
    if (!healthy) process.exit(1)
  })

// ─── status ──────────────────────────────────────────────────────────────────
program
  .command('status')
  .description('Show project stats: report counts by severity and status')
  .option('--json', 'Machine-readable JSON output')
  .action(async (opts: { json?: boolean }) => {
    const config = requireConfig()
    const result = await apiCall<StatsData>('/v1/sync/stats', config)
    if (!result.ok) die(result)
    if (opts.json) {
      console.log(JSON.stringify(result.data, null, 2))
      return
    }
    const d = result.data
    printLine(`Project: ${d.project_name}`)
    printLine('')
    printLine('Reports by status:')
    for (const [status, count] of Object.entries(d.by_status)) {
      printLine(`  ${pad(status, 14)} ${count}`)
    }
    printLine('')
    printLine('Reports by severity:')
    for (const [severity, count] of Object.entries(d.by_severity)) {
      printLine(`  ${pad(severity, 14)} ${count}`)
    }
    printLine('')
    printLine(`Fixes:   ${d.fixes_count} total · ${d.fixes_merged} merged`)
    printLine(`Lessons: ${d.lessons_count} active rules`)
    printLine(await formatActivationLine(config))
  })

// ─── config ──────────────────────────────────────────────────────────────────
program
  .command('config')
  .description(`View or update CLI config (stored in ${CONFIG_PATH})`)
  .argument('[key]', 'Config key to set: apiKey | endpoint | projectId')
  .argument('[value]', 'New value')
  .addHelpText('after', `
Keys:
  apiKey     — Mushi API key (mushi_...)
  endpoint   — Supabase edge function URL
  projectId  — Project UUID

Examples:
  npx mushi-mushi config                        # show all config
  npx mushi-mushi config apiKey mushi_xxx       # set API key
  npx mushi-mushi config endpoint https://...   # set endpoint
  npx mushi-mushi config projectId <uuid>       # set project`)
  .action((key: string | undefined, value: string | undefined) => {
    const config = loadConfig()
    const ALLOWED_KEYS = new Set(['apiKey', 'endpoint', 'projectId', 'consoleUrl'])
    if (key && value) {
      if (!ALLOWED_KEYS.has(key)) {
        printErrText(`error: unknown config key "${key}". Allowed: ${[...ALLOWED_KEYS].join(', ')}\n`)
        process.exit(2)
      }
      const safeValue = key === 'endpoint' ? assertEndpoint(value) : value
      // A key typed here is for the server this config names, also when it is the key already saved for another one.
      updateSavedConfig(key === 'apiKey' ? { apiKey: safeValue, apiKeyEndpoint: config.endpoint ?? CLOUD_API_ENDPOINT } : { [key]: safeValue })
      // A key set here must reach the keychain too, or the stored one wins.
      if (key === 'apiKey') syncKeychainAfterKeyChange(safeValue, activeProfileName(), config.endpoint ?? CLOUD_API_ENDPOINT)
      printLine(`✓ Set ${key}`)
      if (key === 'endpoint' && config.apiKey && !sameOrigin(safeValue, keyServer(config))) {
        printLine(`  Your saved key is for ${keyServer(config)} and is not sent to this server.`)
        printLine(`  Sign in there: npx mushi-mushi login --endpoint ${safeValue}   or save its key: npx mushi-mushi config apiKey <key>`)
      }
    } else {
      // Never print the full API key value to the terminal
      const safe = {
        ...config,
        apiKey: config.apiKey ? `${config.apiKey.slice(0, 10)}…` : undefined,
        sdkKey:
          typeof config.sdkKey?.key === 'string'
            ? { ...config.sdkKey, key: `${config.sdkKey.key.slice(0, 10)}…` }
            : undefined,
      }
      console.log(JSON.stringify(safe, null, 2))
    }
  })

}

/**
 * `Activation: <ingest|dispatch|loop> · first report <date|none yet>` for
 * `mushi status`. Reads GET /v1/admin/activation (adminOrApiKey, mcp:read).
 * Ingest-only keys lack that scope, so a 401/403 degrades to a hint instead
 * of failing the whole status command.
 */
async function formatActivationLine(config: CliConfig): Promise<string> {
  const qs = config.projectId ? `?project_id=${encodeURIComponent(config.projectId)}` : ''
  const result = await apiCall<ActivationData>(`/v1/admin/activation${qs}`, config)
  if (!result.ok) {
    const code = result.error.code.toUpperCase()
    const status = result.httpStatus ?? 0
    if (status === 401 || status === 403 || /SCOPE|UNAUTHORIZED|FORBIDDEN|TOKEN/.test(code)) {
      return 'Activation: (needs mcp:read — run `npx mushi-mushi login --upgrade-scope`)'
    }
    return `Activation: unavailable (${result.error.code})`
  }
  const d = result.data
  const stats = d.stats ?? {}
  const firstAt = stats.first_report_at ?? stats.firstReportAt ?? null
  const reportCount = typeof stats.reportCount === 'number' ? stats.reportCount : 0
  const firstReport = firstAt
    ? String(firstAt).slice(0, 10)
    : reportCount > 0
      ? 'received'
      : 'none yet'
  return `Activation: ${d.phase ?? 'ingest'} · first report ${firstReport}`
}
