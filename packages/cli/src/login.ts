/**
 * Shared browser / API-key login flow for `mushi login` and first-run `mushi setup`.
 */
import { ensureClientId, loadConfig, saveConfig, activeProfileName } from './config.js'
import { trySaveKeyToKeychain } from './keychain.js'
import {
  apiKeyHint,
  cliSetupDeepLink,
  openInBrowser,
  resolveConsoleUrl,
} from './console-url.js'
import { apiCall } from './cli-shared.js'
import {
  createProject,
  listProjects,
  mintProjectKey,
  pollDeviceToken,
  startDeviceAuth,
} from './device-auth.js'
import { printAuthApproved, printAuthBanner, printAuthFailed } from './auth-ui.js'
import { CLI_KEY_SCOPES, FULL_CLI_KEY_SCOPES } from './key-scopes.js'
import { isUnreachable } from './errors.js'
import { envKeyOverrideLines } from './env-key-override.js'
import { printErrLine, printErrText, printLine } from './print.js'

export type RunLoginOptions = {
  apiKey?: string
  endpoint?: string
  projectId?: string
  browser?: boolean
  upgradeScope?: boolean
  /** Skip default next-step hints — use when login is a step inside another command (e.g. setup). */
  suppressPostLoginBanner?: boolean
  /** Without a terminal, stop and ask for --project-id instead of making a new project (`mushi setup`). */
  neverCreateUnasked?: boolean
}

/** @internal Exported for tests only. */
export function getPostLoginBannerMessage(opts: RunLoginOptions): string | null {
  if (opts.suppressPostLoginBanner) return null
  if (opts.upgradeScope) {
    return "  Key upgraded! Re-run 'npx mushi-mushi setup' to update your IDE's MCP config, then restart the IDE."
  }
  return "  Run 'npx mushi-mushi init' to set up the SDK in this project."
}

function printPostLoginBanner(opts: RunLoginOptions): void {
  const message = getPostLoginBannerMessage(opts)
  if (message) printLine(message)
}

/** @internal Exported for tests only. */
export type PollUntilApprovedResult =
  | { status: 'approved'; cliToken: string }
  | { status: 'denied' }
  | { status: 'timeout' }
  | { status: 'error'; message?: string }

/** @internal Exported for tests only. */
export interface PollUntilApprovedDeps {
  poll: typeof pollDeviceToken
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

/** Give up after this many back-to-back retryable poll errors. */
const MAX_CONSECUTIVE_ERRORS = 5

/**
 * RFC 8628 device-token poll loop, extracted from runLogin so it can be
 * tested without a TTY or process.exit. Honors the server's `slow_down`
 * back-off (previously ignored) and treats up to MAX_CONSECUTIVE_ERRORS
 * transient failures as retryable.
 * @internal Exported for tests only.
 */
export async function pollUntilApproved(
  endpoint: string,
  deviceData: { device_code: string; interval?: number; expires_in?: number },
  deps: PollUntilApprovedDeps,
): Promise<PollUntilApprovedResult> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = deps.now ?? Date.now
  let pollIntervalMs = (deviceData.interval ?? 5) * 1000
  const deadline = now() + (deviceData.expires_in ?? 600) * 1000
  let consecutiveErrors = 0
  let firstPoll = true

  while (now() < deadline) {
    if (!firstPoll) {
      await sleep(pollIntervalMs)
    }
    firstPoll = false
    const outcome = await deps.poll(endpoint, deviceData.device_code)
    switch (outcome.status) {
      case 'approved':
        return { status: 'approved', cliToken: outcome.cliToken }
      case 'pending':
        consecutiveErrors = 0
        continue
      case 'slow_down':
        consecutiveErrors = 0
        pollIntervalMs = Math.max(pollIntervalMs, outcome.retryAfterMs)
        continue
      case 'error':
        if (outcome.retryable) {
          consecutiveErrors += 1
          if (consecutiveErrors < MAX_CONSECUTIVE_ERRORS) continue
        }
        return { status: 'error', message: outcome.message }
      case 'denied':
        return { status: 'denied' }
      case 'expired':
        return { status: 'timeout' }
    }
  }

  return { status: 'timeout' }
}

/** @internal Exported for tests only. */
export type ProjectChoice =
  | { kind: 'picked'; id: string; name: string }
  | { kind: 'create'; name: string }
  | { kind: 'empty_name' }

/**
 * Project-picker prompt flow, extracted from runLogin so choice handling
 * (numeric pick, out-of-range → create-new, empty name) is unit-testable.
 * Out-of-range or non-numeric input intentionally falls through to the
 * create-a-new-project prompt, matching the original inline behavior.
 * @internal Exported for tests only.
 */
