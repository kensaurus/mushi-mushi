// SPDX-License-Identifier: MIT
/**
 * mushi-ux — run your coding agent over every screen of a running app,
 * keep the measured improvements, and watch it happen.
 *
 * `mushi-ux` alone prints the list of commands with an example each (cli-help.ts).
 *
 *   mushi-ux login    --url http://localhost:5173        (once, headed; the checks reuse it)
 *   mushi-ux discover --url http://localhost:5173        (list screens, no agent)
 *   mushi-ux audit --url https://app.example.com/admin --profile-dir ~/.playwright-cli-profiles/app
 *                                                        (find UX bugs on signed-in screens, file reports)
 *   mushi-ux scorecard --url https://app.example.com/admin/ --profile-dir ~/.playwright-cli-profiles/app --file
 *                                                        (score every page 1-10 on a written rubric, file the root causes)
 *   mushi-ux upload ./captures --platform android --device "Pixel 8"
 *                                                        (score screenshots a native driver made on the same rubric)
 *   mushi-ux fresh-eyes --url https://example.com --goal "get my first bug explained"
 *                                                        (a first-time visitor: time the path, file what stops them)
 *   mushi-ux clips --url https://example.com --release <id> --flow "signup:/,/signup"
 *                                                        (record short flow clips into a release kit; opt-in, capped)
 *   mushi-ux run --dev "pnpm dev --port {port}" --agent claude-code
 *   mushi-ux ui                                          (studio: pick agent, model, skill; watch runs)
 *   mushi-ux open <runId>                                (dashboard for a past run)
 *
 * Shebang comes from tsup (`tsup.config.ts`).
 */

import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { Command, CommanderError, InvalidArgumentError, Option } from 'commander'
import { chromium } from 'playwright'
import { AGENTS, type AgentName } from './agents.js'
import { AUDIT_FILE_CAP, auditHome, fileFindings, findingLines, runAudit, writePending, type ReviewVia } from './audit.js'
import { openSession } from './capture.js'
import { parseCaptureRequest } from './capture-request.js'
import { installPlaywrightBrowsers, withBrowserInstall } from './browser-install.js'
import { runCaptureRequest } from './capture-signed-in.js'
import { dress, usageError, usageExitCode } from './cli-help.js'
import { endRuns, type GoingRun } from './end-runs.js'
import { CLIP_LIMITS, DEFAULT_CLIP_VIEWPORT, effectiveClipCaps, fetchClipCaps, parseFlow, recordClips, uploadClips, type ClipFlow } from './clips.js'
import { startDashboard, startStudio, type LaunchInput } from './dashboard.js'
import { discover } from './discover.js'
import { isSafeSelector } from './ignore.js'
import { DEFAULT_CURSOR_REVIEW_MODEL } from './checker.js'
import { CHARTERS, runExplore, type CharterName } from './explore.js'
import { hasSuccessCheck, presetFor, runFreshEyes, type SuccessCheck } from './fresh-eyes.js'
import { fileFreshEyesFindings, mintTestAccount, syncFreshEyes, writeTimeline } from './fresh-eyes-report.js'
import { literalPattern, parseStdinRequest, readStdin, stepsFor, syncsToConsole } from './fresh-eyes-request.js'
import { runTerminalSetup } from './fresh-eyes-terminal.js'
import { loadPresets } from './fresh-eyes-presets.js'
import { DEFAULT_JUDGE_MODEL } from './judge.js'
import {
  DEFAULT_SCORECARD_MODEL,
  DEFAULT_SCORECARD_VIEWPORT,
  fileScorecard,
  localScorer,
  runScorecard,
  scorecardContext,
  scorecardRunId,
  serverScorer,
  syncScorecard,
  uploadAllShots,
  type ScoreVia,
} from './scorecard.js'
import { topCauses, typicalScore } from './scorecard-rubric.js'
import { UPLOAD_PLATFORMS, UPLOAD_SOURCES, uploadCaptures, type UploadPlatform, type UploadSource } from './upload.js'
import { inTyped, moreThanZero, mustAnswer, plainError, typedAs, viewportNames, webAddress, wholeNumber } from './plain-errors.js'
import { loginProfile, parseChannel, profileDirFor, sendingProfile, signedInProfile } from './profile.js'
import { agentAccount, studioOptions } from './launcher.js'
import { listModels } from './models.js'
import { DEFAULT_SKILLS_REPO, listSkills, resolveSkill, resolveSkillChain } from './skills.js'
import { startLoop, type LoopEvent, type LoopOptions } from './loop.js'
import { isRunAlive, resumeSettings, type ResumeSettings } from './resume.js'
import { loadState, runDir, saveState } from './state.js'
import { openRunPullRequest } from './pr.js'
import { run } from './proc.js'
import { consoleBaseUrl, startSync, syncConfigFromEnv, syncProjectMismatch } from './sync.js'
import { SignInError } from './sign-in.js'
import { repoRootOf } from './worktree.js'

/** Open a URL in the default browser, best effort. */
function openInBrowser(url: string): void {
  const [cmd, args]: [string, string[]] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '""', url.replace(/&/g, '^&')]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]]
  spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true }).on('error', () => undefined).unref()
}

/** This tool's version, read from its own package.json (one folder up in the package and in the source). */
const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version

/** How the person started this tool: what every "type this next" line begins with. */
const AS = typedAs()
/** Progress on stderr, with the commands in it as the person types them. */
const progress = (m: string) => void process.stderr.write(`  ${inTyped(m, AS)}\n`)

/** `mushi ux` hands its login on for --sync, --file and the studio only; the rest reads these two. */
const SET_KEYS = `make a key in the console (${consoleBaseUrl()}) and set MUSHI_API_KEY and MUSHI_PROJECT_ID in this terminal`
const NOT_FILING = 'You are not signed in to Mushi Mushi, so the findings are kept in a file, not filed. To file them: `npx mushi-mushi login`, then the same command with `npx mushi-mushi ux`.'

/** The signed-in browser for a command, or a line that says the app is seen signed out. */
function browserFor(o: { url: string; profile?: boolean; profileDir?: string; channel?: string }): ReturnType<typeof signedInProfile> {
  const found = signedInProfile(o.url, o)
  if (found?.saved) console.error(`Using the sign-in you saved for ${new URL(o.url).origin} (--no-profile looks at it signed out).`)
  else if (!found && o.profile !== false) console.error(inTyped(`Looking at ${new URL(o.url).origin} signed out. To check the pages behind a sign-in, sign in once first: mushi-ux login --url ${new URL(o.url).origin}`, AS))
  return found
}

/** The same for a command whose pictures or words leave this computer: a saved sign-in is used only when asked for. */
function browserForSending(o: { url: string; signedIn?: boolean; profileDir?: string; channel?: string }): ReturnType<typeof signedInProfile> {
  const { browser, say } = sendingProfile(o.url, o)
  if (say) console.error(inTyped(say, AS))
  return browser
}

/** One command at a time: Windows PowerShell knows no `&&`. */
const FIRST_COMMIT = 'git add . , git commit -m "Start" (with node_modules and .env in .gitignore)'

/** The git repository this folder is in; a repair run works on a branch of it. */
async function repoHere(): Promise<string> {
  const here = process.cwd()
  try {
    return await repoRootOf(here)
  } catch (err) {
    const why = (err as Error).message
    if (/dubious ownership/i.test(why)) throw err
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Git is not installed, and repairs are kept on a git branch. Install it from https://git-scm.com, open a new terminal, then run the same command again.', { cause: err })
    throw new Error(`${here} is not in a git repository, and repairs are kept on a git branch. Go to your app's folder (cd <folder>) and run the same command again. If the app has no git yet, type these in its folder, one at a time: ${FIRST_COMMIT.replace('git add', 'git init, git add')}`, { cause: err })
  }
}

/** A run branches from a commit, so a repository without one cannot start. */
async function mustHaveCommit(repoRoot: string): Promise<void> {
  const r = await run('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: repoRoot, timeoutMs: 30_000 })
  if (r.exitCode !== 0) throw new Error(`${repoRoot} has no commit yet, and repairs start from your last commit. Make one first, one line at a time: ${FIRST_COMMIT}`)
}

/** Runs saved in this repository, newest first. */
function savedRuns(repoRoot: string): string[] {
  const dir = join(repoRoot, '.mushi', 'ux')
  return existsSync(dir) ? readdirSync(dir).filter((id) => existsSync(join(dir, id, 'state.json'))).sort().reverse() : []
}

/** Stops with a sentence when another program has the port. */
async function mustBeFree(port: number): Promise<void> {
  if (!port) return
  await new Promise<void>((resolve, reject) => {
    const probe = createServer()
    probe.once('error', () => reject(new Error(`Port ${port} is in use or not allowed. Leave out --port to get a free one, or name another.`)))
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve()))
  })
}

const collect = (v: string, prev: string[]) => [...prev, v]

type RunSettings = Omit<LoopOptions, 'repoRoot' | 'signal' | 'events'>

