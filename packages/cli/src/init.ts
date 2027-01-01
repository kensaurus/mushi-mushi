// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/cli/src/init.ts
 * PURPOSE: `mushi init` wizard — detects framework, asks for credentials,
 *          installs the right SDK, writes env vars, adds or prints the snippet,
 *          and ends with a checklist of what is proven (wizard-milestones.ts).
 *
 * Modeled on the Sentry / PostHog wizard pattern: one shell command, minimal
 * prompts, transparent about every file it touches.
 */

import * as p from './prompts.js';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  detectFramework,
  detectPackageManager,
  envFileFor,
  envVarsToWrite,
  FRAMEWORKS,
  installCommand,
  isLauncherOnly,
  isMushiSdkPackage,
  isServerFramework,
  readPackageJson,
  type Framework,
  type FrameworkId,
  type PackageManager,
} from './detect.js';
import { envVarNames, hostingEnvHint, serverEnvHint } from './hosting-env-hint.js';
import type { IngestSetupPayload } from './heartbeat-wait.js';
import { windowsInstaller } from './package-manager-spawn.js';
import { signOutResetHint } from './sign-out-hint.js';

/** Store builds bake env at build time on EAS / Xcode / Gradle, not on a web host. */
const NATIVE_FRAMEWORK_IDS: ReadonlySet<FrameworkId> = new Set(['expo', 'react-native', 'capacitor']);
import {
  ensureClientId,
  loadConfig,
  maybeShowTelemetryNotice,
  peekConfig,
  activeProfileName,
  saveConfig,
  updateSavedConfig,
  savedSdkKeyFor,
  type CliConfig,
} from './config.js';
import {
  CLI_KEY_LABEL,
  CLI_KEY_SCOPES,
  describeUnsafeSdkKey,
  editorKeyCommand,
  probeKeyScope,
  SDK_KEY_LABEL,
  SDK_KEY_SCOPES,
  type ProbeKeyScope,
} from './key-scopes.js';
import { trySaveKeyToKeychain } from './keychain.js';
import { chooseProjectNonInteractive, defaultProjectName } from './login.js';
import {
  apiKeyHint,
  cliSetupDeepLink,
  consoleUrl,
  openInBrowser,
  projectIdHint,
  reportsUrl,
  resolveConsoleUrl,
  resolveConsoleUrlSync,
} from './console-url.js';
import { apiCall } from './cli-shared.js';
import {
  createProject,
  listProjects,
  mintProjectKey,
  startDeviceAuth,
  waitForCliToken,
  type DeviceProject,
} from './device-auth.js';
import {
  firstEndpoint,
  insecureEndpointReason,
  isOwnServer,
  normalizeEndpoint,
  resolveCloudEndpoint,
  TEST_REPORT_FETCH_TIMEOUT_MS,
} from './endpoint.js';
import { MushiCliError } from './errors.js';
import { checkFreshness } from './freshness.js';
import { askCountVisits, countsVisits, snippetWith, visitSettingsIn, visitsNote, visitsSetting, type SnippetSetting } from './count-visits.js';
import { findSdkUse, nextLayoutStep, unusedHint, type LayoutStep } from './sdk-use.js';
import { ENTRY_CANDIDATES, findSdkImport, injectSnippet, markerBlock, MUSHI_MARKER_START } from './snippet-inject.js';
import { askWhatIsWrong, diagnosisText, githubMissing, waitForDiagnosis } from './wizard-own-report.js';
import { appCheckIn, milestoneLines, wizardMilestones, wizardOutro, type WizardEvidence } from './wizard-milestones.js';
import { detectWorkspaceHint, type WorkspaceHint } from './monorepo.js';
import { MUSHI_CLI_VERSION } from './version.js';
import { addressProblem } from './server-address.js';
import { ANGULAR_SETTINGS_FILE, angularSettings, hasAngularSettings, readAngularSettings } from './angular-settings.js';
import { printAuthBanner } from './auth-ui.js';
import { formatDoctorResult, runDoctor } from './doctor.js';
import { printErrText } from './print.js';
import { getAbortSignal, installSignalHandlers, onInterrupt } from './signals.js';

export interface InitOptions {
  cwd?: string;
  projectId?: string;
  apiKey?: string;
  framework?: FrameworkId;
  skipInstall?: boolean;
  yes?: boolean;
  endpoint?: string;
  sendTestReport?: boolean;
  /** Audit an existing install (doctor checks) instead of running the wizard. */
  audit?: boolean;
  /** Print what the wizard would do and stop: no files, no install, no sign-in. */
  dryRun?: boolean;
  /**
   * Which package to check for a newer version. The `mushi-mushi` and
   * `create-mushi-mushi` bins pass their own; `mushi init` defaults to the CLI.
   */
  freshness?: FreshnessSource;
}

/** A package and the version of it that is running, for the "newer version" hint. */
export interface FreshnessSource {
  packageName: string;
  version: string;
  /** What to run to get the newest version. */
  upgradeCommand: string;
}

/** `mushi init` run straight from the CLI: compare the CLI with the CLI. */
export const CLI_FRESHNESS_SOURCE: FreshnessSource = {
  packageName: '@mushi-mushi/cli',
  version: MUSHI_CLI_VERSION,
  upgradeCommand: 'mushi upgrade --self',
};

/**
 * The keys the wizard ends up with, one per destination. `sdkKey` goes into
 * the app's env vars, which ship inside the bundle the end user downloads, so
 * it is report:write only. `cliKey` (report:write + mcp:read) goes to the
 * private CLI config for `mushi` commands and the MCP server; it is absent
 * when this run only learned an ingest key (a pasted key, for example).
 */
export interface WizardCredentials {
  projectId: string;
  sdkKey: string;
  cliKey?: string;
}