export async function resolveProjectChoice(
  projectsList: Array<{ id: string; name: string }>,
  ask: (q: string) => Promise<string>,
): Promise<ProjectChoice> {
  if (projectsList.length > 0) {
    printLine('')
    printLine('  Your projects:')
    projectsList.forEach((p, i) => {
      printLine(`    ${i + 1}. ${p.name} (${p.id})`)
    })
    printLine(`    ${projectsList.length + 1}. Create a new project`)
    printLine('')

    const choice = await ask(`  Pick a project [1-${projectsList.length + 1}]: `)
    const num = parseInt(choice, 10)

    if (num >= 1 && num <= projectsList.length) {
      const picked = projectsList[num - 1]
      return { kind: 'picked', id: picked.id, name: picked.name }
    }
  }

  printLine('')
  printLine('  This makes a new project. Press Ctrl+C to stop.')
  const newName = (await ask('  Project name: ')).trim()
  if (!newName) return { kind: 'empty_name' }
  return { kind: 'create', name: newName }
}

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

/**
 * Name for a project created without a prompt: the package.json name (scope
 * stripped), else the folder name.
 */
export function defaultProjectName(packageName: string | undefined, cwd: string): string {
  const fromPkg = packageName?.replace(/^@[^/]+\//, '').trim()
  if (fromPkg) return fromPkg
  // Split, then drop empty segments (a trailing separator). An anchored
  // /[\\/]+$/ backtracks quadratically on a long run of separators.
  const parts = cwd.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || 'my-app'
}

export type NonInteractiveProjectChoice =
  | { kind: 'existing'; id: string; name: string }
  | { kind: 'new'; name: string }
  | { kind: 'ask' }

/**
 * Project pick for a terminal that cannot prompt (an AI agent's shell, CI).
 * Reuse the project whose name matches this app; otherwise create one named
 * after it. Never falls back to "the first project": a non-interactive run
 * must not silently wire an app to an unrelated project's reports.
 *
 * Outside an app folder (no package.json, no .git) an account that already
 * has projects gets `ask` instead: a login run from the home folder created a
 * stray project named after the user (2026-11-20).
 */
export function chooseProjectNonInteractive(
  projects: ReadonlyArray<{ id: string; name: string; slug?: string }>,
  preferredName: string,
  appFolder = true,
): NonInteractiveProjectChoice {
  const wanted = slugify(preferredName)
  const match = projects.find((p) => slugify(p.name) === wanted || (p.slug !== undefined && slugify(p.slug) === wanted))
  if (match) return { kind: 'existing', id: match.id, name: match.name }
  if (!appFolder && projects.length > 0) return { kind: 'ask' }
  return { kind: 'new', name: preferredName }
}

export async function runLogin(opts: RunLoginOptions = {}): Promise<void> {
  const { CLOUD_API_ENDPOINT, resolveCloudEndpoint } = await import('./endpoint.js')
  // A saved endpoint (self-host: `mushi selfhost up` writes it) wins over Cloud when no
  // --endpoint is given; before 2026-11-18 login always went to Cloud.
  const saved = loadConfig().endpoint
  const endpoint = opts.endpoint ? resolveCloudEndpoint(opts.endpoint) : saved ? resolveCloudEndpoint(saved) : CLOUD_API_ENDPOINT
  const consoleBase = await resolveConsoleUrl()

  let apiKey = opts.apiKey
  let projectId = opts.projectId

  // ── Non-interactive / CI path ──────────────────────────────────────────
  if (apiKey) {
    const config = loadConfig()
    config.apiKey = apiKey
    config.endpoint = endpoint
    config.apiKeyEndpoint = endpoint
    if (projectId) config.projectId = projectId
    config.consoleUrl = consoleBase
    saveConfig(config)

    printLine('')
    printLine('  ✓ Credentials saved.')

    const verifyResult = await apiCall<{
      project_name: string
      project_id: string
      stats: Record<string, unknown>
    }>('/v1/sync/whoami', { apiKey, endpoint, projectId })

    // This route answers keys for one app only; it refuses a working account key by this name.
    if (!verifyResult.ok && verifyResult.error?.code === 'ORG_KEY_NOT_ALLOWED') {
      printLine('  ✓ Account key: it opens every app it was made for.')
      printLine(`  ✓ Endpoint: ${endpoint}`)
      return
    }
    if (!verifyResult.ok) {
      printErrLine(`  ⚠  Key saved, but verification failed: ${verifyResult.error?.message ?? 'unknown error'}`)
      printErrLine(`     Check your key at: ${cliSetupDeepLink(consoleBase)}`)
      return
    }
    const d = verifyResult.data
    if (d.project_name) {
      if (!projectId && d.project_id) {
        config.projectId = d.project_id
        saveConfig(config)
      }
      printLine(`  ✓ Project: ${d.project_name} (${d.project_id})`)
    }
    printLine(`  ✓ Endpoint: ${endpoint}`)
    printLine('')
    if (!opts.suppressPostLoginBanner) {
      printLine("  Run 'npx mushi-mushi whoami' to verify · 'npx mushi-mushi init' to set up the SDK")
    }
    return
  }

  // ── Browser device-auth path (RFC 8628) ────────────────────────────────
  if (!opts.suppressPostLoginBanner) {
    printLine('')
  }
  if (opts.upgradeScope) {
    printLine('  Mushi login — scope upgrade')
    printLine('  ───────────────────────────')
    printLine('  Re-authenticating to mint a new key with report:write + mcp:read + mcp:write scopes.')
    printLine('  This lets the CLI admin commands (including writes) and MCP server both work with a single key.')
    printLine('')
  } else if (!opts.suppressPostLoginBanner) {
    printLine('  Mushi login')
    printLine('  ───────────')
  }

  let deviceData: Awaited<ReturnType<typeof startDeviceAuth>>
  try {
    deviceData = await startDeviceAuth(endpoint, ensureClientId(), projectId)
  } catch (err) {
    if (isUnreachable(err)) {
      printErrText(`\nerror: ${err.message}\n`)
      process.exit(1)
    }
    printErrText(`\nerror: Could not start login session: ${err instanceof Error ? err.message : String(err)}\n`)
    printErrText(`  Fallback: npx mushi-mushi login --api-key <key> --project-id <uuid>\n`)
    process.exit(1)
  }

  const verifyUrl = deviceData.verification_uri
  if (opts.browser !== false) {
    try {
      await openInBrowser(verifyUrl)
    } catch {
      /* best-effort — URL is shown in banner */
    }
  }
  printAuthBanner(deviceData.user_code, verifyUrl, opts.browser !== false)

  const pollResult = await pollUntilApproved(endpoint, deviceData, {
    poll: pollDeviceToken,
  })

  if (pollResult.status !== 'approved') {
    if (pollResult.status === 'denied') printAuthFailed('denied')
    else if (pollResult.status === 'error') printAuthFailed('error', pollResult.message)
    else printAuthFailed('timeout')
    process.exit(1)
  }
  const cliToken = pollResult.cliToken

  printAuthApproved()

  const projectsList = await listProjects(endpoint, cliToken)

  let chosenProjectId = projectId
  let chosenProjectName: string | undefined

  // Least-privilege default: the everyday key covers CLI ingest + MCP read
  // tools. mcp:write (billing cap, pipeline start, fix merge — the
  // money-moving admin surface) is an explicit opt-in via --upgrade-scope,
  // so a leaked mcp.json can't merge fixes or change billing.
  // Applies to BOTH the create-project auto-mint and the select-project
  // mint below, so the post-login scope output is always accurate.
  // This key only ever lands in the private CLI config + keychain; the SDK
  // env vars get a separate report:write-only key (see key-scopes.ts).
  const mintScopes: readonly string[] = opts.upgradeScope ? FULL_CLI_KEY_SCOPES : CLI_KEY_SCOPES

  if (!chosenProjectId) {
    let choice: ProjectChoice
    if (process.stdin.isTTY) {
      const { lineReader } = await import('./prompts.js')
      const rl = lineReader()
      choice = await resolveProjectChoice(projectsList, rl.ask)
      rl.close()
    } else {
      // No TTY (agent shell, CI): readline would wait on a stdin that never
      // answers and the process would exit without saving anything. Pick
      // deterministically from the app in the current folder instead.
      const { readPackageJson } = await import('./detect.js')
      const cwd = process.cwd()
      const pkg = readPackageJson(cwd)
      const { existsSync } = await import('node:fs')
      const { join } = await import('node:path')
      const nonInteractive = chooseProjectNonInteractive(
        projectsList,
        defaultProjectName(pkg?.name, cwd),
        Boolean(pkg) || existsSync(join(cwd, '.git')),
      )
      if (nonInteractive.kind === 'new' && opts.neverCreateUnasked) {
        printErrText(
          `\nerror: No project of this account matches "${nonInteractive.name}", so none was picked and none was made.\n` +
            (projectsList.length > 0
              ? `  Run the same command again with one of these:\n` +
                projectsList.map((p) => `    --project-id ${p.id}   # ${p.name}\n`).join('')
              : `  This account has no project it can set up. Run npx mushi-mushi in your app's folder to make one,\n` +
                `  or run the same command again with --project-id <uuid> and approve with the account that has the project.\n`),
        )
        process.exit(2)
      }
      if (nonInteractive.kind === 'ask') {
        printErrText(
          `\nerror: This folder is not an app (no package.json or .git), so no project was picked or created.\n` +
            `  Run it again from your app's folder, or name the project:\n` +
            projectsList.map((p) => `    npx mushi-mushi login --project-id ${p.id}   # ${p.name}\n`).join(''),
        )
        process.exit(2)
      }
      choice = nonInteractive.kind === 'existing'
        ? { kind: 'picked', id: nonInteractive.id, name: nonInteractive.name }
        : { kind: 'create', name: nonInteractive.name }
      printLine(
        choice.kind === 'picked'
          ? `  Using project "${choice.name}" (matches this folder — pass --project-id to pick another).`
          : `  Creating project "${choice.name}" (no project matches this folder — pass --project-id to use an existing one).`,
      )
    }

    if (choice.kind === 'empty_name') {
      printErrText('\nerror: Project name is required.\n')
      process.exit(2)
    }

    if (choice.kind === 'picked') {
      chosenProjectId = choice.id
      chosenProjectName = choice.name
    } else {
      try {
        const created = await createProject(endpoint, cliToken, choice.name, { scopes: mintScopes })
        chosenProjectId = created.id
        chosenProjectName = created.name
        apiKey = created.apiKey ?? undefined
        printLine(`  ✓ Created project "${chosenProjectName}"`)
      } catch (err) {
        printErrText(`\nerror: Could not create project: ${err instanceof Error ? err.message : String(err)}\n`)
        process.exit(1)
      }
    }
  }

  // A failed mint used to be swallowed, and the run still printed "Key
  // upgraded!" with the old key in place (a member, not owner/admin, gets 403).
  let mintError: string | null = null
  let mintStatus: number | undefined
  if (!apiKey && chosenProjectId) {
    try {
      apiKey = (await mintProjectKey(endpoint, cliToken, chosenProjectId, { scopes: mintScopes })) ?? undefined
    } catch (err) {
      mintError = err instanceof Error ? err.message : String(err)
      mintStatus = (err as { status?: number }).status
    }
  }

  if (mintError) {
    // Leave the saved login as it was: pairing the old key with the newly
    // chosen project would make every later command act on the wrong app.
    printErrText(`\n  ✗ No key was created for ${chosenProjectName ?? chosenProjectId}.\n    ${mintError}\n`)
    // Older servers answer only "Owner or admin access required": say what it means.
    if (mintStatus === 403 && !/approved as/i.test(mintError)) {
      printErrText('    The account that approved in the browser is not an owner or admin of this app. Ask an owner to make it an admin on Team, or approve with an owner or admin account.\n')
    }
    printErrText(`    Then run again: npx mushi-mushi login${opts.upgradeScope ? ' --upgrade-scope' : ''}${chosenProjectId ? ` --project-id ${chosenProjectId}` : ''}\n`)
    printErrText('    Your saved login was not changed.\n\n')
    process.exit(1)
  }

  const config = loadConfig()
  config.endpoint = endpoint
  config.consoleUrl = consoleBase
  if (chosenProjectId) config.projectId = chosenProjectId
  if (apiKey) {
    config.apiKey = apiKey
    config.apiKeyEndpoint = endpoint
  }
  saveConfig(config)

  // Write the key to the OS keychain (belt-and-suspenders: file stays as backup).
  // Only at login time — saveConfig() itself does NOT write to the keychain
  // so generic config writes (endpoint, projectId, etc.) don't pollute the store.
  if (apiKey) {
    trySaveKeyToKeychain(apiKey, activeProfileName(), endpoint)
  }

  printLine('')
  if (chosenProjectName) printLine(`  ✓ Project: ${chosenProjectName}`)
  if (apiKey) {
    if (opts.upgradeScope) {
      printLine(`  ✓ Full-scope CLI key saved (${apiKey.slice(0, 12)}…)`)
      printLine(`    Scopes: report:write · mcp:read · mcp:write — SDK + MCP + admin CLI (incl. writes) all work with this key`)
      for (const line of envKeyOverrideLines(process.env, apiKey)) printLine(`  ${line}`)
    } else {
      printLine(`  ✓ CLI key saved (${apiKey.slice(0, 12)}…)`)
      for (const line of envKeyOverrideLines(process.env, apiKey)) printLine(`  ${line}`)
      printLine(`    Scopes: report:write · mcp:read — SDK ingest + MCP read tools.`)
      printLine(`    Admin writes (work, fix merge, billing cap, pipeline start) need: npx mushi-mushi login --upgrade-scope${chosenProjectId ? ` --project-id ${chosenProjectId}` : ''}`)
    }
  } else {
    printLine(`  ℹ  Get an SDK key at: ${apiKeyHint(consoleBase)}`)
  }
  printLine('')
  printPostLoginBanner(opts)
}