/** Loop options from the settings a run saved when it started, so a resume needs only its id. */
function settingsFromSaved(saved: ResumeSettings, runId: string): RunSettings {
  const o = saved.options
  if (!(o.agent in AGENTS)) throw new Error(`Run ${runId} used the agent ${o.agent}, which this version does not know.`)
  return {
    resumeRunId: runId,
    agent: o.agent as AgentName,
    model: o.model,
    devCommand: o.devCommand,
    installCommand: o.installCommand,
    startPaths: o.startPaths,
    crawl: o.crawl,
    iterations: o.iterations,
    maxSurfaces: o.maxSurfaces,
    agentTimeoutMs: o.agentTimeoutMs,
    skill: saved.skill,
    allow: o.allow,
    ignore: o.ignore,
    judgeModel: o.judgeModel ?? null,
    loginUrl: o.loginUrl ?? null,
    profileDir: o.loginUrl ? profileDirFor(o.loginUrl) : undefined,
    sync: o.sync,
    steps: o.steps,
    checker: o.checker ?? null,
    keepInvisible: o.keepInvisible,
  }
}
const collectSelector = (v: string, prev: string[]) => {
  if (!isSafeSelector(v.trim())) throw new InvalidArgumentError('Not a usable CSS selector (no { } < > ; or backslash, at most 200 characters).')
  return [...prev, v.trim()]
}

const program = new Command()
  .name('mushi-ux')
  .description('Find and repair what is wrong on the screens of your app.')
  .version(VERSION)

program
  .command('login')
  .description('Open a browser window to sign in to your app once; later runs reuse the session.')
  .requiredOption('--url <url>', 'Your app, e.g. http://localhost:5173', webAddress)
  .action(async (o: { url: string }) => {
    await mustAnswer(o.url)
    const ctx = await withBrowserInstall(() => chromium.launchPersistentContext(profileDirFor(o.url), { headless: false }))
    const closed = new Promise<void>((r) => ctx.on('close', () => r()))
    const page = ctx.pages()[0] ?? (await ctx.newPage())
    console.log('A browser window is open. Sign in to your app there, then close the window.')
    await page.goto(o.url).catch((err: Error) => {
      // Closing the window early is how a person says "done".
      if (!/has been closed/i.test(err.message)) throw err
    })
    await closed
    console.log(inTyped(`Saved on this computer only. Next: mushi-ux audit --url ${o.url}`, AS))
  })

program
  .command('discover')
  .description('List the screens (pages, tabs, dialogs) the loop would work on. Nothing is edited.')
  .requiredOption('--url <url>', 'Running app, e.g. http://localhost:5173', webAddress)
  .option('--path <path>', 'Start path (repeatable)', collect, [])
  .option('--allow <rule>', 'Allow a non-GET request that only reads, e.g. "POST /rest/v1/rpc/*" (repeatable)', collect, [])
  .option('--ignore <selector>', 'CSS selector that is not part of the app: hidden in screenshots, skipped by checks (repeatable)', collectSelector, [])
  .option('--max-pages <n>', 'Stop after this many pages', wholeNumber(1), '40')
  .option('--src <dir>', 'Read routes from this source directory (default: the current directory)', '.')
  .option('--no-profile', 'Ignore the signed-in session from `login`')
  .option('--profile-dir <dir>', 'Reuse this cached, signed-in browser profile (e.g. ~/.playwright-cli-profiles/<app>) instead of the `login` one')
  .option('--channel <name>', 'Browser build for --profile-dir: chrome (default; the profile was made by Google Chrome) or chromium', parseChannel)
  .action(async (o: { url: string; path: string[]; allow: string[]; ignore: string[]; maxPages: string; src: string; profile: boolean; profileDir?: string; channel?: string }) => {
    await mustAnswer(o.url)
    const cached = signedInProfile(o.url, o)
    const start = new URL(o.url)
    const skipped: string[] = []
    const session = await openSession({
      profileDir: cached?.profileDir,
      channel: cached?.channel,
      allow: o.allow,
      ignore: o.ignore,
    })
    try {
      const surfaces = await discover(session, {
        baseUrl: o.url,
        // `--url http://localhost:3000/app` starts at /app, not at the home page.
        startPaths: o.path.length ? o.path : [start.pathname + start.search],
        sourceDir: o.src,
        maxPages: Number(o.maxPages),
        onProgress: (m) => {
          if (m.startsWith('skipped ')) skipped.push(m)
          progress(m)
        },
      })
      if (!surfaces.length) {
        const why = skipped[0]
        const net = why ? /net::ERR_\w+/.exec(why) : null
        throw new Error(net ? plainError(new Error(`${net[0]} at ${o.url}`)) : `No page could be opened at ${o.url}.${why ? ` First: ${why}.` : ''} Open it in your own browser to see whether it loads.`)
      }
      for (const s of surfaces) console.log(`${s.kind.padEnd(6)} ${s.path}${s.steps.length ? ' › ' + s.steps.map((x) => x.label).join(' › ') : ''}`)
      console.log(`\n${surfaces.length} screen(s). Blocked ${session.guard.blocked.length} write request(s) while exploring.`)
      const signIn = (path: string) => /\/(log-?in|sign-?in|auth)\b/i.test(path)
      const bare = (path: string) => path.replace(/\/(?=\?|$)/, '')
      if (surfaces.some((s) => signIn(s.path)) && !signIn(start.pathname) && !surfaces.some((s) => bare(s.path) === bare(start.pathname + start.search))) {
        console.log(inTyped(`${o.url} opens the sign-in page, so what is behind it is not listed. Sign in once with \`mushi-ux login --url ${start.origin}\`, then run the same command again.`, AS))
      }
    } finally {
      await session.close()
    }
  })