/** Both stdin and stdout are terminals, so clack prompts can be answered. */
function isInteractive(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

// Accept both formats:
//   - UUID v4  (current backend default): xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
//   - proj_xxx (future short-form): proj_ + 10+ alphanumeric chars
// The backend schema column is `uuid primary key default gen_random_uuid()`, so
// every project created so far is a UUID. The proj_ prefix may be adopted in a
// future API revision. Never break existing UUID users.
const PROJECT_ID_PATTERN =
  /^(?:proj_[A-Za-z0-9_-]{10,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const API_KEY_PATTERN = /^(mushi_|mush_pk_)[A-Za-z0-9_-]{10,}$/;

export async function runInit(options: InitOptions = {}): Promise<void> {
  const cwd = options.cwd ?? process.cwd();

  if (options.audit) {
    await runInitAudit(cwd);
    return;
  }

  // Before the non-interactive guard: a dry run asks nothing, so it works in
  // any terminal without --yes.
  if (options.dryRun) {
    await runInitDryRun(cwd, options);
    return;
  }

  ensureInteractiveOrBailOut(options);
  // Past the guard, a non-interactive run has either --yes or the full flag
  // set; both mean "take the defaults". Without this, the env-overwrite and
  // test-report confirms would each wait on a stdin that never answers.
  if (!isInteractive()) options = { ...options, yes: true };

  p.intro('Mushi setup');

  await printFreshnessHint(options.freshness);
  warnIfWorkspaceRoot(cwd);

  const pkg = readPackageJson(cwd);
  maybeSuggestAudit(pkg);
  if (!pkg) {
    p.log.warn('No package.json found in this directory.');
    if (!isInteractive()) {
      // The prompt below defaults to "no"; without a terminal to ask, take
      // that default instead of hanging on it.
      p.cancel('Aborted. Run from your project root, or pass --cwd <path>.');
      process.exit(1);
    }
    const cont = await p.confirm({
      message: 'Continue anyway? (Mushi will install into the current folder)',
      initialValue: false,
    });
    if (p.isCancel(cont) || !cont) {
      p.cancel('Aborted. Run from your project root and try again.');
      process.exit(0);
    }
  }

  const detected = detectFramework(cwd, pkg);
  const framework = await chooseFramework(detected, options);

  const consoleBase = await resolveConsoleUrl({ cwd });
  // Honor a previously-saved self-hosted endpoint (`mushi config endpoint …`)
  // so existing users aren't silently redirected to Mushi Cloud. Precedence:
  // --endpoint flag → MUSHI_API_ENDPOINT env → saved config → cloud default.
  const endpoint = resolveCloudEndpoint(
    firstEndpoint(options.endpoint, process.env.MUSHI_API_ENDPOINT, loadConfig().endpoint),
  );
  // Thread the resolved endpoint through so every downstream step (verify,
  // connect offer, test report) talks to the same backend.
  options = { ...options, endpoint };

  const credentials = await acquireCredentials(options, consoleBase, endpoint);
  const before = await verifyCredentials(credentials, options, consoleBase);

  const pm = detectPackageManager(cwd);
  const packagesToInstall = framework.needsWebPackage
    ? [framework.packageName, 'mushi-mushi']
    : [framework.packageName];

  let install: WizardEvidence['install'];
  if (!options.skipInstall) {
    install = await installPackages(pm, packagesToInstall, cwd);
  } else {
    const command = installCommand(pm, packagesToInstall);
    install = { ok: isSdkInstalled(cwd, framework.packageName), failed: false, command };
    p.log.info(`Skipped install. ${install.ok ? `${framework.packageName} is already here.` : `Run \`${command}\` yourself.`}`);
  }

  // Only the ingest key goes into app env; the CLI key stays in the private
  // CLI config (see planCliConfigUpdate).
  const envVars = envVarsToWrite(credentials.sdkKey, credentials.projectId, framework, endpoint);
  const env =
    framework.id === 'angular'
      ? await writeAngularSettings(cwd, angularSettings(credentials.sdkKey, credentials.projectId, endpoint), Boolean(options.yes))
      : await writeEnvFile(cwd, envVars, framework, Boolean(options.yes));
  // Installs stalled on localhost because .env.local never reaches the
  // deployed site: name the variables and where they go (names only).
  // Angular's settings are in its code, so they reach the site with it.
  if (!NATIVE_FRAMEWORK_IDS.has(framework.id) && framework.id !== 'angular') {
    const hint = isServerFramework(framework.id) ? serverEnvHint : hostingEnvHint;
    p.note(hint(envVars, env.file), 'Before you deploy:');
  }
  persistCliConfig(credentials, endpoint);
  emitWizardFunnelEvent(credentials, endpoint, 'wizard_env_written', { framework: framework.id });

  await ensureEditorKey(credentials, options, endpoint);

  const { outcome: snippet, settings } = await maybeInjectSnippet(cwd, framework, options, install.failed);

  printNextSteps(framework, snippet, settings, isOwnServer(endpoint));
  // An app that already uses the SDK gets no code from this run, so say what its own code lacks.
  const address = snippet.kind === 'present' ? await addressProblem(cwd, endpoint) : null;
  if (address) p.log.warn(address);
  const signOutHint = signOutResetHint(cwd);
  if (signOutHint.warning) p.log.warn(signOutHint.warning);
  if (signOutHint.note) p.log.info(signOutHint.note);

  p.note(sampleBugSnippet(framework.id), 'Send a sample bug from your app:');

  // A check-in from before this run changed the settings proves nothing about
  // the new ones.
  const ignoreSeenAt = env.changed ? (before.diagnostic?.last_sdk_seen_at ?? null) : null;
  // Before the test report: the server records one check-in per key every 5
  // minutes, and the report would take that slot from the app.
  const connected = install.failed ? null : await maybeOfferConnect(credentials, options, ignoreSeenAt);

  const report = await maybeSendReport(credentials, { ...options, endpoint, consoleBase }, before, !isServerFramework(framework.id));

  // Read again: the person may have pasted the code while the wizard waited.
  const use = await findSdkUse(cwd, framework.id);
  const layout = framework.id === 'next' ? await nextLayoutStep(cwd) : null;
  const milestones = wizardMilestones({
    install,
    settings: {
      ok: framework.id === 'angular' ? hasAngularSettings(readAngularSettings(cwd)) : hasSettings(cwd, env.file, envVars),
      file: env.file,
    },
    code: use
      ? use.used ? { file: use.file } : { unused: unusedHint(use.file, layout) }
      : { pasteInto: `${snippet.kind === 'manual' ? snippet.target : snippet.file}${layout ? `; then, ${layout.what}` : ''}` },
    appCheckIn: appCheckIn(connected ?? before, ignoreSeenAt),
    startApp: isServerFramework(framework.id)
      ? 'start your server and send the sample bug above'
      : framework.id === 'capacitor'
        ? 'start your app and open it' // its snippet shows no button: a shake opens the report
        : 'start your app, open it and send one report with the report button',
    report,
  });
  p.note(milestoneLines(milestones).join('\n'), 'Where you are:');
  if (install.failed) {
    p.log.error(`The SDK is not installed. Run this in ${cwd}:\n${install.command}`);
    process.exitCode = 1;
  }
  const visits = visitsNote(framework.id, settings);
  if (visits && !install.failed) p.log.info(visits);
  p.outro(wizardOutro(milestones, install));
}

/** True when the SDK is in package.json and on disk (the old 0.x setup command is not the SDK). */
function isSdkInstalled(cwd: string, name: string): boolean {
  const pkg = readPackageJson(cwd);
  const spec = pkg?.dependencies?.[name] ?? pkg?.devDependencies?.[name];
  return Boolean(spec) && !isLauncherOnly(name, spec) && installedDir(cwd, name) !== null;
}

/** The installed package's folder, looked for upwards like Node does. */
function installedDir(cwd: string, name: string): string | null {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const at = join(dir, 'node_modules', name);
    if (existsSync(join(at, 'package.json'))) return at;
    if (dirname(dir) === dir) return null;
  }
}

/**
 * `--audit` branch: the project already has Mushi (or the user wants a
 * health check, not a re-install). Delegate to the existing doctor checks —
 * SDK install + import, host-app wiring, MCP config, ingest readiness —
 * instead of re-running the wizard over a working setup. Mirrors the
 * PostHog wizard's audit-existing-install behavior.
 */
async function runInitAudit(cwd: string): Promise<void> {
  p.intro('Mushi setup audit');
  const config = loadConfig();
  const result = await runDoctor(config, { cwd, hostApp: true, mcp: true });
  p.log.message(formatDoctorResult(result));
  if (result.ready) {
    p.outro('Audit complete — setup looks healthy.');
  } else {
    p.outro('Audit found issues — each FAIL line above has a → Fix hint. `mushi doctor --fix` applies the safe ones.');
    process.exitCode = 1;
  }
}

/** Point users who re-run the wizard on an already-wired project at --audit. */
function maybeSuggestAudit(pkg: ReturnType<typeof readPackageJson>): void {
  const deps = {
    ...pkg?.dependencies,
    ...pkg?.devDependencies,
  };
  if (Object.keys(deps).some(isMushiSdkPackage)) {
    p.log.info(
      'A Mushi SDK is already installed here. To health-check the existing setup instead, run `npx mushi-mushi --audit`.',
    );
  }
}

/**
 * Non-interactive guard. When stdin is not a TTY (an AI agent's shell, CI,
 * Docker builds) `@clack/prompts` hangs forever on the first prompt. `--yes`
 * is enough to run unattended: it reuses the credentials a previous
 * `mushi login` saved, or runs browser sign-in, which needs no TTY (the
 * approval URL is printed and polled). Without `--yes` the only unattended
 * path is the full flag set.
 */
function ensureInteractiveOrBailOut(options: InitOptions): void {
  if (isInteractive() || canRunUnasked(options)) return;

  printErrText(
    'mushi-mushi: non-interactive terminal detected.\n' +
      'Re-run with --yes to set up without prompts: it reuses the credentials saved by\n' +
      '`npx mushi-mushi login`, or prints a sign-in URL and waits while you approve it in a browser.\n' +
      'Example: npx mushi-mushi --yes\n' +
      'CI with no browser: npx mushi-mushi --yes --project-id <uuid> --api-key <ingest-only key>\n',
  );
  process.exit(1);
}

/** The flags that let a run finish in a terminal nobody can answer. */
function canRunUnasked(options: InitOptions): boolean {
  return Boolean(options.yes || (options.framework && options.projectId && options.apiKey));
}

async function chooseFramework(detected: Framework, options: InitOptions): Promise<Framework> {
  if (options.framework) {
    const explicit = FRAMEWORKS[options.framework];
    if (!explicit) throw new MushiCliError('E_INVALID_INPUT', `Unknown framework: ${options.framework}`, `use one of: ${Object.keys(FRAMEWORKS).join(', ')}, or leave out --framework`);
    p.log.step(`Using framework: ${explicit.label} (from --framework)`);
    return explicit;
  }

  if (options.yes) {
    p.log.step(`Detected ${detected.label} → installing ${detected.packageName}`);
    return detected;
  }

  const confirmed = await p.select({
    message: `Detected ${detected.label}. Use this?`,
    initialValue: detected.id,
    options: Object.values(FRAMEWORKS).map((fw) => ({
      value: fw.id,
      label: `${fw.id === detected.id ? '✓ ' : '  '}${fw.label}`,
      hint: fw.importPath,
    })),
  });

  if (p.isCancel(confirmed)) {
    p.cancel('Aborted.');
    process.exit(0);
  }

  return FRAMEWORKS[confirmed];
}

/**
 * Acquire SDK credentials with the least friction possible. Precedence:
 *   1. Explicit --project-id + --api-key flags (CI / scripted).
 *   2. Saved credentials from a previous `mushi login` (offer to reuse).
 *   3. Browser sign-in (RFC 8628 device-auth) — recommended, zero copy-paste.
 *   4. Manual Project ID + API key paste (fallback / self-hosted).
 *
 * Browser sign-in is the default because it removes the #1 setup pain point:
 * users no longer have to hunt for a UUID and a key in the console. This
 * mirrors `gh auth login`, `vercel login`, and `stripe login`.
 */
async function acquireCredentials(
  options: InitOptions,
  consoleBase: string,
  endpoint: string,
): Promise<WizardCredentials> {
  const probe: ProbeKeyScope = (e, k, pid) => probeKeyScope(e, k, pid);

  // 1. Explicit flags win (CI / non-interactive). The key is bound for the
  //    app's env, so it has to be ingest-only.
  if (options.projectId && options.apiKey) {
    const projectId = sanitizeSecret(options.projectId);
    const sdkKey = sanitizeSecret(options.apiKey);
    await assertUserKeyIsIngestOnly(sdkKey, projectId, endpoint, probe);
    return { projectId, sdkKey };
  }

  // 2. Reuse saved credentials from a prior login to this server.
  const existing = loadConfig(undefined, { endpoint });
  // Show one-time telemetry notice before the wizard prompts begin.
  maybeShowTelemetryNotice(existing);
  let signIn: SignInStop | undefined;
  if (!options.projectId && !options.apiKey && existing.projectId && existing.apiKey) {
    const reuse = options.yes
      ? true
      : await p.confirm({
          message: 'Use the Mushi credentials saved from your last sign-in?',
          initialValue: true,
        });
    if (p.isCancel(reuse)) {
      p.cancel('Aborted.');
      process.exit(0);
    }
    if (reuse) {
      const saved = await resolveSavedCredentials(
        { projectId: existing.projectId, apiKey: existing.apiKey, sdkKey: existing.sdkKey },
        endpoint,
        probe,
      );
      if (saved.kind === 'ready') return saved.credentials;
      if (saved.kind === 'needs-sdk-key') {
        p.log.info(
          'Your saved sign-in key can read bug reports, so it stays in the CLI config. ' +
            "Approve one browser sign-in to mint a separate ingest-only key for the app's env vars.",
        );
        const creds = await runBrowserSignIn(options, endpoint, consoleBase, {
          projectId: saved.projectId,
          cliKey: saved.cliKey,
        });
        if (typeof creds !== 'string') return creds;
        signIn = creds;
      } else {
        p.log.warn(`Saved credentials can't be reused (${saved.reason}) — signing in again.`);
      }
    }
  }

  // 3. Browser sign-in is the default credential path. Under `--yes` we skip
  //    the method chooser and go straight to it (it's lower-friction than
  //    pasting a UUID + key); otherwise we offer it as the recommended option.
  //    Any failure falls through to manual entry — the wizard never hard-fails.
  if (signIn) {
    // Tried above with the saved sign-in: the reason is on the screen.
  } else if (options.yes) {
    const creds = await runBrowserSignIn(options, endpoint, consoleBase);
    if (typeof creds !== 'string') return creds;
    signIn = creds;
  } else {
    const method = await p.select({
      message: 'Connect this app to Mushi',
      initialValue: 'browser',
      options: [
        {
          value: 'browser',
          label: 'Sign in with your browser',
          hint: 'Recommended — no copy-paste, creates the project + key for you',
        },
        {
          value: 'manual',
          label: 'Paste a Project ID + API key',
          hint: 'Self-hosted or expert setup — run npx mushi-mushi (not mushi setup)',
        },
      ],
    });
    if (p.isCancel(method)) {
      p.cancel('Aborted.');
      process.exit(0);
    }
    if (method === 'browser') {
      const creds = await runBrowserSignIn(options, endpoint, consoleBase);
      if (typeof creds !== 'string') return creds;
      signIn = creds;
    }
  }

  // 4. Manual paste fallback.
  if (signIn && isInteractive()) {
    p.log.warn(
      signIn === 'no-key'
        ? 'You are signed in, but this app has no key yet. You can paste one now.'
        : "Browser sign-in didn't complete — switching to manual entry. " +
            'Run `npx mushi-mushi doctor --auth` to diagnose the sign-in path.',
    );
  }
  return collectCredentialsManually(options, consoleBase, endpoint, probe, signIn);
}

/**
 * Refuse a user-supplied key (flag or paste) for the app's env vars unless
 * the backend confirms it cannot read. `invalid` and `unreachable` pass: the
 * whoami check in verifyCredentials reports those with a precise message.
 */
async function assertUserKeyIsIngestOnly(
  key: string,
  projectId: string,
  endpoint: string,
  probe: ProbeKeyScope,
): Promise<void> {
  const result = await probe(endpoint, key, projectId);
  if (result.result === 'mcp' || result.result === 'unknown') {
    throw new MushiCliError(
      'E_INVALID_INPUT',
      `Not writing this API key into your app's env vars: ${describeUnsafeSdkKey(result, endpoint)}`,
      'leave out --api-key and sign in with the browser, which makes the right key, or use an ingest-only (report:write) key from the console',
    );
  }
}

export type SavedCredentialsResolution =
  | { kind: 'ready'; credentials: WizardCredentials }
  /** The saved key is the private CLI key; an SDK key still has to be minted. */
  | { kind: 'needs-sdk-key'; projectId: string; cliKey: string }
  | { kind: 'unusable'; reason: string };

/**
 * Decide what the credentials saved by `mushi login` (or an earlier wizard
 * run) can be used for. The saved `apiKey` normally carries mcp:read, so it
 * is never written to app env; the ingest key saved for the same project is,
 * and so is an `apiKey` the backend confirms is ingest-only.
 */
export async function resolveSavedCredentials(
  saved: Pick<CliConfig, 'sdkKey'> & { projectId: string; apiKey: string },
  endpoint: string,
  probe: ProbeKeyScope,
): Promise<SavedCredentialsResolution> {
  const projectId = sanitizeSecret(saved.projectId);
  const apiKey = sanitizeSecret(saved.apiKey);

  const savedSdkKey = savedSdkKeyFor(saved, projectId);
  if (savedSdkKey) {
    const sdkProbe = await probe(endpoint, savedSdkKey, projectId);
    if (sdkProbe.result === 'ingest-only') {
      return { kind: 'ready', credentials: { projectId, sdkKey: savedSdkKey, cliKey: apiKey } };
    }
    // Revoked or otherwise unusable — fall back to what the CLI key allows.
  }

  const cliProbe = await probe(endpoint, apiKey, projectId);
  if (cliProbe.result === 'ingest-only') {
    return { kind: 'ready', credentials: { projectId, sdkKey: apiKey } };
  }
  if (cliProbe.result === 'mcp') {
    return { kind: 'needs-sdk-key', projectId, cliKey: apiKey };
  }
  return { kind: 'unusable', reason: describeUnsafeSdkKey(cliProbe, endpoint) };
}

export interface WizardMintDeps {
  createProject: typeof createProject;
  mintProjectKey: typeof mintProjectKey;
}

export type WizardMintTarget =
  | { kind: 'existing'; projectId: string }
  | { kind: 'new'; name: string };

export interface WizardMintResult {
  projectId: string;
  /** Name the server gave a project this call created. */
  createdName?: string;
  sdkKey: string;
  cliKey?: string;
  /** Why the CLI key could not be minted. The SDK key is still usable. */
  cliKeyError?: string;
}

/**
 * Mint one key per destination after browser approval: a report:write key
 * for the app's env vars and, unless the caller already holds one, a
 * report:write + mcp:read key for the private CLI config. Throws when the
 * project cannot be created or the SDK key cannot be minted; a failed CLI
 * key is reported in `cliKeyError` instead, because the SDK install can
 * still finish without it. Minting is not idempotent, so nothing retries.
 */
export async function mintWizardKeys(
  deps: WizardMintDeps,
  args: { endpoint: string; cliToken: string; target: WizardMintTarget; withCliKey: boolean },
): Promise<WizardMintResult> {
  let projectId: string;
  let createdName: string | undefined;
  let sdkKey: string | null = null;

  if (args.target.kind === 'new') {
    const created = await deps.createProject(args.endpoint, args.cliToken, args.target.name, {
      scopes: SDK_KEY_SCOPES,
    });
    projectId = created.id;
    createdName = created.name;
    sdkKey = created.apiKey;
  } else {
    projectId = args.target.projectId;
  }

  if (!sdkKey) {
    sdkKey = await deps.mintProjectKey(args.endpoint, args.cliToken, projectId, {
      scopes: SDK_KEY_SCOPES,
      label: SDK_KEY_LABEL,
    });
  }

  let cliKey: string | undefined;
  let cliKeyError: string | undefined;
  if (args.withCliKey) {
    try {
      cliKey = await deps.mintProjectKey(args.endpoint, args.cliToken, projectId, {
        scopes: CLI_KEY_SCOPES,
        label: CLI_KEY_LABEL,
      });
    } catch (err) {
      cliKeyError = err instanceof Error ? err.message : String(err);
    }
  }

  return { projectId, createdName, sdkKey, cliKey, cliKeyError };
}

/** Where the browser sign-in stopped: before the approval, or after it, when no key could be made. */
type SignInStop = 'not-approved' | 'no-key';

/**
 * Zero-copy-paste browser sign-in: opens the console approval page, waits for
 * the user to click Approve, then picks or creates a project and mints the
 * keys automatically (see mintWizardKeys). Works without a TTY: the approval
 * URL is printed and polled, and the project is chosen from the app folder
 * (chooseProjectNonInteractive). On any failure it prints the reason and returns
 * where it stopped, so the caller can fall back to manual entry (never hard-fails
 * the wizard) without calling an approved sign-in incomplete.
 *
 * `preset` is set when the user already has a saved CLI key for a project and
 * only the ingest key is missing: no project pick, no second CLI key.
 */
async function runBrowserSignIn(
  options: InitOptions,
  endpoint: string,
  consoleBase: string,
  preset?: { projectId: string; cliKey: string },
): Promise<WizardCredentials | SignInStop> {
  const startSpin = p.spinner();
  startSpin.start('Starting secure browser sign-in…');
  let session;
  try {
    session = await startDeviceAuth(endpoint, ensureClientId(), preset?.projectId ?? options.projectId);
  } catch (err) {
    startSpin.stop('Could not start browser sign-in.');
    p.log.warn(err instanceof Error ? err.message : String(err));
    return 'not-approved';
  }
  startSpin.stop('Browser sign-in ready.');

  try {
    await openInBrowser(session.verification_uri);
  } catch {
    /* best-effort — URL is shown in the banner below */
  }
  printAuthBanner(session.user_code, session.verification_uri);

  const waitSpin = p.spinner();
  waitSpin.start('Waiting for you to approve in the browser…');
  let cliToken: string;
  try {
    cliToken = await waitForCliToken(endpoint, session);
  } catch (err) {
    waitSpin.stop("Browser sign-in didn't complete.");
    p.log.warn(err instanceof Error ? err.message : String(err));
    return 'not-approved';
  }
  waitSpin.stop('Approved.');

  // Pick or create a project.
  const presetProjectId =
    preset?.projectId ?? (options.projectId ? sanitizeSecret(options.projectId) : undefined);
  let target: WizardMintTarget;

  if (presetProjectId) {
    target = { kind: 'existing', projectId: presetProjectId };
  } else {
    let projects: DeviceProject[] = [];
    const fetchSpin = p.spinner();
    fetchSpin.start('Loading your projects…');
    try {
      projects = await listProjects(endpoint, cliToken);
      fetchSpin.stop(
        projects.length > 0 ? `Found ${projects.length} project(s).` : 'No projects yet.',
      );
    } catch (err) {
      if (!isInteractive()) {
        // Without the list we cannot tell whether this app already has a
        // project, and creating one blind could duplicate it.
        fetchSpin.stop('Could not load projects.');
        p.log.warn(err instanceof Error ? err.message : String(err));
        return 'no-key';
      }
      fetchSpin.stop('Could not load projects — you can still create a new one.');
      p.log.warn(err instanceof Error ? err.message : String(err));
    }

    if (!isInteractive()) {
      const cwd = options.cwd ?? process.cwd();
      const name = defaultProjectName(readPackageJson(cwd)?.name, cwd);
      // init runs in the app's folder, so the chooser never answers 'ask' here.
      const choice = chooseProjectNonInteractive(projects, name);
      if (choice.kind === 'existing') {
        p.log.info(`Using project "${choice.name}" (matches this app — pass --project-id to pick another).`);
        target = { kind: 'existing', projectId: choice.id };
      } else {
        p.log.info(`Creating project "${name}" (no project matches this app — pass --project-id to use an existing one).`);
        target = { kind: 'new', name };
      }
    } else {
      const NEW = '__new__';
      const choice = await p.select<string>({
        message: 'Choose a project',
        initialValue: projects[0]?.id ?? NEW,
        options: [
          ...projects.map((pr) => ({ value: pr.id, label: pr.name, hint: pr.id.slice(0, 8) })),
          { value: NEW, label: 'Create a new project', hint: 'mints an SDK key automatically' },
        ],
      });
      if (p.isCancel(choice)) {
        p.cancel('Aborted.');
        process.exit(0);
      }

      if (choice === NEW) {
        const name = await p.text({
          message: 'Project name',
          placeholder: 'My app',
          validate: (v) => (v && v.trim().length > 0 ? undefined : 'Required'),
        });
        if (p.isCancel(name)) {
          p.cancel('Aborted.');
          process.exit(0);
        }
        target = { kind: 'new', name: name.trim() };
      } else {
        target = { kind: 'existing', projectId: choice };
      }
    }
  }

  // Raw keys can never be recovered after creation, so every run mints fresh
  // ones: the ingest key for the app's env, plus the CLI key unless the user
  // already has one saved (preset).
  const keySpin = p.spinner();
  keySpin.start(target.kind === 'new' ? `Creating "${target.name}"…` : 'Minting keys…');
  let minted: WizardMintResult;
  try {
    minted = await mintWizardKeys(
      { createProject, mintProjectKey },
      { endpoint, cliToken, target, withCliKey: !preset },
    );
  } catch (err) {
    keySpin.stop(target.kind === 'new' ? 'Could not create the project.' : 'Could not mint an API key.');
    p.log.warn(err instanceof Error ? err.message : String(err));
    // For a project of another account the reason above already says what to do.
    if (target.kind === 'existing' && (err as { status?: number }).status !== 404) {
      p.log.warn(
        `You're signed in, but key minting failed. Generate one manually in the console Verify tab: ` +
          `${consoleUrl(consoleBase, '/onboarding?tab=verify')}`,
      );
    }
    return 'no-key';
  }
  keySpin.stop(
    minted.createdName
      ? `Created project "${minted.createdName}" with an ingest-only SDK key.`
      : 'SDK key ready (ingest-only).',
  );
  if (minted.cliKeyError) {
    p.log.warn(
      `The CLI/MCP key could not be minted (${minted.cliKeyError}). The SDK install continues; ` +
        'run `npx mushi-mushi login` later for MCP and admin commands.',
    );
  }

  return {
    projectId: minted.projectId,
    sdkKey: minted.sdkKey,
    cliKey: preset?.cliKey ?? minted.cliKey,
  };
}

async function collectCredentialsManually(
  options: InitOptions,
  consoleBase: string,
  endpoint: string,
  probe: ProbeKeyScope,
  signIn?: SignInStop,
): Promise<WizardCredentials> {
  const existing = loadConfig(undefined, { endpoint });
  let savedProjectId = existing.projectId;
  let savedApiKey: string | undefined;

  if (!isInteractive() && !(options.projectId && options.apiKey)) {
    if (signIn === 'no-key') {
      throw new MushiCliError(
        'E_AUTH_MISSING',
        'You are signed in, but this app got no key, so setup stopped. The reason is above.',
        'fix that and re-run the same command, or pass --project-id and an ingest-only --api-key',
      );
    }
    throw new MushiCliError(
      'E_AUTH_MISSING',
      "Browser sign-in didn't complete and this terminal cannot prompt for a key.",
      're-run `npx mushi-mushi --yes` and approve the sign-in in the browser, or pass --project-id and an ingest-only --api-key',
    );
  }

  // Never silently adopt saved credentials. Announce the reuse, check they
  // still authenticate AND are ingest-only (they go into the app's env), and
  // fall back to prompting when they aren't. Before the auth half of this
  // guard, a stale CLI config meant no prompt was ever shown and the wizard
  // died later in verifyCredentials with a one-line error — the exact
  // "terminal just returns to the prompt" report.
  if (!options.projectId && !options.apiKey && savedProjectId && existing.apiKey) {
    const projectIdForCheck = sanitizeSecret(savedProjectId);
    const candidate = savedSdkKeyFor(existing, projectIdForCheck) ?? sanitizeSecret(existing.apiKey);
    p.log.info(
      `Found saved credentials from a previous sign-in (project ${projectIdForCheck.slice(0, 8)}…).`,
    );
    const checkSpin = p.spinner();
    checkSpin.start('Checking saved credentials…');
    const check = await probe(endpoint, candidate, projectIdForCheck);
    if (check.result === 'ingest-only') {
      checkSpin.stop('Saved ingest key still works.');
      savedApiKey = candidate;
    } else if (check.result === 'mcp') {
      checkSpin.stop("Saved key can read reports, so it can't go into your app's env — paste an ingest-only key below.");
    } else if (check.result === 'invalid') {
      checkSpin.stop('Saved credentials no longer authenticate — enter fresh ones below.');
      savedProjectId = undefined;
    } else {
      checkSpin.stop(`Could not check the saved key (${describeUnsafeSdkKey(check, endpoint)}) — enter one below.`);
    }
  }

  const rawProjectId =
    options.projectId ??
    savedProjectId ??
    (await promptText({
      message: 'Project ID',
      placeholder: 'e.g. bdafa28d-b153-482f-bd4f-42981f3fd3a4',
      hint: projectIdHint(consoleBase),
      validate: (v) =>
        PROJECT_ID_PATTERN.test(v.trim())
          ? undefined
          : 'Expected a UUID — copy it from the Manage apps page or the panel right after you create a project.',
    }));

  const rawApiKey =
    options.apiKey ??
    savedApiKey ??
    (await promptText({
      message: 'API key',
      placeholder: 'mushi_xxxxxxxxxxxx',
      hint: apiKeyHint(consoleBase),
      validate: (v) =>
        API_KEY_PATTERN.test(v)
          ? undefined
          : 'Expected format: mushi_ followed by 10+ alphanumeric characters',
    }));

  const projectId = sanitizeSecret(rawProjectId);
  const apiKey = sanitizeSecret(rawApiKey);

  if (!PROJECT_ID_PATTERN.test(projectId)) {
    throw new MushiCliError(
      'E_INVALID_INPUT',
      `Invalid project ID. Expected a UUID (e.g. bdafa28d-b153-482f-bd4f-42981f3fd3a4) ` +
        `or the proj_* prefixed form. Got: ${redact(projectId)}`,
      `copy it from ${projectIdHint(consoleBase)}`,
    );
  }
  if (!API_KEY_PATTERN.test(apiKey)) {
    throw new MushiCliError(
      'E_INVALID_INPUT',
      `Invalid API key. Expected format: mushi_[A-Za-z0-9_-]{10,}. Got: ${redact(apiKey)}`,
      'copy the whole key, or leave out --api-key and sign in with the browser',
    );
  }
  // A pasted or flag key is headed for the app's env; the saved one was
  // already confirmed ingest-only above.
  if (apiKey !== savedApiKey) {
    await assertUserKeyIsIngestOnly(apiKey, projectId, endpoint, probe);
  }

  return { projectId, sdkKey: apiKey };
}

/**
 * Check the key, and read what the project has seen so far. Uses
 * /v1/sync/ingest-setup: the server records most other calls made with the
 * app's key as a check-in from the app, so the old whoami call here made it
 * say "SDK installed" before the app had ever run.
 */
async function verifyCredentials(
  credentials: WizardCredentials,
  options: InitOptions,
  consoleBase: string,
): Promise<IngestSetupPayload> {
  const endpoint = resolveCloudEndpoint(options.endpoint);
  const spinner = p.spinner();
  spinner.start('Verifying credentials…');

  const result = await apiCall<IngestSetupPayload>('/v1/sync/ingest-setup', {
    apiKey: credentials.sdkKey,
    projectId: credentials.projectId,
    endpoint,
  });

  if (!result.ok && (result.error.code === 'NETWORK_ERROR' || result.error.code === 'TIMEOUT')) {
    // A request that never got an answer says nothing about the key; the
    // old message sent people to re-copy a key that was fine.
    spinner.stop(`Could not reach ${endpoint}.`);
    p.log.error(result.error.message);
    p.log.warn('Setup did NOT complete: nothing was installed and no env vars were written.');
    p.log.info(
      'Check your network, proxy or VPN, or pass --endpoint <url> if you run a self-hosted backend, then re-run `npx mushi-mushi`.',
    );
    throw new MushiCliError('E_NETWORK', `Could not reach the Mushi API at ${endpoint} — nothing was changed.`, 'check your connection, then re-run the same command');
  }

  if (!result.ok) {
    spinner.stop('Credentials could not be verified.');
    p.log.error(result.error?.message ?? 'Authentication failed.');
    // Be explicit about the wizard's state — a bare exit here used to look
    // like a silent success followed by a missing .env.local.
    p.log.warn('Setup did NOT complete: nothing was installed and no env vars were written.');
    p.log.info(
      [
        'To recover:',
        '  • Re-run `npx mushi-mushi` and choose "Sign in with your browser", or',
        `  • Double-check the Project ID / API key in the console: ${cliSetupDeepLink(consoleBase)}`,
      ].join('\n'),
    );
    throw new MushiCliError('E_AUTH_INVALID', 'The project ID or API key was not accepted — nothing was changed.', 're-run without --api-key and sign in with the browser');
  }

  // The API key is the source of truth for which project it belongs to —
  // the server resolves `project_id` from the key and
  // ignores whatever `projectId` the client sent alongside it. A stale saved
  // config (e.g. the key was later rotated for a different project) would
  // otherwise pass verification here and then silently write the WRONG
  // `NEXT_PUBLIC_MUSHI_PROJECT_ID` — reports still land in the key's real
  // project, but every local env var/tool would point at a project that has
  // no data. Self-heal by adopting the authoritative id before it's written.
  if (result.data.project_id && result.data.project_id !== credentials.projectId) {
    p.log.warn(
      `Project ID ${redact(credentials.projectId)} doesn't match this API key's project — using the key's actual project (${result.data.project_name ?? 'unnamed'}) instead.`,
    );
    credentials.projectId = result.data.project_id;
  }

  // These go into the app's env file as NAME=value lines. A line break in one
  // (the project ID comes from the server) would add settings nobody asked for.
  if (![credentials.sdkKey, credentials.projectId, endpoint].every((v) => /^[\x21-\x7e]+$/.test(v))) {
    spinner.stop('The project ID, key or endpoint has characters that cannot go in an env file.');
    throw new Error('Unexpected characters in the project ID, API key or endpoint — nothing was changed.');
  }

  // Not "Connected": whether the app is has its own line in the checklist.
  spinner.stop(`Key works for project ${result.data.project_name || credentials.projectId}`);
  return result.data;
}

/**
 * Strip whitespace, quotes, and any control characters a user might paste by
 * accident. Prevents env-file injection via newlines in a pasted secret.
 * Exported for test coverage of the env-file-injection defense.
 */
export function sanitizeSecret(raw: string): string {
  return raw
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .replace(/[\r\n\0]/g, '');
}

function redact(value: string): string {
  if (value.length <= 8) return '***';
  return `${value.slice(0, 4)}…${value.slice(-2)}`;
}

async function promptText(opts: {
  message: string;
  placeholder?: string;
  /** Shown BEFORE the prompt so the user knows where to look. */
  hint?: string;
  validate?: (value: string) => string | undefined;
}): Promise<string> {
  // Show the hint before the prompt — it tells users where to find the value.
  if (opts.hint) p.log.info(opts.hint);
  const value = await p.text({
    message: opts.message,
    placeholder: opts.placeholder,
    // @clack/prompts v1 widened the validate input to `string | undefined`
    // (the previous v0.x API guaranteed a string). Guard the empty case
    // explicitly so the rest of the pipeline keeps its `string` invariant.
    validate: (v) => {
      const clean = sanitizeSecret(v ?? '');
      if (clean.length === 0) return 'Required';
      return opts.validate ? opts.validate(clean) : undefined;
    },
  });
  if (p.isCancel(value)) {
    p.cancel('Aborted.');
    process.exit(0);
  }
  return value;
}

async function installPackages(
  pm: PackageManager,
  packages: string[],
  cwd: string,
): Promise<WizardEvidence['install']> {
  const command = installCommand(pm, packages);
  const spinner = p.spinner();
  spinner.start(`Installing ${packages.join(', ')} via ${pm}…`);

  try {
    await runCommand(pm, packages, cwd);
    spinner.stop(`Installed ${packages.join(', ')}`);
    return { ok: true, failed: false, command };
  } catch (err) {
    spinner.stop('Install failed. Carrying on with the steps that still work.');
    // Surface only the terse error shape — never leak the full command with
    // secrets that might have landed in argv via --api-key.
    p.log.error(err instanceof Error ? err.name + ': ' + err.message : String(err));
    return { ok: false, failed: true, command };
  }
}

/**
 * Start the package manager without a shell on every platform. On Windows npm,
 * pnpm and yarn are `.cmd` shims that Node refuses to spawn (EINVAL), so
 * windowsInstaller finds the program behind the shim.
 */
function runCommand(pm: PackageManager, packages: string[], cwd: string): Promise<void> {
  const verb = pm === 'npm' ? 'install' : 'add';
  const pathDirs = (process.env.PATH ?? '').split(';');
  const spawnable = windowsInstaller([pm, [verb, ...packages]], process.platform, process.execPath, existsSync, pathDirs);
  if (!spawnable) return Promise.reject(new Error(`could not find ${pm} on this computer`));
  const [command, args] = spawnable;

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: 'inherit',
      shell: false,
      cwd,
      env: process.env,
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${pm} exited with code ${code ?? 'null'}`));
    });
  });
}

/** The three settings the wizard owns, under any framework's prefix. Other MUSHI_* lines are the user's. */
const WIZARD_ENV_LINE =
  /^(?:NEXT_PUBLIC_|NUXT_PUBLIC_|VITE_|EXPO_PUBLIC_|REACT_APP_|PUBLIC_)?MUSHI_(?:PROJECT_ID|API_KEY|API_ENDPOINT)=.*$/gm;

interface EnvPlan {
  file: string;
  content: string;
  /** The wizard's own settings already in the file, which a write replaces. */
  current: string[];
}

/** What a write would do to the env file. Read-only; the dry run and the real run share it. */
function planEnvWrite(cwd: string, framework: Framework): EnvPlan {
  const file = envFileFor(cwd, framework);
  // Read instead of existsSync()-then-read: a missing file is '', with no
  // check-then-use window (CodeQL js/file-system-race).
  let content = '';
  try {
    content = readFileSync(join(cwd, file), 'utf-8');
  } catch {
    content = '';
  }
  return { file, content, current: (content.match(WIZARD_ENV_LINE) ?? []).map((l) => l.trim()) };
}

/** True when every setting the app needs has a value in the file. */
function hasSettings(cwd: string, file: string, envVars: string): boolean {
  let content: string;
  try {
    content = readFileSync(join(cwd, file), 'utf-8');
  } catch {
    return false;
  }
  const lines = content.split(/\r?\n/);
  return envVarNames(envVars).every((name) =>
    lines.some((line) => line.startsWith(`${name}=`) && line.slice(name.length + 1).trim() !== ''),
  );
}

/** The Angular counterpart of writeEnvFile: the whole file is the wizard's, so it is replaced, after asking. */
async function writeAngularSettings(cwd: string, next: string, overwrite: boolean): Promise<{ file: string; changed: boolean }> {
  const file = ANGULAR_SETTINGS_FILE;
  const current = readAngularSettings(cwd);
  if (current === next) {
    p.log.info(`The Mushi Mushi settings in ${file} are already up to date.`);
    return { file, changed: false };
  }
  if (current && !overwrite) {
    const answer = await p.confirm({ message: `${file} already exists. Replace it with the new values?`, initialValue: true });
    if (p.isCancel(answer) || !answer) {
      p.log.info(`Kept ${file}. Re-run and confirm to replace it.`);
      return { file, changed: false };
    }
  }
  mkdirSync(join(cwd, dirname(file)), { recursive: true });
  writeFileSync(join(cwd, file), next);
  p.log.success(current ? `Replaced ${file}${overwrite ? ' without asking' : ''}.` : `Wrote your project ID and key to ${file}`);
  return { file, changed: true };
}

async function writeEnvFile(
  cwd: string,
  newVars: string,
  framework: Framework,
  overwrite: boolean,
): Promise<{ file: string; changed: boolean }> {
  const { file, content, current } = planEnvWrite(cwd, framework);
  if (current.length > 0 && [...current].sort().join('\n') === newVars.split('\n').sort().join('\n')) {
    p.log.info(`The Mushi Mushi settings in ${file} are already up to date.`);
    return { file, changed: false };
  }
  const replaces = envVarNames(current.join('\n')).join(', ');
  if (replaces && !overwrite) {
    const answer = await p.confirm({
      message: `${file} already has ${replaces}. Replace with the new values?`,
      initialValue: true,
    });
    if (p.isCancel(answer) || !answer) {
      p.log.info(`Kept existing env vars in ${file}. Re-run and confirm to overwrite.`);
      return { file, changed: false };
    }
  }

  const kept = replaces
    ? content.replace(WIZARD_ENV_LINE, '').replace(/^# Mushi Mushi\r?$/gm, '').replace(/\n{3,}/g, '\n\n').trimEnd()
    : content.trimEnd();
  writeFileSync(join(cwd, file), `${kept}${kept ? '\n\n' : ''}# Mushi Mushi\n${newVars}\n`);
  p.log.success(
    replaces
      ? `Updated ${file}: replaced ${replaces}${overwrite ? ' without asking' : ''}.`
      : `Wrote env vars to ${file}`,
  );
  warnIfMissingFromGitignore(cwd, file);
  return { file, changed: true };
}

/**
 * Return true when any line in the user's `.gitignore` actually matches the
 * env file we just wrote. Subtle point: `.env` in gitignore does NOT cover
 * `.env.local` — gitignore matches by filename, not prefix. We build a tiny
 * glob matcher (only `*` as wildcard, gitignore's common case) and test each
 * non-comment line. `!`-prefixed negations are treated as "not covered" to
 * stay on the safe side — better a false warning than a silent leak.
 */
export function isEnvFileCoveredByGitignore(gitignoreContent: string, envFile: string): boolean {
  const lines = gitignoreContent
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));

  let covered = false;
  for (const line of lines) {
    if (line.startsWith('!')) {
      if (matchesGitignorePattern(line.slice(1), envFile)) covered = false;
      continue;
    }
    if (matchesGitignorePattern(line, envFile)) covered = true;
  }
  return covered;
}

