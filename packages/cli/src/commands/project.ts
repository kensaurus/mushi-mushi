/**
 * FILE: packages/cli/src/commands/project.ts
 * PURPOSE: `mushi project create` — browser sign-in, then `persistProjectCreate`
 *          (CLI config, `.env.local`, and `.cursor/mcp.json`).
 */

import type { Command } from 'commander';
import { ensureClientId, loadConfig, activeProfileName, saveConfig } from '../config.js';
import { resolveConsoleUrl, openInBrowser } from '../console-url.js';
import { firstEndpoint, resolveCloudEndpoint } from '../endpoint.js';
import {
  createProject,
  listProjects,
  mintProjectKey,
  startDeviceAuth,
  waitForCliToken,
} from '../device-auth.js';
import { isUnreachable } from '../errors.js';
import { printAuthBanner, printAuthApproved, printAuthFailed } from '../auth-ui.js';
import { writeProjectBootstrapFiles, type ProjectBootstrapFilesResult } from '../project-bootstrap.js';
import { mintWizardKeys, planCliConfigUpdate, type WizardMintResult, type WizardMintTarget } from '../init.js';
import { trySaveKeyToKeychain } from '../keychain.js';
import { printErrText, printLine } from '../print.js';

/**
 * Write the CLI config, `.env.local`, and Cursor MCP entry after a project is
 * chosen. The app's file gets only the send-only SDK key; the key that can
 * read reports (`cliKey`) goes into the person's own CLI config, where the
 * MCP server reads it.
 * @internal Called by `mushi project create` and its unit tests. Not a package export.
 */
export async function persistProjectCreate(opts: {
  cwd?: string
  configPath?: string
  endpoint: string
  projectId: string
  sdkKey: string
  cliKey?: string
  consoleUrl: string
}): Promise<ProjectBootstrapFilesResult> {
  const { projectId, sdkKey, cliKey, endpoint } = opts
  const existing = loadConfig(opts.configPath, { endpoint })
  const next = planCliConfigUpdate(existing, { projectId, sdkKey, cliKey }, endpoint)
  saveConfig({ ...next, apiKeyEndpoint: endpoint, consoleUrl: opts.consoleUrl }, opts.configPath)
  // The keychain wins over the file on read: a new key has to land there too.
  if (next.apiKey && next.apiKey !== existing.apiKey) trySaveKeyToKeychain(next.apiKey, activeProfileName(opts.configPath), endpoint)
  return writeProjectBootstrapFiles({ cwd: opts.cwd, endpoint, projectId, sdkKey })
}