program
  .command('run')
  .description('Create a worktree, start your dev server in it, and run the agent screen by screen.')
  .option('--dev <command>', 'Dev server command; {port} is replaced, PORT is also set. e.g. "pnpm dev --port {port}". Not needed with --resume.')
  .addOption(new Option('--agent <name>', 'Coding agent').choices(Object.keys(AGENTS)).default('claude-code'))
  .option('--model <id>', 'Model for the agent; `mushi-ux models --agent <name>` lists what your account has')
  .option('--path <path>', 'A page to work on (repeatable); with --path, only those pages and the tabs and dialogs they open', collect, [])
  .option('--crawl', 'With --path: also follow links from those pages')
  .option('--steps', 'Plan each screen into small steps first, then make one step per attempt (--iterations caps the steps)')
  .option('--iterations <n>', 'Attempts per screen', wholeNumber(1), '2')
  .option('--max-surfaces <n>', 'Screens to work on', wholeNumber(1), '10')
  .option('--timeout <minutes>', 'Time box per agent attempt', moreThanZero, '10')
  .option('--skill <names|path>', 'Skill to apply: a name from the skills package, several names comma-separated to chain them in order, or a SKILL.md / skill folder')
  .option('--skills-repo <repo>', 'Where skill names come from: npm:@scope/pkg[@version] or owner/repo[@ref] on GitHub', DEFAULT_SKILLS_REPO)
  .option('--base <ref>', 'Branch the run from this ref (e.g. origin/main) instead of HEAD', 'HEAD')
  .option('--allow <rule>', 'Allow a non-GET request that only reads (repeatable)', collect, [])
  .option('--ignore <selector>', 'CSS selector that is not part of the app: hidden in screenshots, skipped by checks (repeatable)', collectSelector, [])
  .option('--install <command>', 'Install command for the worktree (default: from the lockfile; "none" to skip)')
  .option('--login-url <url>', 'Reuse the session saved by `mushi-ux login --url <url>`', webAddress)
  .option('--profile-dir <dir>', 'Reuse this cached, signed-in browser profile (e.g. ~/.playwright-cli-profiles/<app>) instead of a `login` one')
  .option('--channel <name>', 'Browser build for --profile-dir: chrome (default) or chromium', parseChannel)
  .option('--judge-model <id>', 'Model for the final before/after review (your Anthropic credentials)', DEFAULT_JUDGE_MODEL)
  .option('--no-judge', 'Skip the final review')
  .option('--checker <model>', 'A second model that reviews each kept step and may roll it back, never keep a rejected one (e.g. claude-opus-5-5)')
  .option('--checker-via <how>', 'claude-code (your Claude sign-in), anthropic-api (ANTHROPIC_API_KEY) or cursor (the Cursor CLI, e.g. --checker grok-4.7-high-fast)', 'claude-code')
  .option('--no-keep-invisible', 'Roll back edits with nothing visible in a screenshot instead of keeping them for review')
  .option('--resume <runId>', 'Continue a stopped run with the settings it started with (other run options are ignored)')
  .option('--no-preflight', 'Skip the one-minute check that the agent can read files')
  .option('--no-dashboard', 'Do not start the local dashboard')
  .option('--sync', 'Mirror the run to the Mushi console (uses MUSHI_API_KEY / MUSHI_PROJECT_ID; `mushi ux` passes your login)')
  .action(
    async (o: {
      dev?: string
      agent: AgentName
      model?: string
      path: string[]
      iterations: string
      maxSurfaces: string
      timeout: string
      skill?: string
      skillsRepo: string
      base: string
      allow: string[]
      ignore: string[]
      install?: string
      loginUrl?: string
      profileDir?: string
      channel?: string
      resume?: string
      crawl?: boolean
      steps?: boolean
      sync?: boolean
      judgeModel: string
      judge: boolean
      checker?: string
      checkerVia: string
      keepInvisible: boolean
      dashboard: boolean
      preflight: boolean
    }) => {
      if (!o.dev && !o.resume) {
        console.error(usageError("error: --dev is missing: the command that starts your app, with {port} where its port goes (or --resume <runId> to carry on a stopped run)", 'run', AS).trimEnd())
        process.exit(2)
      }
      const repoRoot = await repoHere()
      await mustHaveCommit(repoRoot)
      let settings: RunSettings
      let wantSync = Boolean(o.sync)
      if (o.resume && !o.dev) {
        try {
          const saved = resumeSettings(repoRoot, o.resume)
          settings = { ...settingsFromSaved(saved, o.resume), preflight: o.preflight, judgeModel: o.judge ? (saved.options.judgeModel ?? null) : null }
          wantSync = wantSync || Boolean(saved.options.sync)
          console.log(`Resuming ${o.resume} with the settings it started with: ${saved.options.agent}${saved.options.model ? ` ${saved.options.model}` : ''}, ${saved.options.devCommand}.`)
        } catch (err) {
          console.error(inTyped((err as Error).message, AS))
          process.exit(2)
        }
      } else {
        const profile = o.profileDir ? signedInProfile(o.loginUrl ?? 'http://localhost', o) : null
        settings = {
          crawl: o.crawl,
          devCommand: o.dev!,
          installCommand: o.install === 'none' ? null : o.install,
          startPaths: o.path.length ? o.path : undefined,
          agent: o.agent,
          model: o.model ?? null,
          iterations: Number(o.iterations),
          maxSurfaces: Number(o.maxSurfaces),
          agentTimeoutMs: Number(o.timeout) * 60_000,
          skill: o.skill ? await resolveSkillChain(o.skill, { repo: o.skillsRepo }) : null,
          baseRef: o.base,
          allow: o.allow,
          ignore: o.ignore,
          loginUrl: o.loginUrl ?? null,
          profileDir: profile?.profileDir ?? (o.loginUrl ? loginProfile(o.loginUrl) : undefined),
          channel: profile?.channel,
          resumeRunId: o.resume,
          preflight: o.preflight,
          judgeModel: o.judge ? o.judgeModel : null,
          sync: o.sync,
          steps: o.steps,
          checker: o.checker
            ? { via: o.checkerVia === 'anthropic-api' ? 'anthropic-api' : o.checkerVia === 'cursor' ? 'cursor' : 'claude-code', model: o.checker }
            : null,
          keepInvisible: o.keepInvisible,
        }
      }
      const adapter = AGENTS[settings.agent]
      if (!adapter.verified) {
        console.warn(`Note: the ${settings.agent} adapter is not verified on every platform yet. Report problems with \`mushi feedback\`.`)
      }
      // Read the console credentials first, then drop them from this process,
      // so neither the install, the dev server (dotenv never overrides an
      // existing variable) nor the agent inherits the CLI's key.
      const syncCfg = wantSync ? syncConfigFromEnv() : null
      if (wantSync && !syncCfg) {
        console.error('--sync shows the run on the Mushi Mushi console, and you are not signed in there. Sign in with `npx mushi-mushi login`, then use `npx mushi-mushi ux run … --sync`.')
        process.exit(2)
      }
      const mismatch = syncCfg ? syncProjectMismatch(syncCfg, repoRoot) : null
      if (mismatch) {
        console.error(mismatch)
        process.exit(2)
      }
      for (const k of ['MUSHI_API_KEY', 'MUSHI_PROJECT_ID', 'MUSHI_API_ENDPOINT']) delete process.env[k]
      const events = new EventEmitter()
      events.on('event', (e: LoopEvent) => {
        if (e.type === 'log') console.log(e.message)
      })
      // Ctrl+C stops between steps, kills a running agent and the dev server, and keeps the state.
      const abort = new AbortController()
      process.once('SIGINT', () => {
        console.log('\nStopping… (Ctrl+C again to force)')
        abort.abort()
        process.once('SIGINT', () => process.exit(130))
      })
      const handle = startLoop({ ...settings, repoRoot, signal: abort.signal, events })
      const sync = syncCfg ? startSync(handle.dir, syncCfg, events, (m) => console.warn(m)) : null
      if (syncCfg) console.log(`Syncing to the console (project ${syncCfg.projectId}).`)
      const dash = o.dashboard ? await startDashboard(handle.dir, events) : null
      if (dash) console.log(`Live view: ${dash.url}`)
      console.log(`Run ${handle.runId} — state in ${handle.dir}`)
      try {
        const state = await handle.done.catch(async (err: unknown) => {
          // A run that failed or was stopped (Ctrl+C) ends in the console too; without this last sync it says "Running" for good.
          // Read first: Ctrl+C during this last sync must not hide the failure.
          const stopped = abort.signal.aborted
          const left = await sync?.finish()
          if (left) console.error(`Console sync did not finish: ${left}.`)
          if (!stopped) throw err
          // Whatever the stop interrupted (a browser that closed) is not a fault to read about.
          console.log(inTyped(`Stopped. What was kept so far is saved. Carry on with: mushi-ux run --resume ${handle.runId}`, AS))
          return process.exit(130)
        })
        const by = (st: string) => state.surfaces.filter((s) => s.status === st).length
        console.log(
          `\nImproved ${by('accepted')}, rolled back ${by('reverted')}, unchanged ${by('skipped')}, moved by another change ${by('regressed')}, not finished ${by('blocked')}.`,
        )
        if (state.branch) console.log(`Review: git log ${state.baseSha?.slice(0, 8)}..${state.branch}`)
        if (sync) {
          const err = await sync.finish()
          console.log(err ? `Console sync did not finish: ${err}. Re-run with --resume ${state.runId} --sync to retry.` : 'Synced to the console (Fix → Screen repairs).')
        }
        if (dash && !abort.signal.aborted) {
          console.log('The dashboard stays up until you press Ctrl+C.')
          await new Promise((stop) => abort.signal.addEventListener('abort', stop, { once: true }))
        }
      } finally {
        await dash?.close()
      }
    },
  )

program
  .command('audit')
  .description('Measure every page of a running app on desktop and phone: contrast, sideways scrolling, console errors, jumping content. Read-only; reports are filed only with --file.')
  .requiredOption('--url <url>', 'The app to check, e.g. http://localhost:5173 or https://example.com/admin; only pages under this address', webAddress)
  .option('--profile-dir <dir>', 'Another signed-in browser profile to use instead of the one `login` saved')
  .option('--no-profile', 'Look at the app signed out, without the session from `login`')
  .option('--signed-in', 'With --review: use the sign-in that `login` saved; pictures of those pages then go to the model')
  .option('--channel <name>', 'Browser build for --profile-dir: chrome (default) or chromium', parseChannel)
  .option('--path <path>', 'Also start from this path (repeatable)', collect, [])
  .option('--max-pages <n>', 'Stop mapping after this many pages', wholeNumber(1), '15')
  .option('--max-screens <n>', 'Screens captured in one run: pages first, then their tabs and dialogs', wholeNumber(1), '30')
  .option('--states <n>', 'Tabs, dialogs and menus to open on each page (each costs a few seconds); 0 maps pages only', wholeNumber(0), '0')
  .option('--viewports <names>', 'desktop, phone or both, comma-separated', viewportNames, 'desktop,phone')
  .addOption(
    new Option('--review <how>', 'Model review of the screenshots: claude-code (your Claude sign-in), anthropic-api (ANTHROPIC_API_KEY), cursor (the Cursor CLI: Grok by default) or none')
      .choices(['claude-code', 'anthropic-api', 'cursor', 'none'])
      .default('none'),
  )
  .option('--review-model <id>', `Model for the review (default: ${DEFAULT_CURSOR_REVIEW_MODEL} with --review cursor, else ${DEFAULT_JUDGE_MODEL})`)
  .option('--allow <rule>', 'Allow a non-GET request that only reads, e.g. "POST /rest/v1/rpc/*" (repeatable)', collect, [])
  .option('--ignore <selector>', 'CSS selector that is not part of the app: hidden in screenshots, skipped by checks (repeatable)', collectSelector, [])
  .option('--file', `Send the findings to Mushi Mushi as reports (at most ${AUDIT_FILE_CAP} a run, none twice; needs \`mushi login\`)`)
  .option('--dry-run', 'With --file: show what would be filed, file nothing')
  .action(
    async (o: {
      url: string
      profile: boolean
      signedIn?: boolean
      profileDir?: string
      channel?: string
      path: string[]
      maxPages: string
      maxScreens: string
      states: string
      viewports: string
      review: ReviewVia
      reviewModel?: string
      allow: string[]
      ignore: string[]
      file?: boolean
      dryRun?: boolean
    }) => {
      await mustAnswer(o.url)
      const cached = o.review === 'none' ? browserFor(o) : browserForSending(o)
      const viewports = o.viewports.split(',').map((v) => v.trim()).map((v) => (v === 'phone' ? 'mobile' : v)).filter((v): v is 'desktop' | 'mobile' => v === 'desktop' || v === 'mobile')
      const cfg = o.file ? syncConfigFromEnv() : null
      if (o.file && !cfg && !o.dryRun) console.error(NOT_FILING)
      for (const k of ['MUSHI_API_KEY', 'MUSHI_PROJECT_ID', 'MUSHI_API_ENDPOINT']) delete process.env[k]
      const result = await runAudit({
        url: o.url,
        profileDir: cached?.profileDir,
        channel: cached?.channel,
        paths: o.path,
        maxPages: Number(o.maxPages),
        maxScreens: Number(o.maxScreens),
        statesPerPage: Number(o.states),
        viewports,
        review: o.review,
        reviewModel: o.reviewModel ?? (o.review === 'cursor' ? DEFAULT_CURSOR_REVIEW_MODEL : DEFAULT_JUDGE_MODEL),
        allow: o.allow,
        ignore: o.ignore,
        onProgress: progress,
      })
      console.log(`\n${result.screens} screen(s), ${result.findings.length} finding(s), ${result.blockedWrites} write request(s) blocked. Summary: ${join(result.dir, 'summary.md')}`)
      for (const l of findingLines(result.findings)) console.log(l)
      for (const n of result.notCaptured.slice(0, 5)) console.warn(`Not checked: ${n}`)
      if (!result.findings.length && !result.notCaptured.length) console.log('Nothing measurable is wrong on these pages.')
      for (const e of result.reviewErrors.slice(0, 5)) console.warn(`Review: ${e}`)
      if (!o.file) return
      const outcome = await fileFindings({ findings: result.findings, baseUrl: o.url, cfg, ledgerPath: join(auditHome(), 'filed.json'), dryRun: o.dryRun })
      for (const f of outcome.filed) console.log(`Filed ${f.reportId}: ${f.title}`)
      for (const s of outcome.skipped) console.log(`Skipped ${s.fingerprint}: ${s.reason}`)
      const pending = writePending(result.dir, outcome.pending)
      if (pending) {
        console.log(o.dryRun ? `Dry run: ${outcome.pending.length} report(s) would be filed: ${pending}` : `Not signed in to Mushi Mushi: ${outcome.pending.length} report(s) kept in ${pending}`)
      }
    },
  )