/**
 * Minimal gitignore-style matcher:
 *   - leading "/" anchors to the root (we always match against a single
 *     filename, so we just strip it)
 *   - trailing "/" means directory-only — does not match a file
 *   - "*" matches any run of characters except "/"
 *   - all other characters are literal
 * Good enough for the half-dozen env-file patterns users actually write.
 */
function matchesGitignorePattern(pattern: string, filename: string): boolean {
  if (pattern.endsWith('/')) return false;
  const normalized = pattern.startsWith('/') ? pattern.slice(1) : pattern;
  const regexSource = normalized
    .split('')
    .map((ch) => (ch === '*' ? '[^/]*' : escapeRegexChar(ch)))
    .join('');
  return new RegExp(`^${regexSource}$`).test(filename);
}

function escapeRegexChar(ch: string): string {
  return /[-/\\^$+?.()|[\]{}]/.test(ch) ? `\\${ch}` : ch;
}

function warnIfMissingFromGitignore(cwd: string, envFile: string): void {
  const gitignorePath = join(cwd, '.gitignore');
  if (!existsSync(gitignorePath)) {
    p.log.warn(`No .gitignore found — make sure ${envFile} is not committed.`);
    return;
  }
  const content = readFileSync(gitignorePath, 'utf-8');
  if (!isEnvFileCoveredByGitignore(content, envFile)) {
    p.log.warn(`${envFile} is not in .gitignore — add it before committing.`);
  }
}