export function registerProjectCommands(program: Command): void {
// ─── project ──────────────────────────────────────────────────────────────────
const project = program.command('project').description('Project management')

project
  .command('create')
  .description('Create or select a Mushi project via browser sign-in, then write config files')
  .option('--name <name>', 'Project name for a new project (skips the prompt)')
  .option('--no-browser', 'Print the verification URL instead of opening the browser')
  .option('--endpoint <url>', 'Override API endpoint (self-hosted)')
  .addHelpText('after', `
Signs you in through the browser (no copy-paste), creates or selects a project,
and makes two keys:
  a send-only SDK key (report:write) for your app, in .env.local
  a key that can also read reports, for this CLI and your editor, in your own CLI config

It writes these files to the current directory:
  .env.local            — MUSHI_API_KEY (send-only), MUSHI_PROJECT_ID, MUSHI_API_ENDPOINT
  .cursor/mcp.json      — pre-filled mcpServers.mushi block for Cursor (no key in it)

Typical first-time flow:
  npx mushi-mushi project create
  # Browser opens → click Approve → pick or create a project
  # CLI writes .env.local and .cursor/mcp.json
  # npx mushi-mushi whoami to confirm`)
  .action(async (opts: { name?: string; browser?: boolean; endpoint?: string }) => {
    // Honor a previously-saved self-hosted endpoint (`mushi config endpoint …`)
    // so existing users aren't silently redirected to Mushi Cloud. Precedence:
    // --endpoint flag → MUSHI_API_ENDPOINT env → saved config → cloud default.
    const savedConfig = loadConfig()
    const endpoint = resolveCloudEndpoint(
      firstEndpoint(opts.endpoint, process.env.MUSHI_API_ENDPOINT, savedConfig.endpoint),
    )
    const consoleBase = await resolveConsoleUrl()

    printLine('')
    printLine('  Mushi project create')
    printLine('  ─────────────────────')
    printLine('')

    // ── Step 1: browser device-auth ──────────────────────────────────────────
    let session: Awaited<ReturnType<typeof startDeviceAuth>>
    try {
      session = await startDeviceAuth(endpoint, ensureClientId())
    } catch (err) {
      if (isUnreachable(err)) {
        printErrText(`\nerror: ${err.message}\n`)
        process.exit(1)
      }
      printErrText(`\nerror: Could not start browser sign-in: ${err instanceof Error ? err.message : String(err)}\n`)
      printErrText('  Fallback: npx mushi-mushi login --api-key <key> --project-id <uuid>\n')
      process.exit(1)
    }

    if (opts.browser !== false) {
      try { await openInBrowser(session.verification_uri) } catch { /* best-effort — URL shown in banner */ }
    }
    printAuthBanner(session.user_code, session.verification_uri)

    let cliToken: string
    try {
      cliToken = await waitForCliToken(endpoint, session)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes('denied')) printAuthFailed('denied')
      else if (msg.includes('timed out') || msg.includes('expired')) printAuthFailed('timeout')
      else printAuthFailed('error', msg)
      process.exit(1)
    }
    printAuthApproved()

    // ── Step 2: pick or create a project ─────────────────────────────────────
    const projectsList = await listProjects(endpoint, cliToken)

    const { lineReader } = await import('../prompts.js')
    const rl = lineReader()
    const ask = rl.ask

    let target: WizardMintTarget | undefined

    if (!opts.name && projectsList.length > 0) {
      printLine('')
      printLine('  Your projects:')
      projectsList.forEach((pr, i) => {
        printLine(`    ${i + 1}. ${pr.name} (${pr.id})`)
      })
      printLine(`    ${projectsList.length + 1}. Create a new project`)
      printLine('')
      const choice = await ask(`  Pick a project [1-${projectsList.length + 1}]: `)
      const num = parseInt(choice, 10)
      if (num >= 1 && num <= projectsList.length) {
        target = { kind: 'existing', projectId: projectsList[num - 1]!.id }
      }
    }

    if (!target) {
      const newName = opts.name?.trim() || (await ask('  Project name: '))
      if (!newName) {
        rl.close()
        printErrText('\nerror: Project name is required.\n')
        process.exit(2)
      }
      target = { kind: 'new', name: newName }
    }
    rl.close()

    // ── Step 3: create the project if it is new, and mint its two keys ────────
    let minted: WizardMintResult
    try {
      minted = await mintWizardKeys({ createProject, mintProjectKey }, { endpoint, cliToken, target, withCliKey: true })
    } catch (err) {
      const what = target.kind === 'new' ? 'Could not create project' : 'Could not make an SDK key for the project'
      printErrText(`\nerror: ${what}: ${err instanceof Error ? err.message : String(err)}\n`)
      process.exit(1)
    }
    if (minted.createdName) printLine(`  ✓ Created project "${minted.createdName}"`)
    if (minted.cliKeyError) {
      printLine(`  WARN  The key for your editor and this CLI could not be made (${minted.cliKeyError}). Run: npx mushi-mushi login --project-id ${minted.projectId}`)
    }

    // ── Step 4: persist config + write project files ─────────────────────────
    const { envUpdated, mcpUpdated, envIgnored } = await persistProjectCreate({
      endpoint,
      projectId: minted.projectId,
      sdkKey: minted.sdkKey,
      cliKey: minted.cliKey,
      consoleUrl: consoleBase,
    })
    printLine(`\n  OK  ${envUpdated ? 'Updated' : 'Created'} .env.local`)
    printLine(`  OK  ${mcpUpdated ? 'Updated' : 'Created'} .cursor/mcp.json`)
    if (!envIgnored) printLine('  WARN  git does not ignore .env.local here. Add .env.local to .gitignore before you commit.')

    printLine('')
    printLine('  Done! Restart Cursor and ask: "list mushi tools"')
    printLine('  Run `npx mushi-mushi whoami` to verify the connection.')
    printLine('')
  })

}