program
  .command('scorecard')
  .description('Score every page of a live app against a written UX rubric (1–10 each), group the problems into root causes, and file the top ones as Mushi reports.')
  .requiredOption('--url <url>', 'The app to check, e.g. http://localhost:5173 or https://example.com/admin; only pages under this address', webAddress)
  .option('--app <name>', 'What to call the app in the prompts and the scorecard', 'this app')
  .option('--about <text>', 'One line on what the app is and who uses it')
  .option('--profile-dir <dir>', 'Another signed-in browser profile to use instead of the one `login` saved')
  .option('--signed-in', 'Use the sign-in that `login` saved; pictures and words of those pages then go to the scoring service')
  .option('--channel <name>', 'Browser build for --profile-dir: chrome (default) or chromium', parseChannel)
  .option('--path <path>', 'A page to score, with its view query (repeatable; default: the routes in --routes-from, else a crawl)', collect, [])
  .option('--paths-file <file>', 'A file with one page path per line')
  .option('--routes-from <dir>', "Read the page list from the app's source (React Router or Next.js routes)")
  .option('--max-pages <n>', 'Pages scored in one run', wholeNumber(1), '60')
  .option('--viewport <WxH>', "Viewport, e.g. 1440x900 (default: the app's setting on the console, else 1440x900)")
  .option('--from-captures <dir>', 'Score captures another browser driver wrote (<dir>/pages/<page>/facts.json, early.png, settled.png); no browser opens')
  .addOption(
    new Option('--score-via <how>', 'Who scores: server (the ux-scorecard route on Mushi; needs MUSHI_API_KEY), claude-code, cursor or anthropic-api on this machine')
      .choices(['server', 'claude-code', 'cursor', 'anthropic-api'])
      .default('server'),
  )
  .option('--model <id>', `Model for a local transport (default: ${DEFAULT_CURSOR_REVIEW_MODEL} with cursor, else ${DEFAULT_SCORECARD_MODEL})`)
  .option('--concurrency <n>', 'Pages scored at once', wholeNumber(1))
  .option('--allow <rule>', 'Allow a non-GET request that only reads, e.g. "POST /rest/v1/rpc/*" (repeatable)', collect, [])
  .option('--ignore <selector>', 'CSS selector that is not part of the app (repeatable)', collectSelector, [])
  .option('--sync', 'Show the run on the console (Fix → Screen repairs → Scorecard); MUSHI_API_KEY / MUSHI_PROJECT_ID')
  .option('--file', 'File the top root causes as reports (one per cause, at most 5 a run); implies --sync')
  .option('--dry-run', 'With --file: show what would be filed, file nothing')
  .action(
    async (o: {
      url: string
      app: string
      about?: string
      profile: boolean
      signedIn?: boolean
      profileDir?: string
      channel?: string
      path: string[]
      pathsFile?: string
      routesFrom?: string
      maxPages: string
      viewport?: string
      fromCaptures?: string
      scoreVia: ScoreVia
      model?: string
      concurrency?: string
      allow: string[]
      ignore: string[]
      sync?: boolean
      file?: boolean
      dryRun?: boolean
    }) => {
      const wantSync = o.sync || o.file || o.scoreVia === 'server'
      const cfg = wantSync ? syncConfigFromEnv() : null
      for (const k of ['MUSHI_API_KEY', 'MUSHI_PROJECT_ID', 'MUSHI_API_ENDPOINT']) delete process.env[k]
      if (wantSync && !cfg) {
        throw new Error(
          o.scoreVia === 'server'
            ? 'Mushi Mushi scores the pages, and you are not signed in there. Sign in with `npx mushi-mushi login`, then use `npx mushi-mushi ux scorecard … --sync`. Or let your own Claude Code score them: add --score-via claude-code.'
            : '--sync and --file send the scores to Mushi Mushi, and you are not signed in there. Sign in with `npx mushi-mushi login`, then use `npx mushi-mushi ux scorecard …` with the same options, or leave them out.',
        )
      }
      if (!o.fromCaptures) await mustAnswer(o.url)
      const cached = o.fromCaptures ? null : browserForSending(o)
      const context = cfg ? await scorecardContext(cfg) : { viewport: null, history: [], priorKeys: [] }
      const vp = o.viewport ?? context.viewport ?? `${DEFAULT_SCORECARD_VIEWPORT.width}x${DEFAULT_SCORECARD_VIEWPORT.height}`
      const m = /^([0-9]{3,4})x([0-9]{3,4})$/.exec(vp)
      if (!m) throw new InvalidArgumentError(`--viewport must look like 1440x900, not ${vp}`)
      const viewport = { width: Number(m[1]), height: Number(m[2]) }
      if (o.pathsFile && !existsSync(o.pathsFile)) throw new InvalidArgumentError(`There is no file ${o.pathsFile} (--paths-file).`)
      const fromFile = o.pathsFile
        ? readFileSync(o.pathsFile, 'utf8')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l && !l.startsWith('#'))
        : []
      const runId = scorecardRunId(new Date())
      const startedAt = new Date().toISOString()
      const scorer = o.scoreVia === 'server' ? serverScorer(cfg!, runId) : localScorer(o.scoreVia, o.model ?? (o.scoreVia === 'cursor' ? DEFAULT_CURSOR_REVIEW_MODEL : DEFAULT_SCORECARD_MODEL))
      // The server scorer stores each score on the run, so the run row comes first.
      if (cfg) {
        const err = await syncScorecard(cfg, { runId, url: o.url, viewport, scoredBy: scorer.name, startedAt, finished: false, pages: [] })
        if (err) throw new Error(`The scorecard run could not be created on the console: ${err}`)
      }
      const result = await runScorecard({
        url: o.url,
        app: o.app,
        about: o.about,
        paths: [...o.path, ...fromFile],
        routesFrom: o.routesFrom,
        maxPages: Number(o.maxPages),
        viewport,
        fromCaptures: o.fromCaptures,
        profileDir: cached?.profileDir,
        channel: cached?.channel,
        allow: o.allow,
        ignore: o.ignore,
        scorer,
        concurrency: o.concurrency ? Number(o.concurrency) : undefined,
        priorKeys: context.priorKeys,
        history: context.history,
        runId,
        onProgress: progress,
      })
      const scored = result.pages.filter((p) => p.score)
      const typical = typicalScore(scored.map((p) => p.score!.overall))
      const cross = result.causes.filter((c) => c.kind !== 'page').length
      console.log(`\n${scored.length} of ${result.pages.length} page(s) scored, typical score ${typical ?? '-'}/10; ${cross} cross-page cause(s). Scorecard: ${join(result.dir, 'scorecard.md')}`)
      if (!scored.length) {
        console.error(`No page got a score. First reason: ${result.pages.find((p) => p.error)?.error ?? 'none was given'}`)
        process.exitCode = 1
      }
      if (result.groupError) console.warn(`Cross-page pass: ${result.groupError} (the code's grouping stands).`)
      if (!cfg) return
      // The server scorer uploaded each page's shots while it scored; its names go with the final sync, so it never wipes them.
      const uploaded = scorer.uploaded ?? (await uploadAllShots(cfg, runId, result.pages))
      // The run keeps its top causes, cross-page first; scorecard.json on this machine has them all.
      const causes = topCauses(result.causes)
      const err = await syncScorecard(cfg, { runId, url: o.url, viewport, scoredBy: scorer.name, startedAt, finished: true, pages: result.pages, causes, uploaded, build: result.build })
      console.log(err ? `Console sync did not finish: ${err}` : `On the console: ${consoleBaseUrl()}/ux-runs?view=scorecard&run=${runId}`)
      if (!o.file) return
      const outcome = await fileScorecard(cfg, runId, { causes, dryRun: o.dryRun })
      for (const f of outcome.filed) console.log(`Filed ${f.reportId}: ${f.title}`)
      for (const u of outcome.updated) console.log(`Refreshed the pages of open report ${u.reportId} (${u.patternKey})`)
      for (const w of outcome.wouldFile ?? []) console.log(`Would file: ${w.title} (${w.pages} page(s), ${w.patternKey})`)
      for (const s of outcome.skipped) console.log(`Not filed ${s.patternKey}: ${s.reason}`)
    },
  )