/**
 * The CLI config after a wizard run. The private key slot gets the CLI key;
 * when this run only learned an ingest key, a key already saved for the same
 * project is kept (it may carry mcp:read the ingest key lacks). The ingest
 * key is saved too, bound to its project, so the next run can reuse it
 * without a browser sign-in.
 */
export function planCliConfigUpdate(
  existing: CliConfig,
  credentials: WizardCredentials,
  endpoint: string,
): CliConfig {
  const keepSavedKey = existing.projectId === credentials.projectId && Boolean(existing.apiKey);
  const apiKey = credentials.cliKey ?? (keepSavedKey ? existing.apiKey : credentials.sdkKey);
  return {
    ...existing,
    apiKey,
    projectId: credentials.projectId,
    endpoint,
    sdkKey: { projectId: credentials.projectId, key: credentials.sdkKey },
  };
}

function persistCliConfig(credentials: WizardCredentials, endpoint: string): void {
  const existing = loadConfig(undefined, { endpoint });
  const next = planCliConfigUpdate(existing, credentials, endpoint);
  saveConfig({ ...next, apiKeyEndpoint: endpoint });
  // loadConfig() prefers the OS keychain over the file, so a key that changed
  // here has to land in the keychain too or the next command reads the old one.
  if (next.apiKey && next.apiKey !== existing.apiKey) {
    trySaveKeyToKeychain(next.apiKey, activeProfileName(), endpoint);
  }
}