const collectFlow = (v: string, prev: ClipFlow[]) => {
  try {
    return [...prev, parseFlow(v)]
  } catch (err) {
    throw new InvalidArgumentError((err as Error).message)
  }
}

program
  .command('clips')
  .description(`Record short clips of your top flows (Playwright video, read-only) and upload them into a release kit for a product video. Opt-in per app, at most ${CLIP_LIMITS.maxFlows} flows, capped in length and size.`)
  .requiredOption('--url <url>', 'The app to record, e.g. https://staging.example.com', webAddress)
  .option('--release <id>', 'The release whose kit gets the clips (needs MUSHI_API_KEY / MUSHI_PROJECT_ID)')
  .option('--flow <name:/a,/b>', 'A flow: a name and the screens it visits in order (repeatable)', collectFlow, [])
  .option('--viewport <WxH>', `Recording size (default ${DEFAULT_CLIP_VIEWPORT.width}x${DEFAULT_CLIP_VIEWPORT.height}, a phone)`)
  .option('--max-seconds <n>', `Longest clip per flow (${CLIP_LIMITS.minSeconds}-${CLIP_LIMITS.maxSeconds})`, moreThanZero, String(CLIP_LIMITS.defaultSeconds))
  .option('--max-mb <n>', "Largest clip kept, in MB (at most 100; the app's kit may cap it lower)", moreThanZero, '25')
  .option('--profile-dir <dir>', 'A cached, signed-in browser profile to record signed in')
  .option('--channel <name>', 'Browser build for --profile-dir: chrome (default) or chromium', parseChannel)
  .option('--allow <rule>', 'Allow a non-GET request that only reads (repeatable)', collect, [])
  .option('--out <dir>', 'Where the clips are written', join(process.cwd(), '.mushi-ux', 'clips'))
  .option('--no-upload', 'Record only; do not upload')
  .action(
    async (o: { url: string; release?: string; flow: ClipFlow[]; viewport?: string; maxSeconds: string; maxMb: string; profileDir?: string; channel?: string; allow: string[]; out: string; upload: boolean }) => {
      if (!o.flow.length) throw new InvalidArgumentError('--flow is missing: a name and the pages to visit, such as --flow "signup:/,/signup"')
      let viewport: { width: number; height: number } = DEFAULT_CLIP_VIEWPORT
      if (o.viewport) {
        const m = /^([0-9]{3,4})x([0-9]{3,4})$/.exec(o.viewport)
        if (!m) throw new InvalidArgumentError(`--viewport must look like 390x844, not ${o.viewport}`)
        viewport = { width: Number(m[1]), height: Number(m[2]) }
      }
      const cfg = o.upload ? syncConfigFromEnv() : null
      for (const k of ['MUSHI_API_KEY', 'MUSHI_PROJECT_ID', 'MUSHI_API_ENDPOINT']) delete process.env[k]
      if (o.upload && (!cfg || !o.release)) {
        console.warn(!cfg ? `Recording only: no Mushi Mushi key was given. To send the clips, ${SET_KEYS}, then add --release <id>.` : "No --release: recording only. Pass --release <id> to upload into that release's kit.")
      }
      // Read the app's caps first, so nothing is recorded that the server would refuse on upload.
      let caps = { maxSeconds: Number(o.maxSeconds), maxBytes: Number(o.maxMb) * 1024 * 1024 }
      if (cfg && o.release) {
        const eff = effectiveClipCaps(caps, await fetchClipCaps(cfg, o.release))
        for (const n of eff.notes) console.log(n)
        if (eff.blocked) {
          console.warn(eff.blocked)
          process.exitCode = 1
          return
        }
        caps = { maxSeconds: eff.maxSeconds, maxBytes: eff.maxBytes }
      }
      await mustAnswer(o.url)
      // A clip can end up in public, so a saved sign-in is used only when it is named.
      const cached = o.profileDir ? signedInProfile(o.url, o) : null
      const result = await recordClips({
        baseUrl: o.url,
        flows: o.flow,
        outDir: o.out,
        viewport,
        maxSeconds: caps.maxSeconds,
        maxBytes: caps.maxBytes,
        allow: o.allow,
        ...(cached ? { profileDir: cached.profileDir, channel: cached.channel } : {}),
        log: (m) => console.log(m),
      })
      for (const n of result.notes) console.log(n)
      for (const s of result.skipped) console.warn(`Dropped "${s.name}": ${s.reason}`)
      if (result.guard.blocked.length) console.log(`${result.guard.blocked.length} write request(s) were blocked while recording (read-only).`)
      console.log(`\n${result.clips.length} clip(s) in ${o.out}`)
      if (!cfg || !o.release || !result.clips.length) return
      const up = await uploadClips(cfg, o.release, result.clips)
      for (const f of up.failed) console.warn(`Not uploaded "${f.name}": ${f.reason}`)
      console.log(`${up.uploaded.length} clip(s) in the release kit: ${consoleBaseUrl()}/releases`)
    },
  )

program
  .command('upload <dir>')
  .description('Score screenshots any driver made (Maestro, adb, the iOS simulator, an SDK debug build) on the UX scorecard: <dir>/pages/<screen>/settled.png, plus facts.json, window.xml or hierarchy.json.')
  .addOption(new Option('--platform <name>', 'What the screens are from').choices([...UPLOAD_PLATFORMS]).makeOptionMandatory())
  .option('--device <name>', 'The device or simulator, e.g. "Pixel 8 (API 35)"')
  .addOption(new Option('--source <driver>', 'The driver that captured them').choices([...UPLOAD_SOURCES]))
  .option('--app <name>', 'What to call the app in the prompts and the run')
  .option('--about <text>', 'One line on what the app is and who uses it')
  .option('--scale <n>', 'Pixels per point of the device (e.g. 3 for most phones), so the viewport is in points; default 1 (pixels)')
  .option('--viewport <WxH>', 'The run viewport (default: the first screen)')
  .option('--max-cost <usd>', 'The most this run may spend on server scoring')
  .option('--score', 'Score the screenshots after the upload', true)
  .option('--no-score', 'Only upload; score later')
  .option('--confirm-changed', "A fix's branch capture: judge each changed base/head pair twice")
  .option('--file', 'File the top root causes as reports (one per cause, at most 5 a run)')
  .option('--dry-run', 'With --file: show what would be filed, file nothing')
  .option('--app-version <v>', 'The app version the screens show, e.g. 1.4.0 (default: <dir>/build.json)')
  .option('--build <n>', 'Its build number or Android versionCode (default: <dir>/build.json)')
  .option('--ota <id>', 'The over-the-air update the app ran, if any (default: <dir>/build.json)')
  .option('--commit <sha>', 'The commit the build came from (default: <dir>/build.json, else GITHUB_SHA)')
  .action(
    async (dir: string, o: { platform: UploadPlatform; device?: string; source?: UploadSource; app?: string; about?: string; scale?: string; viewport?: string; maxCost?: string; score: boolean; confirmChanged?: boolean; file?: boolean; dryRun?: boolean; appVersion?: string; build?: string; ota?: string; commit?: string }) => {
      const cfg = syncConfigFromEnv()
      for (const k of ['MUSHI_API_KEY', 'MUSHI_PROJECT_ID', 'MUSHI_API_ENDPOINT']) delete process.env[k]
      if (!cfg) throw new Error(`The screenshots go to Mushi Mushi, and no key for it was given. To send them, ${SET_KEYS}, then run the same command again.`)
      const num = (raw: string | undefined, name: string) => {
        if (raw === undefined) return undefined
        const n = Number(raw)
        if (!Number.isFinite(n) || n <= 0) throw new InvalidArgumentError(`${name} must be a positive number, not ${raw}`)
        return n
      }
      const r = await uploadCaptures(cfg, {
        dir,
        platform: o.platform,
        device: o.device,
        source: o.source,
        app: o.app,
        about: o.about,
        scale: num(o.scale, '--scale'),
        viewport: o.viewport,
        maxCostUsd: num(o.maxCost, '--max-cost'),
        score: o.score,
        confirmChanged: o.confirmChanged === true,
        file: o.file,
        dryRun: o.dryRun,
        build: { appVersion: o.appVersion, buildNumber: o.build, otaId: o.ota, commitSha: o.commit },
        ciCommit: process.env.GITHUB_SHA,
        onProgress: progress,
      })
      console.log(
        `\nRun ${r.runId}: ${r.uploaded} screenshot(s) of ${r.pages} screen(s)` +
          (r.reservedUsd != null ? `, up to $${r.reservedUsd.toFixed(2)} of AI budget held for scoring` : '') +
          (o.score ? `; ${r.scored} scored${r.typical != null ? `, typical score ${r.typical}/10` : ''}, ${r.causes.length} root cause(s).` : '. Not scored (--no-score).'),
      )
      for (const e of r.errors) console.warn(`  ${e}`)
      for (const f of r.filed?.filed ?? []) console.log(`Filed ${f.reportId}: ${f.title}`)
      for (const w of r.filed?.wouldFile ?? []) console.log(`Would file: ${w.title} (${w.pages} page(s), ${w.patternKey})`)
      console.log(`On the console: ${r.consoleUrl}`)
      if (r.errors.length && r.scored === 0 && o.score) process.exitCode = 1
    },
  )