/**
 * Fire-and-forget setup-funnel signal. The server emits every earlier funnel
 * step itself (cli_auth_started → cli_key_minted), but only the CLI knows the
 * wizard actually finished writing env + config — without this, "approved in
 * browser but wizard never completed" failures are invisible in the funnel.
 * Opt out with MUSHI_NO_TELEMETRY=1. Never blocks or fails the wizard.
 */
function emitWizardFunnelEvent(
  credentials: WizardCredentials,
  endpoint: string,
  event: 'wizard_env_written',
  metadata: Record<string, unknown> = {},
): void {
  // The key goes in the headers: never over plain http:// to another machine.
  if (process.env.MUSHI_NO_TELEMETRY || insecureEndpointReason(endpoint)) return;
  void fetch(`${endpoint.replace(/\/$/, '')}/v1/cli/funnel`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Mushi-Api-Key': credentials.sdkKey,
      'X-Mushi-Project': credentials.projectId,
    },
    body: JSON.stringify({ event, source: 'cli', metadata }),
    signal: AbortSignal.timeout(4000),
  }).catch(() => {
    /* best-effort */
  });
}

/**
 * Where the init snippet goes for a framework: the injectable entry file that
 * exists, or the file named in the snippet's first comment for a human to
 * edit. Read-only; the caller decides whether to write `next`.
 */
export type SnippetPlan =
  | {
      kind: 'inject';
      /** Path relative to the app root, e.g. `src/main.ts`. */
      file: string;
      abs: string;
      /** The file's content with the marker block added or refreshed. */
      next: string;
      alreadyInjected: boolean;
      /** The block is already there and up to date: nothing to write. */
      unchanged: boolean;
      /** The visit settings the block carries: kept from the old one, or the answer of this run. */
      settings: readonly SnippetSetting[];
    }
  /** The app already imports the SDK (a starter, or a hand-made setup): nothing to add. */
  | { kind: 'present'; file: string; /** Imported, but nothing starts it. */ unused?: true; layout?: LayoutStep }
  | {
      kind: 'manual';
      /** Where to paste the snippet, from its first comment line. */
      target: string;
      /** Next.js: the second edit, without which no button shows. */
      layout?: LayoutStep;
    };

/**
 * The file a framework's snippet says it belongs in ("src/main.tsx",
 * "app/providers.tsx (or pages/_app.tsx …)"), from its first `//` comment.
 * @internal Exported for tests only.
 */
export function snippetTarget(framework: Framework, cwd?: string): string {
  const comment = framework
    .snippet()
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.startsWith('//'));
  const text = comment?.replace(/^\/\/\s*/, '').trim();
  if (!text) return 'your app entry file';
  return cwd ? existingEntryVariant(cwd, text) : text;
}

/**
 * "src/main.tsx" in a JavaScript app is really src/main.jsx (or .js): name the
 * file that exists, so the wizard never points at one the app does not have.
 */
function existingEntryVariant(cwd: string, target: string): string {
  const m = /^(\S+?)\.(tsx|ts|jsx|js)(\s.*)?$/.exec(target);
  if (!m || existsSync(join(cwd, `${m[1]}.${m[2]}`))) return target;
  for (const ext of ['tsx', 'jsx', 'ts', 'js']) {
    if (ext !== m[2] && existsSync(join(cwd, `${m[1]}.${ext}`))) return `${m[1]}.${ext}${m[3] ?? ''}`;
  }
  return target;
}

/**
 * Plan the snippet edit with the same idempotent marker injection for every
 * mode. Only frameworks in ENTRY_CANDIDATES (a plain top-of-file import) are
 * ever edited; JSX providers have to wrap the render tree, which stays a
 * human edit.
 */
export async function planSnippetInjection(
  cwd: string,
  framework: Framework,
  answered: readonly SnippetSetting[] = [],
): Promise<SnippetPlan> {
  if (framework.id === 'next') {
    const use = await findSdkUse(cwd, 'next');
    const layout = (await nextLayoutStep(cwd)) ?? undefined;
    return use ? { kind: 'present', file: use.file, layout } : { kind: 'manual', target: layout?.providers ?? snippetTarget(framework, cwd), layout };
  }
  const candidates = ENTRY_CANDIDATES[framework.id] ?? [];
  const imported = await findSdkImport(cwd);
  const { readFile } = await import('node:fs/promises');
  for (const rel of candidates) {
    const abs = join(cwd, rel);
    let source: string;
    try {
      source = await readFile(abs, 'utf8');
    } catch {
      continue;
    }
    // A second init next to the app's own one would start the SDK twice.
    if (imported && !source.includes(MUSHI_MARKER_START)) break;
    const old = markerBlock(source);
    const settings = old === null ? answered : visitSettingsIn(old);
    const next = injectSnippet(source, snippetWith(framework, settings));
    return {
      kind: 'inject',
      file: rel,
      abs,
      next,
      alreadyInjected: source.includes(MUSHI_MARKER_START),
      unchanged: next === source,
      settings,
    };
  }
  const use = await findSdkUse(cwd, framework.id);
  if (use) return { kind: 'present', file: use.file, ...(use.used ? {} : { unused: true as const }) };
  return { kind: 'manual', target: snippetTarget(framework, cwd) };
}

/** What happened to the init snippet, for the next-steps checklist. */
export type SnippetOutcome =
  | { kind: 'written' | 'present'; file: string; unused?: true; layout?: LayoutStep }
  | { kind: 'manual'; target: string; layout?: LayoutStep };

/**
 * Put the init snippet in the entry file when that is safe (see
 * planSnippetInjection). Interactive runs ask first; `--yes` runs apply it
 * without asking, since the edit is a marker block a re-run replaces. When
 * nothing can be edited, say exactly which file to paste into.
 * @internal Exported for tests only.
 */
export async function applySnippetPlan(
  plan: SnippetPlan,
  opts: { yes: boolean; confirm: (message: string) => Promise<boolean> },
): Promise<SnippetOutcome> {
  if (plan.kind === 'manual') return plan;
  if (plan.kind === 'present') {
    p.log.info(
      plan.layout
        ? `${plan.file} has the code of Mushi Mushi, but ${plan.layout.file} does not use it yet.`
        : plan.unused
          ? `${plan.file} imports Mushi Mushi, but nothing starts it yet. The code for that is below.`
          : `${plan.file} already uses Mushi Mushi, so your code was left alone.`,
    );
    return plan;
  }
  if (plan.unchanged) {
    p.log.info(`The Mushi Mushi init block in ${plan.file} is already up to date.`);
    return { kind: 'written', file: plan.file };
  }
  if (!opts.yes) {
    const ok = await opts.confirm(
      plan.alreadyInjected
        ? `Refresh the Mushi Mushi init block in ${plan.file}?`
        : `Add the Mushi Mushi init snippet to ${plan.file}? (wrapped in markers; re-runs update in place)`,
    );
    if (!ok) return { kind: 'manual', target: plan.file };
  }
  const { writeFile } = await import('node:fs/promises');
  await writeFile(plan.abs, plan.next, 'utf8');
  p.log.success(
    `${plan.alreadyInjected ? 'Updated' : 'Added'} the Mushi Mushi init block in ${plan.file}${opts.yes ? ' without asking' : ''}`,
  );
  return { kind: 'written', file: plan.file };
}

/** What the app's own code says about visits, for the last line of a run that changes nothing there. */
async function visitSettingsOf(cwd: string, file: string): Promise<SnippetSetting[]> {
  const { readFile } = await import('node:fs/promises');
  return visitSettingsIn(await readFile(resolve(cwd, file), 'utf8').catch(() => ''));
}

/**
 * Offer (or, with `--yes`, make) the snippet edit. JSX-provider frameworks
 * are never auto-edited: the snippet must wrap the user's render tree, and
 * rewriting that is riskier than a copy-paste. `mushi doctor` verifies
 * either way via its "SDK init snippet wired" check.
 */
async function maybeInjectSnippet(
  cwd: string,
  framework: Framework,
  options: InitOptions,
  installFailed: boolean,
): Promise<{ outcome: SnippetOutcome; settings: readonly SnippetSetting[] }> {
  let plan = await planSnippetInjection(cwd, framework);
  let settings = plan.kind === 'inject' ? plan.settings : plan.kind === 'present' ? await visitSettingsOf(cwd, plan.file) : [];
  // Only a new app is asked. One that already has the SDK keeps what it has.
  const isNew = plan.kind === 'manual' || (plan.kind === 'inject' && !plan.alreadyInjected);
  if (isNew && countsVisits(framework.id)) {
    // Nobody answered means nobody said yes: visits stay off until the owner records some (ADR 0156).
    const count = !options.yes && isInteractive() ? ((await askCountVisits(framework.id)) ?? false) : false;
    const dir = installedDir(cwd, framework.packageName);
    settings = [visitsSetting(count, framework.id, dir && (readPackageJson(dir)?.version ?? ''))];
    plan = await planSnippetInjection(cwd, framework, settings);
  }
  if (installFailed && plan.kind === 'inject' && !plan.alreadyInjected) {
    p.log.warn(`Left ${plan.file} alone: importing a package that is not installed would break your app.`);
    return { outcome: { kind: 'manual', target: plan.file }, settings };
  }
  const outcome = await applySnippetPlan(plan, {
    yes: Boolean(options.yes) || !isInteractive(),
    confirm: async (message) => {
      const answer = await p.confirm({ message });
      return !p.isCancel(answer) && Boolean(answer);
    },
  });
  if (outcome.kind === 'manual' && (options.yes || !isInteractive())) {
    // The one edit left for a human (or the AI editor that ran --yes).
    p.log.info(
      outcome.layout
        ? `Two edits left: both are below (${outcome.target}, then ${outcome.layout.file}).`
        : `One edit left: paste the "Add this to your app" snippet below (${outcome.target}).`,
    );
  }
  return { outcome, settings };
}

function printNextSteps(
  framework: Framework,
  snippet: SnippetOutcome = { kind: 'manual', target: snippetTarget(framework) },
  settings: readonly SnippetSetting[] = [],
  ownServer = false,
): void {
  if (snippet.kind !== 'present' || snippet.unused) {
    const code = snippetWith(framework, settings, ownServer);
    p.note(
      // Name the file this app needs: a new `app` folder next to `src/app` would hide every page of it.
      snippet.layout ? code.replace(/^\/\/ .*/, `// ${snippet.layout.providers}`) : code,
      snippet.kind === 'written' ? `Added to ${snippet.file}:` : 'Add this to your app:',
    );
  }
  if (snippet.layout) p.note(snippet.layout.code, 'The button does not show until you do this:');

  p.log.info('To let your editor read the reports: npx mushi-mushi setup');
}

async function maybeOfferConnect(
  credentials: WizardCredentials,
  options: InitOptions,
  ignoreSeenAt: string | null,
): Promise<IngestSetupPayload | null> {
  if (options.yes) return null;

  const answer = await p.confirm({
    message:
      'Set up Cursor and wait for your app to check in? (writes .cursor/mcp.json and a short note in AGENTS.md or CLAUDE.md; waits up to 2 minutes while you start your app)',
    initialValue: false,
  });
  if (p.isCancel(answer) || !answer) return null;

  const endpoint = resolveCloudEndpoint(options.endpoint);
  try {
    const { runConnect } = await import('./connect.js');
    // persistCliConfig already chose the private key; hand connect the same
    // one so it does not overwrite it, and the ingest key for the env.
    const saved = loadConfig(undefined, { endpoint });
    const result = await runConnect(
      {
        apiKey: saved.apiKey ?? credentials.sdkKey,
        sdkKey: credentials.sdkKey,
        projectId: credentials.projectId,
        endpoint,
        cwd: options.cwd,
        // The wizard has just written them, or was told to keep the old ones.
        writeEnv: false,
        wireIde: true,
        wait: true,
        ignoreSeenAt,
      },
      saved,
    );
    for (const line of result.messages) p.log.message(line);
    return result.heartbeat?.payload ?? null;
  } catch (err) {
    p.log.warn(err instanceof Error ? err.message : String(err));
    // The key comes from the CLI config persistCliConfig just wrote, so it never lands in shell history.
    p.log.info(
      `You can run it yourself: npx mushi-mushi connect --project-id ${credentials.projectId} --endpoint ${endpoint} --write-env --wire-ide --wait`,
    );
    return null;
  }
}

/**
 * Close the loop: send a report through the public ingest endpoint. At a
 * terminal the person is asked what is wrong in their app: an answer goes in
 * as their own report and its diagnosis is printed; Enter sends the marked
 * test report instead, as `--yes` and CI do without asking. Either goes
 * straight from this process, so it proves the key and the server, never the
 * SDK in the app; the wording here and in the checklist says so.
 */