program
  .command('capture')
  .description("Take each page a local worker's request names, signed in with the app's test account when it has one, into a folder `mushi-ux upload` sends. The request comes on stdin: it can hold a password, so it is never an argument.")
  .option('--request-stdin', 'Read the capture as JSON on stdin (address, viewport, pages, test account): how a local worker runs a Screens check the console queued')
  .requiredOption('--out <dir>', 'Folder to write <dir>/pages/<page>/ and <dir>/build.json into')
  .action(async (o: { requestStdin?: boolean; out: string }) => {
    if (!o.requestStdin) throw new Error('capture reads its request on stdin: pass --request-stdin.')
    let req
    try {
      req = parseCaptureRequest(JSON.parse(await readStdin()))
    } catch (err) {
      console.error(`The capture request is not usable: ${(err as Error).message}`)
      process.exitCode = 1
      return
    }
    try {
      const r = await runCaptureRequest(req, o.out, progress)
      for (const f of r.failed) console.warn(`  Not captured ${f.path}: ${f.reason}`)
      // The worker reads this line to know the explore request was understood (ADR 0137): an older mushi-ux never prints it.
      if (r.explored) console.log(`Explored ${r.explored.states} state(s) across ${r.explored.routes} route(s); ${r.explored.photographed} photographed; coverage in coverage.json`)
      console.log(`Captured ${r.taken} of ${r.total} page(s) to ${o.out}`)
      if (r.taken === 0) process.exitCode = 1
    } catch (err) {
      if (err instanceof SignInError) {
        console.error(`Could not sign in: ${err.message}`)
        process.exitCode = 2
        return
      }
      throw err
    }
  })

program
  .command('explore')
  .description('Let a model use the app like a careless user, read-only; file only the errors that happen again when its steps are replayed.')
  .requiredOption('--url <url>', 'The app to check, e.g. http://localhost:5173 or https://example.com/admin; only pages under this address', webAddress)
  .option('--profile-dir <dir>', 'Another signed-in browser profile to use instead of the one `login` saved')
  .option('--signed-in', 'Use the sign-in that `login` saved; pictures and words of those pages then go to the model')
  .option('--channel <name>', 'Browser build for --profile-dir: chrome (default) or chromium', parseChannel)
  .option('--path <path>', 'Start sessions from this path too (repeatable; default: the url)', collect, [])
  .option('--charter <name>', `What a session tries: ${Object.keys(CHARTERS).join(', ')} (repeatable; default: all)`, collect, [])
  .option('--steps <n>', 'Actions per session (at most 60)', wholeNumber(1), '35')
  .option('--model <id>', 'Cursor CLI model that picks the actions', DEFAULT_CURSOR_REVIEW_MODEL)
  .option('--api-host <host>', "A host whose 5xx count as the app's, e.g. the API (repeatable)", collect, [])
  .option('--allow <rule>', 'Allow a non-GET request that only reads (repeatable)', collect, [])
  .option('--ignore <selector>', 'CSS selector that is not part of the app (repeatable)', collectSelector, [])
  .option('--file', `Send confirmed findings to Mushi Mushi as reports (at most ${AUDIT_FILE_CAP} a run, none twice; needs \`mushi login\`)`)
  .option('--dry-run', 'With --file: show what would be filed, file nothing')
  .action(
    async (o: {
      url: string
      profile: boolean
      signedIn?: boolean
      profileDir?: string
      channel?: string
      path: string[]
      charter: string[]
      steps: string
      model: string
      apiHost: string[]
      allow: string[]
      ignore: string[]
      file?: boolean
      dryRun?: boolean
    }) => {
      const unknown = o.charter.filter((c) => !(c in CHARTERS))
      if (unknown.length) throw new InvalidArgumentError(`Unknown --charter ${unknown.join(', ')}: use ${Object.keys(CHARTERS).join(', ')}.`)
      await mustAnswer(o.url)
      const cached = browserForSending(o)
      const cfg = o.file ? syncConfigFromEnv() : null
      if (o.file && !cfg && !o.dryRun) console.error(NOT_FILING)
      for (const k of ['MUSHI_API_KEY', 'MUSHI_PROJECT_ID', 'MUSHI_API_ENDPOINT']) delete process.env[k]
      const result = await runExplore({
        url: o.url,
        profileDir: cached?.profileDir,
        channel: cached?.channel,
        paths: o.path,
        charters: o.charter as CharterName[],
        steps: Number(o.steps),
        model: o.model,
        apiHosts: o.apiHost,
        allow: o.allow,
        ignore: o.ignore,
        onProgress: progress,
      })
      console.log(
        `\n${result.sessions} session(s), ${result.steps} action(s), ${result.candidates} candidate(s), ${result.findings.length} confirmed, ${result.refused.length} destructive click(s) refused, ${result.blocked} write request(s) blocked.`,
      )
      if (result.stoppedEarly) {
        console.error(`Stopped early: the model did not answer any more. ${result.stoppedEarly}`)
        process.exitCode = 1
      }
      if (!o.file) {
        for (const f of result.findings) console.log(`- ${f.severity} ${f.screen}: ${f.summary}`)
        return
      }
      const outcome = await fileFindings({ findings: result.findings, baseUrl: o.url, cfg, ledgerPath: join(auditHome(), 'filed.json'), dryRun: o.dryRun })
      for (const f of outcome.filed) console.log(`Filed ${f.reportId}: ${f.title}`)
      for (const s of outcome.skipped) console.log(`Skipped ${s.fingerprint}: ${s.reason}`)
      const pending = writePending(result.dir, outcome.pending)
      if (pending) {
        console.log(o.dryRun ? `Dry run: ${outcome.pending.length} report(s) would be filed: ${pending}` : `Not signed in to Mushi Mushi: ${outcome.pending.length} report(s) kept in ${pending}`)
      }
    },
  )

program
  .command('fresh-eyes')
  .description('Try one goal like a first-time visitor (signed out, never seen the product) and time the path; file what stops them.')
  .option('--url <url>', 'Where a stranger starts: the landing page (required unless --request-stdin)', webAddress)
  .option('--goal <text>', 'What they came to do, in plain words, e.g. "get my first bug explained" (required unless --request-stdin)')
  .option('--sessions <n>', 'Independent sessions; opinions are filed only when 2 agree', wholeNumber(1), '3')
  .option('--steps <n>', 'Actions per session (at most 80; default 30, or 60 with a test account)', wholeNumber(1))
  .option('--model <id>', 'Cursor CLI model that plays the visitor', DEFAULT_CURSOR_REVIEW_MODEL)
  .option('--app-host <host>', "A host that is the app's own (its API, its Supabase project): writes may reach it (repeatable)", collect, [])
  .option('--success-url <glob>', 'The goal is reached at this path, e.g. "/admin/reports/*"')
  .option('--success-text <regex>', 'The goal is reached when this text is visible')
  .option('--success-selector <css>', 'The goal is reached when this element is visible')
  .option('--success-api <url>', 'The goal is reached when a GET here (with the session cookies) answers with data')
  .option('--mint-account', 'Testing this Mushi instance itself: mint a synthetic console account per session (operator key only, checked by the server; deleted after 24 h)')
  .option('--terminal', 'Run the CLI setup step itself when a screen asks for a terminal (scaffold a sample, run the setup, send a report)')
  .option('--setup-command <cmd>', 'With --terminal: the setup command; {projectId} and {apiKey} are filled in')
  .option('--allow <rule>', 'Allow a non-GET request that only reads (repeatable)', collect, [])
  .option('--out <dir>', 'Where the timeline, screenshots and result go')
  .option('--sync', 'Mirror the run to the console (First visit test page)')
  .option('--file', 'File confirmed findings as Mushi reports (at most 15 a run, deduped); mirrors the run to the console too')
  .option('--dry-run', 'Read-only, no account, nothing filed: tests up to the sign-up wall (with --sync it still shows in the console)')
  .option('--request-stdin', 'Read the run as JSON on stdin (run id, start page, goal, visitors, test accounts): how a local worker runs a test the console queued')
  .action(
    async (o: {
      url?: string
      goal?: string
      sessions: string
      steps?: string
      model: string
      appHost: string[]
      successUrl?: string
      successText?: string
      successSelector?: string
      successApi?: string
      mintAccount?: boolean
      terminal?: boolean
      setupCommand?: string
      allow: string[]
      out?: string
      sync?: boolean
      file?: boolean
      dryRun?: boolean
      requestStdin?: boolean
    }) => {
      // A queued run (local worker): everything the console chose comes on stdin, never in argv.
      const req = o.requestStdin ? parseStdinRequest(await readStdin()) : null
      const url = req?.url ?? o.url
      const goal = req?.goal ?? o.goal
      if (!url || !goal) throw new InvalidArgumentError(`${!url && !goal ? '--url and --goal are' : !url ? '--url is' : '--goal is'} missing.`)
      if (!req) await mustAnswer(url)
      const dryRun = req ? req.dryRun : !!o.dryRun
      // The app's own preset from this machine's presets file (ADR 0073); no app is built in.
      const preset = presetFor(url, loadPresets())
      const given: SuccessCheck = req
        ? { text: req.successText ? literalPattern(req.successText) : undefined }
        : { url: o.successUrl, text: o.successText, selector: o.successSelector, api: o.successApi }
      const success = hasSuccessCheck(given) ? given : (preset?.success ?? {})
      const cfg = o.sync || o.file || o.mintAccount ? syncConfigFromEnv() : null
      // Another app's own test account, from the environment (never a flag: it would sit in shell history).
      const email = process.env.MUSHI_FRESH_EYES_EMAIL?.trim()
      const password = process.env.MUSHI_FRESH_EYES_PASSWORD
      const appAccount = email && password ? { email, password } : null
      for (const k of ['MUSHI_API_KEY', 'MUSHI_PROJECT_ID', 'MUSHI_API_ENDPOINT', 'MUSHI_FRESH_EYES_EMAIL', 'MUSHI_FRESH_EYES_PASSWORD']) delete process.env[k]
      if ((o.sync || o.mintAccount) && !cfg && !dryRun) throw new Error('--sync and --mint-account need the Mushi Mushi console, and you are not signed in there. Sign in with `npx mushi-mushi login`, then use `npx mushi-mushi ux fresh-eyes …`.')
      if (dryRun && o.mintAccount) console.warn('--dry-run: no account is minted; the run stops at the sign-up wall.')
      // Accounts the console's operator had minted for this queued run, one per visitor. A visitor
      // without one would write with no identity, so the run keeps only the visitors that have one.
      const givenAccounts = req?.accounts ?? []
      const requested = req?.sessions ?? Number(o.sessions)
      const sessions = givenAccounts.length > 0 ? Math.min(requested, givenAccounts.length) : requested
      if (sessions < requested) console.warn(`Only ${givenAccounts.length} test account(s) for ${requested} visitor(s): running ${sessions}.`)
      const result = await runFreshEyes({
        url,
        goal,
        success,
        sessions,
        steps: stepsFor(o.steps, !dryRun && (givenAccounts.length > 0 || !!o.mintAccount || !!appAccount), req?.persona?.steps),
        model: o.model,
        appHosts: [...(preset?.appHosts ?? []), ...o.appHost],
        allow: o.allow,
        dryRun,
        outDir: o.out,
        runId: req?.runId,
        // The console's persona (ADR 0073): its brief, device, language and needs.
        persona: req?.persona ?? undefined,
        identity: givenAccounts.length
          ? async (session) => givenAccounts[session - 1] ?? null
          : o.mintAccount && cfg
            ? () => mintTestAccount(cfg)
            : appAccount
              ? async () => appAccount
              : undefined,
        // An app whose preset says its setup has a CLI step: a queued run with test accounts takes it too.
        terminal: o.terminal || (req && preset?.terminal && givenAccounts.length) ? (v) => runTerminalSetup({ ...v, setupCommand: o.setupCommand }) : undefined,
        onProgress: progress,
      })
      const timeline = writeTimeline(result)
      console.log(
        `\n${result.reached} of ${result.sessions.length} session(s) reached the goal; time to first value ${result.ttfvSeconds == null ? 'not measured' : `${result.ttfvSeconds} s`}; ${result.steps} step(s) (median).` +
          (result.stalledAt ? ` Most stalled at ${result.stalledAt.screen} (${result.stalledAt.reason}).` : ''),
      )
      console.log(`${result.findings.length} finding(s), ${result.blocked} request(s) blocked. Timeline: ${timeline}`)
      for (const w of result.warnings) console.warn(w)
      // A visitor whose model never answered says nothing about the app. A queued run reports it to the console instead.
      if (!req && result.sessions.length && result.sessions.every((s) => s.stall?.reason === 'model_unavailable')) {
        console.error(`This was not a test of your app: the model that plays the visitor did not answer. ${result.sessions[0]!.stall!.detail}`)
        process.exitCode = 1
      }
      // Findings are filed against the synced run, so --file syncs it too. A dry run syncs
      // (the console shows it, marked "look around only") and files nothing.
      let syncError: string | null = null
      if (cfg && syncsToConsole(o, true)) {
        syncError = await syncFreshEyes(cfg, result, null)
        console.log(syncError ? `Console sync failed: ${syncError}` : 'Synced to the console (Improve → First visit test).')
        if (syncError) process.exitCode = 1
      }
      if (o.file && syncError) {
        // Every finding would be refused without its run: keep them to file later instead.
        const path = join(result.dir, 'to-file.json')
        writeFileSync(path, JSON.stringify(result.findings, null, 2))
        console.log(`Nothing filed because the run did not sync. ${result.findings.length} finding(s) kept in ${path}`)
        process.exitCode = 1
        return
      }
      if (!o.file) {
        for (const f of result.findings) console.log(`- ${f.severity} (${f.basis}) ${f.screen}: ${f.summary}`)
        return
      }
      const outcome = await fileFreshEyesFindings(cfg, result, dryRun)
      for (const f of outcome.filed) console.log(`Filed ${f.reportId}: ${f.title}`)
      for (const s of outcome.skipped) console.log(`Skipped ${s.fingerprint}: ${s.reason}`)
      if (outcome.pending.length) {
        const path = join(result.dir, 'to-file.json')
        writeFileSync(path, JSON.stringify(outcome.pending, null, 2))
        console.log(dryRun ? `Dry run: ${outcome.pending.length} report(s) would be filed: ${path}` : `Not signed in to Mushi Mushi: ${outcome.pending.length} report(s) kept in ${path}`)
      }
    },
  )