async function maybeSendReport(
  credentials: WizardCredentials,
  options: InitOptions & { endpoint?: string; consoleBase?: string },
  before: IngestSetupPayload,
  hasButton: boolean,
): Promise<WizardEvidence['report']> {
  const hasReports = before.steps?.some((s) => s.id === 'first_report_received' && s.complete) ?? false;
  const notSent = hasReports
    ? { received: true, detail: 'this project already has reports' }
    : { received: false, detail: 'run `npx mushi-mushi test`' };
  if (options.sendTestReport === false) return notSent;

  const endpoint = normalizeEndpoint(resolveCloudEndpoint(options.endpoint));
  const consoleBase = options.consoleBase ?? resolveConsoleUrlSync(options.cwd);
  const ask = options.sendTestReport !== true && !options.yes && isInteractive() && !/^(?:true|1)$/i.test(process.env.CI ?? '');
  const own = ask ? await askWhatIsWrong(endpoint) : '';
  if (own === null) return notSent;

  const spinner = p.spinner();
  spinner.start(own ? 'Sending your report…' : 'Sending a test report from this terminal…');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TEST_REPORT_FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(`${endpoint}/v1/reports`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'X-Mushi-Api-Key': credentials.sdkKey,
        'X-Mushi-Project': credentials.projectId,
        'X-Mushi-Cli-Version': MUSHI_CLI_VERSION,
      },
      body: JSON.stringify({
        projectId: credentials.projectId,
        ...(own
          ? // The person's own report: a mark of its own, so the server gives it the full diagnosis.
            { description: own, category: 'bug', metadata: { source: 'cli_wizard_own' } }
          : {
              description: 'Test report from the mushi-mushi setup wizard',
              category: 'other',
              // Never the project's first real report or its activation (first-report.ts).
              metadata: { source: 'cli_wizard' },
            }),
        reporterToken: `wizard-${randomUUID()}`,
        createdAt: new Date().toISOString(),
        environment: {
          url: 'cli://wizard',
          userAgent: `mushi-wizard/${process.platform}-${process.arch}`,
          platform: process.platform,
          language: 'en',
          viewport: { width: 0, height: 0 },
          referrer: '',
          timestamp: new Date().toISOString(),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
      }),
    });

    if (!res.ok) {
      spinner.stop(`${own ? 'Your report was not accepted' : 'Test report rejected'} (HTTP ${res.status}).`);
      p.log.warn(
        res.status === 401 || res.status === 403
          ? 'Credentials did not authenticate — double-check the project ID and API key.'
          : own && res.status === 402
            ? `This app can't take more reports right now, so yours was not saved. See your plan: ${consoleUrl(consoleBase, '/billing')}`
            : own
              ? 'Your report was not saved.'
              : 'Skipping test report.',
      );
      return { received: false, detail: `refused (HTTP ${res.status}); retry with \`npx mushi-mushi test\`` };
    }

    let reportId: string | undefined;
    try {
      const body = (await res.json()) as { data?: { reportId?: string } };
      reportId = body.data?.reportId;
    } catch {
      // non-fatal — fall back to the reports list
    }
    const link = reportsUrl(consoleBase, reportId);
    if (!reportId) {
      spinner.stop('The server answered, but gave no report id.');
      return { received: false, detail: `look for it at ${link}` };
    }
    // Reading the answer has its own time limit; this one was for sending.
    clearTimeout(timer);
    if (own) {
      spinner.stop('Sent.');
      await showDiagnosis(reportId, link, credentials, endpoint, consoleBase, hasButton);
      return { received: true, detail: "your own, sent from this terminal, so it doesn't prove the SDK in your app works" };
    }
    spinner.stop('The server received the test report this terminal sent.');
    p.log.success(`View it at ${link}`);
    return { received: true, detail: "sent from this terminal, so it doesn't prove the SDK in your app works" };
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AbortError';
    spinner.stop(aborted ? 'Timed out reaching the Mushi API.' : 'Could not reach the Mushi API.');
    p.log.warn(err instanceof Error ? err.message : String(err));
    return { received: false, detail: 'could not reach the server; retry with `npx mushi-mushi test`' };
  } finally {
    clearTimeout(timer);
  }
}

/** Wait for the diagnosis of the person's own report and print it. Ctrl-C stops the waiting; the report stays. */
async function showDiagnosis(
  reportId: string,
  link: string,
  credentials: WizardCredentials,
  endpoint: string,
  consoleBase: string,
  hasButton: boolean,
): Promise<void> {
  // The key from this sign-in, or the one an earlier sign-in saved. The app's own key can't read.
  const saved = loadConfig(undefined, { endpoint }).apiKey;
  const apiKey = credentials.cliKey ?? (saved === credentials.sdkKey ? undefined : saved);
  if (!apiKey) {
    p.log.success(diagnosisText({ kind: 'unreadable' }, { endpoint, consoleBase, link, noGithub: false, hasButton }));
    return;
  }
  p.log.info('Looking for the likely cause. This can take up to 30 seconds.');
  installSignalHandlers();
  const done = onInterrupt(() => p.log.info(`Stopped waiting. Your report is saved: ${link}`));
  try {
    const access = { endpoint, apiKey, projectId: credentials.projectId };
    const found = await waitForDiagnosis(access, reportId, getAbortSignal());
    if (found.kind === 'stopped') return;
    const noGithub = found.kind === 'read' && (await githubMissing(access));
    p.log.message(diagnosisText(found, { endpoint, consoleBase, link, noGithub, hasButton }));
  } finally {
    done();
  }
}

/**
 * The "newer version" line, or null. Compares a package with its own latest
 * on npm: the launcher with the launcher, the CLI with the CLI. (Comparing
 * the CLI's 0.x with the launcher's 1.x warned on every run, even @latest.)
 * A dev build has no published version to compare, so it never warns.
 * @internal Exported for tests only.
 */
export async function freshnessHint(
  source: FreshnessSource,
  check: typeof checkFreshness = checkFreshness,
): Promise<string | null> {
  if (!source.version || source.version === '0.0.0-dev') return null;
  const result = await check(source.packageName, source.version);
  if (!result || !result.isOutdated) return null;
  return (
    `A newer version of ${source.packageName} is available: ${result.current} → ${result.latest}. ` +
    `Run \`${source.upgradeCommand}\` to get the newest wizard.`
  );
}

async function printFreshnessHint(source: FreshnessSource = CLI_FRESHNESS_SOURCE): Promise<void> {
  const hint = await freshnessHint(source);
  if (hint) p.log.info(hint);
}

/**
 * True when the CLI config will hold only the app's ingest key, so the
 * stdio MCP server (which reads that config) would start in setup mode.
 * A key kept from an earlier sign-in is assumed to be the login key.
 * @internal Exported for tests only.
 */
export function needsEditorKey(saved: Pick<CliConfig, 'apiKey'>, credentials: WizardCredentials): boolean {
  if (credentials.cliKey) return false;
  return !saved.apiKey || saved.apiKey === credentials.sdkKey;
}

/**
 * Browser sign-in usually mints the editor key in the same approval
 * (mintWizardKeys). A pasted or flag key, a reused ingest key, or a failed
 * CLI mint leaves the CLI config with the ingest key only, and the MCP
 * server then serves 3 docs tools. Interactive runs offer to fix it now with
 * one more approval; `--yes` runs never wait on a second approval and print
 * the one command instead.
 */
async function ensureEditorKey(
  credentials: WizardCredentials,
  options: InitOptions,
  endpoint: string,
): Promise<void> {
  const saved = loadConfig(undefined, { endpoint });
  if (!needsEditorKey(saved, credentials)) return;
  const command = editorKeyCommand(credentials.projectId);
  const why = "Your editor's MCP server needs a key that can read reports; the app's key can only send them.";

  if (options.yes || !isInteractive()) {
    p.log.info(`${why} To get one, run: ${command}`);
    return;
  }
  const answer = await p.confirm({
    message: `${why} Approve one more browser sign-in to make it now?`,
    initialValue: true,
  });
  if (p.isCancel(answer) || !answer) {
    p.log.info(`Later: ${command}`);
    return;
  }
  const key = await mintEditorKey(endpoint, credentials.projectId);
  if (!key) {
    p.log.warn(`No editor key was made. Run it yourself: ${command}`);
    return;
  }
  updateSavedConfig({ apiKey: key, endpoint, apiKeyEndpoint: endpoint });
  trySaveKeyToKeychain(key, activeProfileName(), endpoint);
  credentials.cliKey = key;
  p.log.success('Editor key saved to the CLI config (report:write + mcp:read). Restart your editor to use it.');
}

/** Device sign-in, then one report:write + mcp:read key for `projectId`. Null on any failure. */
async function mintEditorKey(endpoint: string, projectId: string): Promise<string | null> {
  let session;
  try {
    session = await startDeviceAuth(endpoint, ensureClientId(), projectId);
  } catch (err) {
    p.log.warn(err instanceof Error ? err.message : String(err));
    return null;
  }
  try {
    await openInBrowser(session.verification_uri);
  } catch {
    /* best-effort — URL is shown in the banner below */
  }
  printAuthBanner(session.user_code, session.verification_uri);
  const spin = p.spinner();
  spin.start('Waiting for you to approve in the browser…');
  let cliToken: string;
  try {
    cliToken = await waitForCliToken(endpoint, session);
  } catch (err) {
    spin.stop("Browser sign-in didn't complete.");
    p.log.warn(err instanceof Error ? err.message : String(err));
    return null;
  }
  spin.stop('Approved.');
  try {
    return await mintProjectKey(endpoint, cliToken, projectId, {
      scopes: CLI_KEY_SCOPES,
      label: CLI_KEY_LABEL,
    });
  } catch (err) {
    p.log.warn(err instanceof Error ? err.message : String(err));
    return null;
  }
}

const WEB_SAMPLE_BUG = `// In any click handler (every web adapter shares this one SDK instance):
import { Mushi } from 'mushi-mushi'

Mushi.getInstance()?.captureException(new Error('Sample bug from Mushi Mushi setup'))`;

const NODE_SAMPLE_BUG = `// Anywhere in your server code, e.g. a test route:
import { mushi } from './instrument'

await mushi.captureException(new Error('Sample bug from Mushi Mushi setup'))`;

const PLAIN_NODE_SAMPLE_BUG = NODE_SAMPLE_BUG.replace("'./instrument'", "'./instrument.mjs'");

const NATIVE_SAMPLE_BUG = `// In any component inside <MushiProvider>, e.g. a button's onPress:
import { useMushi } from '@mushi-mushi/react-native'

const mushi = useMushi()
mushi.submitReport({ description: 'Sample bug from Mushi Mushi setup', category: 'bug' })`;