program
  .command('ui')
  .description('Open the studio: pick an agent, a model from your account and a skill, start a run, and watch every attempt.')
  .option('--port <n>', 'Port on 127.0.0.1 (default: any free port)', wholeNumber(0, 65535), '0')
  .option('--skills-repo <repo>', 'Where skill names come from: npm:@scope/pkg[@version] or owner/repo[@ref] on GitHub', DEFAULT_SKILLS_REPO)
  .option('--login-url <url>', 'Reuse the session saved by `mushi-ux login --url <url>`', webAddress)
  .option('--allow <rule>', 'Allow a non-GET request that only reads (repeatable)', collect, [])
  .option('--no-open', 'Do not open the browser')
  .action(async (o: { port: string; skillsRepo: string; loginUrl?: string; allow: string[]; open: boolean }) => {
    const repoRoot = await repoHere()
    await mustHaveCommit(repoRoot)
    await mustBeFree(Number(o.port))
    const loginDir = o.loginUrl ? loginProfile(o.loginUrl) : undefined
    // Read the console credentials, then drop them so nothing spawned inherits them.
    const syncCfg = syncConfigFromEnv()
    const mismatch = syncCfg ? syncProjectMismatch(syncCfg, repoRoot) : null
    for (const k of ['MUSHI_API_KEY', 'MUSHI_PROJECT_ID', 'MUSHI_API_ENDPOINT']) delete process.env[k]
    const modelCache = new Map<string, ReturnType<typeof listModels>>()
    const running = new Map<string, AbortController>()
    const going = new Set<GoingRun>()
    process.on('SIGINT', endRuns(going, (code) => process.exit(code), (text) => console.log(text)))
    /** One path for new and resumed runs: start the loop, mirror it when asked, track it for Stop. */
    const startRun = (settings: RunSettings, wantSync: boolean) => {
      // Refuse before anything starts: a run must never land on another app's project.
      if (wantSync && mismatch) throw new Error(mismatch)
      const events = new EventEmitter()
      events.on('event', (e: LoopEvent) => {
        if (e.type === 'log') console.log(e.message)
      })
      const abort = new AbortController()
      const handle = startLoop({ ...settings, repoRoot, signal: abort.signal, events })
      const sync = wantSync && syncCfg ? startSync(handle.dir, syncCfg, events, (m) => console.warn(m)) : null
      running.set(handle.runId, abort)
      void handle.done.finally(() => running.delete(handle.runId)).catch(() => undefined)
      const ended = handle.done
        .then(async () => {
          const err = sync ? await sync.finish() : null
          if (err) console.warn(`Console sync did not finish: ${err}`)
        })
        .catch(async (err: Error) => {
          console.error(`Run ${handle.runId} stopped: ${err.message}`)
          if (sync) await sync.finish()
        })
      const entry: GoingRun = { abort, done: ended }
      going.add(entry)
      void ended.finally(() => going.delete(entry)).catch(() => undefined)
      console.log(`Run ${handle.runId} ${settings.resumeRunId ? 'resumed' : 'started'}.`)
      return { runId: handle.runId, events }
    }
    const launch = async (input: LaunchInput) => {
      if (!(input.agent in AGENTS)) throw new Error(`Unknown agent ${input.agent}`)
      const skill = input.skill ? await resolveSkillChain(input.skill, { repo: o.skillsRepo }) : null
      return startRun(
        {
          crawl: input.crawl,
          devCommand: input.devCommand,
          startPaths: input.startPaths.length ? input.startPaths : undefined,
          agent: input.agent as AgentName,
          model: input.model,
          iterations: input.iterations,
          maxSurfaces: input.maxSurfaces,
          agentTimeoutMs: input.timeoutMin * 60_000,
          skill,
          baseRef: input.baseRef,
          allow: o.allow,
          ignore: input.ignore,
          loginUrl: o.loginUrl ?? null,
          profileDir: loginDir,
          judgeModel: input.judgeModel,
          sync: input.sync,
          steps: input.steps,
          checker: input.checkerModel ? { via: input.checkerVia, model: input.checkerModel } : null,
          keepInvisible: input.keepInvisible,
        },
        input.sync,
      )
    }
    const resume = async (runId: string) => {
      if (running.has(runId)) throw new Error('This run is already running here.')
      const saved = resumeSettings(repoRoot, runId)
      return startRun(settingsFromSaved(saved, runId), Boolean(saved.options.sync))
    }
    const openPr = async (runId: string) => {
      if (running.has(runId)) throw new Error('This run is still going. Open its pull request when it finishes.')
      const dir = runDir(repoRoot, runId)
      const state = loadState(dir)
      if (!state) throw new Error('No such run.')
      if (isRunAlive(state)) throw new Error('This run is still going in another terminal. Open its pull request when it finishes.')
      // Push from the run's worktree: a host's pre-push hook then checks the code being pushed,
      // not whatever is uncommitted in the main checkout (glot.it's lefthook typechecked another
      // session's work in progress and refused the push, 2026-10-07).
      const cwd = state.worktree && existsSync(state.worktree) ? state.worktree : repoRoot
      const exec = async (cmd: string, args: readonly string[]) => {
        const r = await run(cmd, args, { cwd, timeoutMs: 600_000 })
        if (r.exitCode !== 0) throw new Error(`${cmd} ${args.slice(0, 2).join(' ')} failed: ${r.tail.trim().slice(-300)}`)
        return r.stdout
      }
      const pr = await openRunPullRequest(state, exec)
      saveState(dir, { ...state, pr })
      // The console shows the PR and its merge button from the synced run.
      if (syncCfg && !mismatch) {
        const err = await startSync(dir, syncCfg, new EventEmitter(), (m) => console.warn(m)).finish()
        if (err) console.warn(`The pull request is open, but the console did not get it: ${err}`)
        return { ...pr, syncProblem: err }
      }
      return pr
    }
    const studio = await startStudio({
      repoRoot,
      port: Number(o.port),
      consoleUrl: consoleBaseUrl(),
      launch,
      resume,
      openPr,
      stop: (runId) => {
        const abort = running.get(runId)
        if (!abort) return false
        abort.abort()
        return true
      },
      listModels: (agent) => {
        // Cache a live list for the session; retry anything else next time.
        const hit = modelCache.get(agent)
        if (hit) return hit
        const p = listModels(agent)
        modelCache.set(agent, p)
        void p.then((l) => {
          if (l.source !== 'live') modelCache.delete(agent)
        })
        return p
      },
      listSkills: () => listSkills({ repo: o.skillsRepo }),
      account: (agent) => agentAccount(agent),
      skillInfo: async (name) => {
        const sk = await resolveSkill(name, { repo: o.skillsRepo })
        return { name: sk.name, related: sk.related ?? [] }
      },
      options: () =>
        studioOptions({
          repoRoot,
          skillsRepo: o.skillsRepo,
          syncAvailable: Boolean(syncCfg) && !mismatch,
          syncNote: mismatch
            ? mismatch
            : syncCfg
            ? `Project ${syncCfg.projectId}`
            : 'To see runs on the Mushi Mushi console too: `npx mushi-mushi login`, then start the studio with `npx mushi-mushi ux ui`.',
        }),
    })
    console.log(`Studio: ${studio.url}\n(Ctrl+C to stop; runs keep their state in .mushi/ux/)`)
    if (o.open) openInBrowser(studio.url)
  })

program
  .command('models')
  .description('List the models an agent can use, read live from your account where the agent allows it.')
  .addOption(new Option('--agent <name>', 'Coding agent').choices(Object.keys(AGENTS)).default('cursor'))
  .option('--json', 'Print JSON')
  .action(async (o: { agent: string; json?: boolean }) => {
    const list = await listModels(o.agent)
    if (o.json) return console.log(JSON.stringify(list, null, 2))
    for (const m of list.models) {
      const params = m.params?.map((p) => `${p.id}=${p.values.map((v) => v.value).join('|')}`).join(' ')
      console.log(`${m.id.padEnd(36)} ${m.label === m.id ? '' : m.label}${params ? `  [${params}]` : ''}${m.isDefault ? '  (default)' : ''}`)
    }
    if (list.note) console.log(inTyped(`${list.models.length ? '\n' : ''}${list.note}`, AS))
  })

program
  .command('skills')
  .description('List the skills --skill accepts by name.')
  .option('--skills-repo <repo>', 'npm:@scope/pkg[@version] or owner/repo[@ref]', DEFAULT_SKILLS_REPO)
  .action(async (o: { skillsRepo: string }) => {
    const skills = await listSkills({ repo: o.skillsRepo })
    if (!skills.length) throw new Error(`No skills were found in ${o.skillsRepo}. Check the name and your internet connection, or leave out --skills-repo to use ${DEFAULT_SKILLS_REPO}.`)
    let group: string | null | undefined
    for (const s of skills) {
      if (s.group !== group) {
        group = s.group
        console.log(`\n${group ?? 'Skills'}`)
      }
      console.log(`  ${s.name}`)
    }
  })

program
  .command('install-browser')
  .description('Install the browser the captures use, when it is not on this computer yet. `mushi work` runs it itself.')
  .action(async () => {
    // First, so a worker knows which one it needs also when the install fails (capture-browser.ts reads this line).
    const revision = /chromium-(\d+)/.exec(chromium.executablePath())?.[1]
    if (revision) console.log(`Captures use Chromium revision ${revision}.`)
    await installPlaywrightBrowsers()
    console.log('The browser for captures is installed.')
  })

program
  .command('open')
  .description('Open the dashboard for a past run.')
  .argument('[runId]', 'The run (default: the newest one)')
  .action(async (runId?: string) => {
    const repoRoot = await repoHere()
    const runs = savedRuns(repoRoot)
    if (!runs.length) throw new Error(`No repair run is saved in ${repoRoot} yet. Start one: mushi-ux ui`)
    if (runId && !runs.includes(runId)) throw new Error(`There is no run ${runId} in ${repoRoot}. Newest: ${runs.slice(0, 3).join(', ')}. Open one with: mushi-ux open ${runs[0]}`)
    const dash = await startDashboard(runDir(repoRoot, runId ?? runs[0]!))
    console.log(`Run ${runId ?? runs[0]}: ${dash.url}  (Ctrl+C to stop)`)
  })

dress(program, AS)

if (process.argv.length <= 2) {
  // Just the name: the person wants to know what this can do, which is no mistake.
  program.outputHelp()
} else {
  program.parseAsync(process.argv).catch((err: unknown) => {
    const name = process.argv[2] ?? null
    if (err instanceof CommanderError) {
      console.error(usageError(`error: ${err.message}`, name, AS).trimEnd())
      process.exit(usageExitCode(name))
    }
    console.error(inTyped(plainError(err), AS))
    process.exit(1)
  })
}