const CAPACITOR_SAMPLE_BUG = `// Anywhere after Mushi.configure(...):
import { Mushi } from '@mushi-mushi/capacitor'

await Mushi.report({ description: 'Sample bug from Mushi Mushi setup', category: 'bug' })`;

/** One sample-bug call per framework, using the API that framework's snippet sets up. */
const SAMPLE_BUG_SNIPPETS: Record<FrameworkId, string> = {
  next: WEB_SAMPLE_BUG,
  react: WEB_SAMPLE_BUG,
  cra: WEB_SAMPLE_BUG,
  remix: WEB_SAMPLE_BUG,
  astro: WEB_SAMPLE_BUG,
  solid: WEB_SAMPLE_BUG,
  vue: WEB_SAMPLE_BUG,
  nuxt: WEB_SAMPLE_BUG,
  svelte: WEB_SAMPLE_BUG,
  sveltekit: WEB_SAMPLE_BUG,
  angular: WEB_SAMPLE_BUG,
  vanilla: WEB_SAMPLE_BUG,
  expo: NATIVE_SAMPLE_BUG,
  'react-native': NATIVE_SAMPLE_BUG,
  capacitor: CAPACITOR_SAMPLE_BUG,
  express: NODE_SAMPLE_BUG,
  fastify: NODE_SAMPLE_BUG,
  hono: NODE_SAMPLE_BUG,
  node: PLAIN_NODE_SAMPLE_BUG,
};

/**
 * The smallest code that sends a real bug report from the user's own app,
 * so the first report they see came from their app, not from this terminal.
 * Printed only: the wizard never adds a page or button to the app.
 */
export function sampleBugSnippet(framework: FrameworkId): string {
  return SAMPLE_BUG_SNIPPETS[framework];
}

/** Inputs for planInitDryRun, gathered with read-only checks. */
export interface DryRunInput {
  cwd: string;
  framework: Framework;
  /** How the framework was chosen. */
  frameworkSource: 'flag' | 'detected';
  pm: PackageManager;
  hasPackageJson: boolean;
  endpoint: string;
  options: Pick<InitOptions, 'projectId' | 'apiKey' | 'skipInstall' | 'sendTestReport' | 'yes'>;
  /** What a previous sign-in saved. Only presence and the project id are used. */
  saved: { projectId?: string; hasKey: boolean };
  snippet: SnippetPlan;
  /** This run would end with a CLI config that cannot read reports (needsEditorKey). */
  editorKeyMissing?: boolean;
}

/**
 * What a real run with the same flags would do, line by line. Reads the env
 * file to tell "add" from "update", and writes nothing. `options.yes` is the
 * effective answer: true in a terminal that cannot ask, as in runInit.
 * @internal Exported for tests only.
 */
export function planInitDryRun(input: DryRunInput): string[] {
  const { framework, options } = input;
  const lines: string[] = [];
  if (!input.hasPackageJson) {
    lines.push('No package.json here: a real run stops (or asks first). Run from your app folder, or pass --cwd.');
  }
  lines.push(
    `Framework: ${framework.label}${input.frameworkSource === 'flag' ? ' (from --framework)' : ' (detected)'}`,
  );

  if (options.projectId && options.apiKey) {
    lines.push('Credentials: use --project-id and --api-key (checked first: the key must be ingest-only).');
  } else if (input.saved.projectId && input.saved.hasKey) {
    lines.push(
      `Credentials: reuse your saved sign-in (project ${input.saved.projectId.slice(0, 8)}…), ` +
        'or open a browser sign-in if those keys no longer work.',
    );
  } else {
    lines.push(
      'Credentials: open a browser sign-in. You approve once; it picks or creates the project and makes ' +
        "two keys: an ingest-only key for the app and a read key for your editor's MCP server.",
    );
  }

  const packages = framework.needsWebPackage ? [framework.packageName, 'mushi-mushi'] : [framework.packageName];
  const command = installCommand(input.pm, packages);
  lines.push(options.skipInstall ? `Install: skipped (--skip-install); you run \`${command}\`` : `Install: ${command}`);

  const asked = options.yes ? ', without asking' : ', after asking';
  const env = planEnvWrite(input.cwd, framework);
  const names = envVarNames(envVarsToWrite('<key>', '<id>', framework, input.endpoint)).join(', ');
  const replaces = envVarNames(env.current.join('\n')).join(', ');
  if (framework.id === 'angular') {
    lines.push(
      readAngularSettings(input.cwd)
        ? `Settings: replace ${ANGULAR_SETTINGS_FILE} with your project ID and key${asked}`
        : `Settings: write your project ID and key to ${ANGULAR_SETTINGS_FILE}`,
    );
  } else {
    lines.push(
      replaces
        ? `Env: update the MUSHI_* lines in ${env.file} (replace ${replaces}; write ${names})${asked}`
        : `Env: add ${names} to ${env.file}`,
    );
  }

  lines.push("CLI config: save the keys to your private CLI config, outside the repo.");

  if (input.editorKeyMissing) {
    lines.push(
      options.yes
        ? "Editor key: not made; print the command that makes one for your editor's MCP server."
        : "Editor key: offer one more browser sign-in to make one for your editor's MCP server.",
    );
  }

  if (input.snippet.kind === 'present') {
    lines.push(
      input.snippet.layout
        ? `Snippet: ${input.snippet.file} is there, but ${input.snippet.layout.file} does not use it yet; you add that by hand.`
        : input.snippet.unused
          ? `Snippet: ${input.snippet.file} imports Mushi Mushi but does not start it; you add the printed code by hand.`
          : `Snippet: ${input.snippet.file} already uses Mushi Mushi; no change.`,
    );
  } else if (input.snippet.kind === 'inject') {
    lines.push(
      input.snippet.unchanged
        ? `Snippet: ${input.snippet.file} already has the init block; no change.`
        : `Snippet: ${input.snippet.alreadyInjected ? 'refresh' : 'add'} the init block in ${input.snippet.file}` +
            asked,
    );
  } else {
    lines.push(`Snippet: not edited automatically; you paste it in (${input.snippet.target}${input.snippet.layout ? `, then ${input.snippet.layout.file}` : ''}).`);
  }

  const isNew = input.snippet.kind === 'manual' || (input.snippet.kind === 'inject' && !input.snippet.alreadyInjected);
  if (isNew && countsVisits(framework.id)) {
    lines.push(
      options.yes
        ? 'Visits: not counted. The snippet says so; you can record some later, from the console.'
        : 'Visits: ask whether to count them, and write the answer into the snippet.',
    );
  }

  if (!options.yes) lines.push('Cursor: offer to write .cursor/mcp.json and a short note in AGENTS.md or CLAUDE.md, and wait for your app to check in.');
  if (options.sendTestReport !== false) {
    lines.push(
      options.yes
        ? 'Test report: send one from this terminal (it checks your key and the server, not your app).'
        : 'Report: ask what is wrong in your app, send your answer and print the likely cause. Enter sends a test report instead.',
    );
  }
  lines.push('Sample bug: print the one call that sends a bug from your own app.');
  return lines;
}

/** `--dry-run`: read-only checks, then the plan. No sign-in, no install, no file writes. */
async function runInitDryRun(cwd: string, options: InitOptions): Promise<void> {
  p.intro('Mushi Mushi setup (dry run)');
  await printFreshnessHint(options.freshness);
  warnIfWorkspaceRoot(cwd);

  const pkg = readPackageJson(cwd);
  const framework = options.framework ? FRAMEWORKS[options.framework] : detectFramework(cwd, pkg);
  // peekConfig, not loadConfig: loadConfig can fix file modes or migrate an
  // old config file, and a dry run must not change anything.
  const config = peekConfig();
  const endpoint = resolveCloudEndpoint(
    firstEndpoint(options.endpoint, process.env.MUSHI_API_ENDPOINT, config.endpoint),
  );
  const unasked = !isInteractive();
  const needsYes = unasked && !canRunUnasked(options);
  if (unasked) options = { ...options, yes: true };
  const lines = planInitDryRun({
    cwd,
    framework,
    frameworkSource: options.framework ? 'flag' : 'detected',
    pm: detectPackageManager(cwd),
    hasPackageJson: Boolean(pkg),
    endpoint,
    options,
    saved: { projectId: config.projectId, hasKey: Boolean(config.apiKey) },
    snippet: await planSnippetInjection(cwd, framework),
    editorKeyMissing: dryRunNeedsEditorKey(config, options, endpoint),
  });
  p.note(lines.map((l) => `• ${l}`).join('\n'), 'A real run would:');
  p.outro(
    needsYes
      ? "Dry run: nothing was changed. This terminal can't answer questions, so set up with --yes; the list above is what it does."
      : 'Dry run: nothing was changed. Run the same command without --dry-run to set up.',
  );
}

/** needsEditorKey for a run that has not happened: the keys it would end with, from the flags and the saved config. */
function dryRunNeedsEditorKey(config: CliConfig, options: InitOptions, endpoint: string): boolean {
  if (options.projectId && options.apiKey) {
    const credentials = { projectId: sanitizeSecret(options.projectId), sdkKey: sanitizeSecret(options.apiKey) };
    return needsEditorKey(planCliConfigUpdate(config, credentials, endpoint), credentials);
  }
  // A browser sign-in makes both keys; a saved key lacks it only when it is the app's own.
  return Boolean(config.projectId && config.apiKey && config.apiKey === savedSdkKeyFor(config, config.projectId));
}

function warnIfWorkspaceRoot(cwd: string): void {
  let hint: WorkspaceHint | null;
  try {
    hint = detectWorkspaceHint(cwd);
  } catch {
    return;
  }
  if (!hint || hint.apps.length === 0) return;

  const hasFrameworkAtCwd = hint.apps.some((app) =>
    isSameDirectory(cwd, resolveWorkspaceAppPath(hint!.root, app.relativePath)),
  );
  if (hasFrameworkAtCwd) return;

  const apps = hint.apps
    .slice(0, 5)
    .map((app) => `  • ${app.relativePath} (${app.framework})`)
    .join('\n');
  p.log.warn(
    `You appear to be at a workspace root (source: ${hint.source}). Mushi will install into the current directory, ` +
      'which has no framework dep. You probably meant one of these sub-packages:\n' +
      `${apps}\n` +
      'Run `mushi init --cwd <path>` — or re-run the wizard from inside that package.',
  );
}

function resolveWorkspaceAppPath(root: string, relativePath: string): string {
  return `${root}/${relativePath}`.replace(/\\/g, '/');
}

function isSameDirectory(a: string, b: string): boolean {
  return a.replace(/\\/g, '/').replace(/\/+$/, '') === b.replace(/\\/g, '/').replace(/\/+$/, '');
}
