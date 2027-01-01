// Whole wizard runs with the package manager and the network stubbed and the
// CLI config in a temp folder: what the wizard says must match what happened.
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as ChildProcess from 'node:child_process'
import type * as Prompts from './prompts.js'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  // Before config.ts reads them: never the developer's own config or keys.
  const home = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/mushi-wizard-home-${process.pid}`
  for (const name of Object.keys(process.env)) if (name.startsWith('MUSHI_')) delete process.env[name]
  // Nor the build server's: with CI set, the setup asks nothing.
  delete process.env.CI
  Object.assign(process.env, {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: home,
    MUSHI_NO_KEYCHAIN: '1',
    MUSHI_NO_UPDATE_CHECK: '1',
    MUSHI_NO_TELEMETRY: '1',
    MUSHI_CONSOLE_URL: 'https://console.test',
  })
  return { home, installExit: 0, spawned: [] as Array<{ cmd: string; args: string[]; shell: unknown }> }
})

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcess>()),
  spawn: (cmd: string, args: string[], opts: { shell?: unknown }) => {
    h.spawned.push({ cmd, args, shell: opts.shell })
    const child = new EventEmitter()
    setImmediate(() => child.emit('exit', h.installExit))
    return child
  },
}))

// The wizard looks for the diagnosis every two seconds; here without the pause.
vi.mock('node:timers/promises', () => ({ setTimeout: async () => undefined }))

/** What a person types at "Count visits?"; null when the run may not ask. Every other question is answered with no. */
const typed = vi.hoisted(() => ({ answer: null as string | null, asked: [] as string[], confirmed: [] as string[] }))
/** What a person types at "What is wrong in your app right now?": '' is Enter, null is Escape. */
const problem = vi.hoisted(() => ({ answer: null as string | null, asked: 0, refused: undefined as string | undefined }))
vi.mock('./prompts.js', async (importOriginal) => ({
  ...(await importOriginal<typeof Prompts>()),
  isCancel: (value: unknown) => typeof value === 'symbol',
  confirm: async ({ message }: { message: string }) => {
    typed.confirmed.push(message)
    return /init (snippet|block)/.test(message)
  },
  text: async ({ message, validate }: { message: string; validate: (v: string) => string | undefined }) => {
    if (message.startsWith('What is wrong')) {
      problem.asked++
      if (problem.answer === null) return Symbol.for('test:cancel')
      problem.refused = validate(problem.answer)
      // The real prompt keeps a refused answer in the box; this person then clears it and presses Enter.
      return problem.refused ? '' : problem.answer
    }
    typed.asked.push(message)
    if (typed.answer === null) throw new Error(`asked: ${message}`)
    expect(validate('')).toBe('Type yes or no.')
    expect(validate(typed.answer)).toBeUndefined()
    return typed.answer
  },
}))

import { saveConfig } from './config.js'
import { runInit, type InitOptions } from './init.js'

const ENDPOINT = 'https://api.test/functions/v1/api'
const PROJECT = '11111111-2222-4333-8444-555555555555'
const KEY = 'mushi_wizard_test_key_01' // gitleaks:allow — fake key
const FLAGS: InitOptions = { projectId: PROJECT, apiKey: KEY, endpoint: ENDPOINT, yes: true }
const APP_CHECK_IN = {
  last_sdk_seen_at: '2026-12-20T09:30:00Z',
  last_sdk_origin: 'http://localhost:5173',
  last_sdk_user_agent: 'Mozilla/5.0',
}

let dir: string
let diagnostic: Record<string, unknown>
let paths: string[]
/** The project ID the server answers with. */
let serverProject: string
/** The report the wizard sent, how its sending is answered, and what each look at it returns (the last one stays). */
let sent: Record<string, unknown> | null
let sendStatus: number
let looks: Array<{ status?: number; row?: Record<string, unknown> }>
let githubReady: boolean

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mushi-wizard-run-'))
  diagnostic = { last_sdk_seen_at: null }
  paths = []
  serverProject = PROJECT
  sent = null
  sendStatus = 201
  looks = []
  githubReady = true
  Object.assign(problem, { answer: null, asked: 0, refused: undefined })
  h.installExit = 0
  h.spawned.length = 0
  process.exitCode = undefined
  vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
    const path = String(url).replace(ENDPOINT, '')
    paths.push(path)
    const reply = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    if (path === '/v1/admin/mcp/account-overview') return reply(403, { ok: false, error: { code: 'INSUFFICIENT_SCOPE', message: '' } })
    if (path === '/v1/sync/ingest-setup') {
      return reply(200, { ok: true, data: { project_id: serverProject, project_name: 'Demo', ready: false, required_complete: 2, required_total: 4, steps: [], diagnostic } })
    }
    if (path === '/v1/reports') {
      sent = JSON.parse(init?.body ?? '{}')
      return sendStatus === 201
        ? reply(201, { ok: true, data: { reportId: 'r-1', status: 'submitted' } })
        : reply(sendStatus, { ok: false, error: { code: 'QUOTA_EXCEEDED', message: '' } })
    }
    if (path === '/v1/admin/reports/r-1') {
      const look = looks.length > 1 ? looks.shift()! : looks[0]!
      return reply(look.status ?? 200, { ok: true, data: look.row ?? {} })
    }
    if (path === `/v1/admin/projects/${PROJECT}/preflight`) return reply(200, { ok: true, data: { checks: [{ key: 'github', ready: githubReady }] } })
    throw new Error(`unexpected request: ${path}`)
  })
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  rmSync(h.home, { recursive: true, force: true })
  vi.unstubAllGlobals()
  process.exitCode = undefined
})
afterAll(() => { process.exitCode = undefined })

/** Run the wizard and return what it printed, without colours or box lines. */
async function wizard(options: InitOptions = {}): Promise<string> {
  let out = ''
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out += String(chunk); return true })
  // Without a terminal a finished step is one plain line; the test runner keeps those away from stdout.
  const lines = vi.spyOn(console, 'log').mockImplementation((...args) => { out += `${args.join(' ')}\n` })
  try {
    await runInit({ ...FLAGS, cwd: dir, ...options })
  } finally {
    spy.mockRestore()
    lines.mockRestore()
  }
  // eslint-disable-next-line no-control-regex
  return out.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/[│╮╯├─◇◆●▲■└┌]/g, ' ').replace(/\s+/g, ' ')
}

function vanillaApp(): void {
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo' }))
  // Pins npm: without a lockfile the wizard follows whatever started this test run.
  writeFileSync(join(dir, 'package-lock.json'), '{}')
  writeFileSync(join(dir, 'index.html'), '<script src="src/main.js"></script>')
  mkdirSync(join(dir, 'src'))
  writeFileSync(join(dir, 'src/main.js'), "console.log('app')\n")
}

const tty = { in: process.stdin.isTTY, out: process.stdout.isTTY }
/** A run at a terminal, where a person answers. */
async function atTerminal(answer: string, framework: InitOptions['framework'] = 'vanilla'): Promise<string> {
  Object.assign(process.stdin, { isTTY: true })
  Object.assign(process.stdout, { isTTY: true })
  typed.answer = answer
  try {
    return await wizard({ yes: false, framework })
  } finally {
    typed.answer = null
    Object.assign(process.stdin, { isTTY: tty.in })
    Object.assign(process.stdout, { isTTY: tty.out })
  }
}

describe('a key the server does not accept', () => {
  it('is no surprise of ours: the error names the way out and nothing is written', async () => {
    vanillaApp()
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ok: false, error: { code: 'INVALID_API_KEY', message: 'Invalid or inactive API key' } }), { status: 401 }))
    await expect(wizard()).rejects.toMatchObject({ code: 'E_AUTH_INVALID', hint: expect.stringContaining('sign in with the browser') })
    expect(existsSync(join(dir, '.env.local'))).toBe(false)
  })
})

describe('no connection', () => {
  // Both ways in: the browser sign-in, and a key that was passed in.
  it.each([['the sign-in', { projectId: undefined, apiKey: undefined }], ['a key', {}]])('%s says so, asks for no key and writes nothing', async (_way, flags) => {
    vanillaApp()
    vi.stubGlobal('fetch', async () => { throw new TypeError('fetch failed') })
    await expect(wizard(flags)).rejects.toMatchObject({
      code: 'E_NETWORK',
      message: 'Could not reach Mushi Mushi. Check your connection and run the same command again.',
      hint: undefined,
    })
    expect(existsSync(join(dir, '.env.local'))).toBe(false)
    expect(h.spawned).toEqual([])
  })
})

describe('the connection drops while the sign-in waits for approval', () => {
  const start = { device_code: 'dc', user_code: 'ABCD-EFGH', verification_uri: 'https://console.test/cli-auth', expires_in: 600, interval: 0.001 }
  const signIn = (poll: () => Response) => vi.stubGlobal('fetch', async (url: string) => {
    if (String(url).endsWith('/device/start')) return new Response(JSON.stringify({ ok: true, data: start }))
    return poll()
  })

  it('says so, and does not ask to approve again or for a key', async () => {
    vanillaApp()
    signIn(() => { throw new TypeError('fetch failed') })
    await expect(wizard({ projectId: undefined, apiKey: undefined })).rejects.toMatchObject({ code: 'E_NETWORK', hint: undefined })
    expect(existsSync(join(dir, '.env.local'))).toBe(false)
  })

  it('a server that answers with an error is not "no connection"', async () => {
    vanillaApp()
    signIn(() => new Response('{}', { status: 502 }))
    await expect(wizard({ projectId: undefined, apiKey: undefined })).rejects.toMatchObject({ code: 'E_AUTH_MISSING' })
  })
})

describe('what goes into the env file', () => {
  it('a project ID with a line break changes nothing: it would add settings of its own', async () => {
    vanillaApp()
    serverProject = `${PROJECT}\nNODE_OPTIONS=--require=./x.js`
    await expect(wizard()).rejects.toThrow('nothing was changed')
    expect(existsSync(join(dir, '.env.local'))).toBe(false)
    expect(h.spawned).toEqual([])
  })
})

describe('"Count visits?"', () => {
  const code = () => readFileSync(join(dir, 'src/main.js'), 'utf8')
  beforeEach(() => { typed.asked.length = 0 })

  it('a no is written into the app and stays there in every later run', async () => {
    vanillaApp()
    const out = await atTerminal('no')
    expect(out).toContain('Yes sends this for everyone who uses your app')
    expect(out).toContain('counts no visits. To record some for a while')
    expect(code()).toContain("trackSessions: 'on-demand',")
    const first = code()

    expect(await wizard()).toContain('counts no visits')
    expect(await atTerminal('yes')).toContain('counts no visits')
    expect(code()).toBe(first)
    expect(typed.asked).toHaveLength(1)
  })

  it('a yes is written down too', async () => {
    vanillaApp()
    expect(await atTerminal('yes')).toContain('counts visits, as you chose')
    expect(code()).toContain('trackSessions: true,')
  })

  // An AI editor usually runs --yes, and nobody saw the question: counting everyone's visits is the owner's to choose.
  it('--yes asks nothing, writes that visits are off and says so', async () => {
    vanillaApp()
    expect(await wizard({ dryRun: true })).toContain('Visits: not counted.')
    const out = await wizard()
    expect(out).toContain('counts no visits. To record some for a while')
    expect(out).not.toMatch(/counts visits|visits are counted/i)
    expect(code()).toContain("trackSessions: 'on-demand',")
    expect(typed.asked).toEqual([])
  })

  it('--yes prints the setting where the code is pasted by hand', async () => {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo', dependencies: { react: '19.0.0', vite: '6.0.0' } }))
    writeFileSync(join(dir, 'package-lock.json'), '{}')
    mkdirSync(join(dir, 'src'))
    expect(await wizard()).toContain("trackSessions: 'on-demand',")
  })

  it('a yes from before stays a yes in a --yes run', async () => {
    vanillaApp()
    await atTerminal('yes')
    const first = code()
    expect(await wizard()).toContain('counts visits, as you chose')
    expect(code()).toBe(first)
  })

  it.each([
    ["trackSessions: 'on-demand'", 'counts no visits'],
    ['trackSessions: false', 'counts no visits'],
    ['', 'counts visits. Say so in your privacy page'],
  ])('an app whose own code has "%s" keeps it, and the last line says what it does', async (setting, said) => {
    vanillaApp()
    const own = `import { Mushi } from 'mushi-mushi'\nMushi.init({ ${setting} })\n`
    writeFileSync(join(dir, 'src/main.js'), own)
    expect(await wizard()).toContain(said)
    expect(code()).toBe(own)
  })

  it('an app that already uses the SDK is not asked and not changed', async () => {
    vanillaApp()
    writeFileSync(join(dir, 'src/main.js'), "import { Mushi } from 'mushi-mushi'\nMushi.init({})\n")
    await atTerminal('no')
    expect(typed.asked).toEqual([])
    expect(code()).not.toContain('trackSessions')
  })
})

it('asks nothing about rewards: a yes changed no setting', async () => {
  vanillaApp()
  typed.confirmed.length = 0
  const out = await atTerminal('no')
  expect(typed.confirmed.length).toBeGreaterThan(0)
  expect(`${typed.confirmed.join()}${out}`).not.toMatch(/reward/i)
})

describe('an Angular app', () => {
  const FILE = 'src/environments/mushi.ts'
  function angularApp(): void {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo', dependencies: { '@angular/core': '^19.0.0' } }))
    writeFileSync(join(dir, 'package-lock.json'), '{}')
    mkdirSync(join(dir, 'src'))
  }

  it('gets its settings in a file the Angular CLI compiles, with the address of its own server', async () => {
    angularApp()
    expect(await wizard({ dryRun: true })).toContain(`Settings: write your project ID and key to ${FILE}`)
    expect(existsSync(join(dir, FILE))).toBe(false)

    const out = await wizard()
    const written = readFileSync(join(dir, FILE), 'utf8')
    expect(written).toContain(`projectId: "${PROJECT}"`)
    expect(written).toContain(`apiKey: "${KEY}"`)
    expect(written).toContain(`apiEndpoint: "${ENDPOINT}"`)
    expect(existsSync(join(dir, '.env.local'))).toBe(false)
    expect(out).toContain(`[x] Settings written: ${FILE}`)
    expect(out).toContain("import { mushi } from '../environments/mushi'")
    expect(out).not.toContain('import.meta.env')
    expect(out).not.toContain('Before you deploy')

    expect(await wizard()).toContain(`settings in ${FILE} are already up to date`)
  })

  it('the answer about visits still goes into its snippet', async () => {
    angularApp()
    expect(await atTerminal('no', 'angular')).toMatch(/\.\.\.mushi, trackSessions: 'on-demand',/)
  })
})

it('an SDK that does not read the address gets the line for your own server, also in an app that already uses it', async () => {
  const LINE = 'apiEndpoint: process.env.REACT_APP_MUSHI_API_ENDPOINT,'
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo', dependencies: { react: '19.0.0', 'react-scripts': '5.0.1' } }))
  writeFileSync(join(dir, 'package-lock.json'), '{}')
  mkdirSync(join(dir, 'src'))
  expect(await wizard()).toContain(LINE)
  const app = (extra: string) => writeFileSync(join(dir, 'src/index.tsx'), `import { MushiProvider } from 'mushi-mushi/react'\nconst config = { projectId, ${extra} }`)
  app('')
  expect(await wizard()).toContain(LINE)
  app(LINE)
  expect(await wizard()).not.toContain('hosted Mushi Mushi server')
})

describe('a run ends with what is proven', () => {
  it('a first run is not "complete": the app has not checked in', async () => {
    vanillaApp()
    const out = await wizard()
    expect(out).toContain('[x] Dependencies installed')
    expect(out).toContain('[x] Settings written: .env.local')
    expect(out).toContain("[x] SDK added to your app's code: src/main.js")
    expect(out).toContain('[ ] App connected')
    expect(out).toContain('[x] Report received')
    expect(out).toContain('Not finished yet: 4 of 5 done. Next: start your app, open it and send one report with the report button, then run `npx mushi-mushi doctor`')
    expect(out).not.toContain('Setup complete.')
    expect(process.exitCode).toBeUndefined()
    expect(out).toContain('Mushi Mushi counts no visits.')
  })

  it('"Setup complete." once the app itself has checked in with these settings', async () => {
    vanillaApp()
    await wizard()
    diagnostic = APP_CHECK_IN
    const out = await wizard()
    expect(out).toContain('already up to date')
    expect(out).toContain('[x] App connected: last check-in 2026-12-20 09:30 UTC from http://localhost:5173')
    expect(out).toContain('Setup complete.')
  })

  it('a check-in from a terminal, or from before the settings changed, is not the app', async () => {
    vanillaApp()
    diagnostic = APP_CHECK_IN
    expect(await wizard()).toContain('[ ] App connected')
    diagnostic = { last_sdk_seen_at: '2026-12-20T10:00:00Z', last_sdk_origin: null, last_sdk_user_agent: 'node' }
    expect(await wizard()).toContain('[ ] App connected')
  })

  it('checks the key without leaving a check-in of its own', async () => {
    vanillaApp()
    await wizard({ sendTestReport: false })
    expect(paths).toContain('/v1/sync/ingest-setup')
    expect(paths).not.toContain('/v1/sync/whoami')
    expect(paths).not.toContain('/v1/reports')
  })

  it('says the test report comes from the terminal, not the app', async () => {
    vanillaApp()
    const out = await wizard()
    expect(out).toContain('The server received the test report this terminal sent')
    expect(out).toMatch(/sent from this terminal, so it doesn't prove the SDK in your app works/)
  })
})

describe('a failed install is a failure', () => {
  it('exits 1 with the command to run, keeps the settings, and does not break the app', async () => {
    vanillaApp()
    h.installExit = 1
    const out = await wizard()
    expect(process.exitCode).toBe(1)
    expect(out).toContain('[ ] Dependencies installed: the install failed; run `npm install mushi-mushi`')
    expect(out).toContain('Setup failed: the install did not finish. Run `npm install mushi-mushi`')
    expect(out).not.toContain('Setup complete.')
    expect(readFileSync(join(dir, '.env.local'), 'utf8')).toContain(`VITE_MUSHI_PROJECT_ID=${PROJECT}`)
    expect(readFileSync(join(dir, 'src/main.js'), 'utf8')).toBe("console.log('app')\n")
  })

  it('never starts the package manager through a shell or a .cmd shim', async () => {
    vanillaApp()
    await wizard()
    expect(h.spawned).toHaveLength(1)
    expect(h.spawned[0]!.shell).toBe(false)
    expect(h.spawned[0]!.cmd).not.toMatch(/\.cmd$/)
    expect(h.spawned[0]!.args.slice(-2)).toEqual(['install', 'mushi-mushi'])
  })

  it('never spawns npm.cmd on Windows, whatever computer runs this test', async () => {
    vanillaApp()
    const real = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...real, value: 'win32' })
    try {
      await wizard()
    } finally {
      Object.defineProperty(process, 'platform', real)
    }
    expect(h.spawned.filter((s) => s.cmd.endsWith('.cmd') || s.shell !== false)).toEqual([])
  })

  it('--skip-install without the SDK on disk is still to do, not a failure', async () => {
    vanillaApp()
    const out = await wizard({ skipInstall: true })
    expect(out).toContain('[ ] Dependencies installed: run `npm install mushi-mushi`')
    expect(process.exitCode).toBeUndefined()
  })
})

describe('--dry-run says what the same flags will do', () => {
  function files(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!e.isFile()) continue
      const path = join(e.parentPath, e.name)
      out[path.slice(dir.length + 1).replace(/\\/g, '/')] = readFileSync(path, 'utf8')
    }
    return out
  }

  for (const yes of [true, undefined]) {
    it(`names every file the run changes (${yes ? '--yes' : 'no --yes, in a terminal that cannot ask'})`, async () => {
      vanillaApp()
      writeFileSync(join(dir, '.env.local'), 'OTHER=1\nMUSHI_WEBHOOK_SECRET=mine\nVITE_MUSHI_PROJECT_ID=old\nVITE_MUSHI_API_KEY=old\n')
      // Without --yes only the full flag set can run unasked.
      const flags: InitOptions = { yes, framework: 'vanilla' }
      const before = files()
      const preview = await wizard({ ...flags, dryRun: true })
      expect(files()).toEqual(before)
      expect(existsSync(h.home)).toBe(false)

      const run = await wizard(flags)
      const after = files()
      const changed = Object.keys(after).filter((f) => after[f] !== before[f])
      expect(changed.sort()).toEqual(['.env.local', 'src/main.js'])
      for (const file of changed) expect(preview, file).toContain(file)

      // Both say what is replaced, and that nobody is asked.
      expect(preview).toMatch(/replace VITE_MUSHI_PROJECT_ID, VITE_MUSHI_API_KEY; .*without asking/)
      expect(run).toContain('replaced VITE_MUSHI_PROJECT_ID, VITE_MUSHI_API_KEY without asking')
      expect(preview).toMatch(/add the init block in src\/main\.js, without asking/)
      expect(run).toContain('init block in src/main.js without asking')
      const command = /mushi-mushi login --project-id/
      expect(command.test(run)).toBe(/Editor key: not made/.test(preview))
      expect(preview).toContain('Test report: send one from this terminal')

      expect(after['.env.local']).toContain('OTHER=1')
      expect(after['.env.local']).toContain('MUSHI_WEBHOOK_SECRET=mine')
      expect(after['.env.local']).not.toContain('=old')
    })
  }

  it('a terminal that cannot ask is told the real run needs --yes', async () => {
    vanillaApp()
    const out = await wizard({ yes: undefined, projectId: undefined, apiKey: undefined, dryRun: true })
    expect(out).toContain("can't answer questions, so set up with --yes")
    expect(out).toContain('without asking')
  })
})

describe('plain Node', () => {
  it('writes bare names to .env, which is the file the start script loads', async () => {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'api', scripts: { start: 'node --env-file=.env server.mjs' } }))
    const out = await wizard({ framework: 'node' })
    expect(readFileSync(join(dir, '.env'), 'utf8')).toContain(`\nMUSHI_PROJECT_ID=${PROJECT}\nMUSHI_API_KEY=${KEY}\n`)
    expect(existsSync(join(dir, '.env.local'))).toBe(false)
    expect(out).toContain('src/instrument.mjs')
    expect(out).toContain('start your server and send the sample bug above')
    expect(out).toContain('Your deployed server needs these too')
  })
})

describe('"What is wrong in your app right now?"', () => {
  const PROBLEM = 'The save button does nothing on my phone'
  const LINK = 'https://console.test/reports/r-1'
  const READ_KEY = 'mushi_saved_read_key_01' // gitleaks:allow — fake key
  /** A run at a terminal by someone whose earlier sign-in saved a key that can read reports. */
  async function answering(answer: string | null): Promise<string> {
    vanillaApp()
    mkdirSync(h.home, { recursive: true })
    saveConfig({ apiKey: READ_KEY, projectId: PROJECT, endpoint: ENDPOINT, apiKeyEndpoint: ENDPOINT })
    problem.answer = answer
    return atTerminal('yes')
  }
  const diagnosed = { status: 'classified', summary: 'Save does nothing', stage2_analysis: { rootCause: 'The tap handler\nis missing' } }

  it('sends the answer as the person\'s own report and prints the diagnosis', async () => {
    looks = [{ row: { status: 'new' } }, { row: diagnosed }]
    const out = await answering(PROBLEM)
    expect(sent).toMatchObject({ description: PROBLEM, metadata: { source: 'cli_wizard_own' }, environment: { url: 'cli://wizard' } })
    expect(out).toContain('Your answer goes to your own server at api.test, and to the AI you set up there')
    expect(out).toContain('Please leave out passwords, keys and personal details')
    expect(out).toContain('What happens: Save does nothing Likely cause: The tap handler is missing')
    expect(out).toContain(`Full report: ${LINK}`)
    expect(out).not.toContain("can't name a file")
    expect(out).toContain('[x] Report received: your own')
  })

  it('says when no GitHub repo is connected, and where to connect one', async () => {
    looks = [{ row: diagnosed }]
    githubReady = false
    expect(await answering(PROBLEM)).toMatch(/can't name a file yet, because no GitHub repo is connected.*integrations\/config#platform-card-github/)
  })

  it('takes terminal control characters out of what the model wrote', async () => {
    looks = [{ row: { ...diagnosed, summary: 'Sa\u001b]0;x\u0007ve\u001b[2J\u202e fails', stage2_analysis: null } }]
    const raw = await answering(PROBLEM)
    expect(raw).toContain('What happens: Sa]0;xve fails Mushi Mushi could not tell the cause')
  })

  it('Enter sends the marked test report and waits for nothing', async () => {
    const out = await answering('')
    expect(problem.refused).toBeUndefined()
    expect(sent).toMatchObject({ description: 'Test report from the mushi-mushi setup wizard', metadata: { source: 'cli_wizard' } })
    expect(paths).not.toContain('/v1/admin/reports/r-1')
    expect(out).toContain('The server received the test report this terminal sent')
  })

  it('Escape sends nothing', async () => {
    await answering(null)
    expect(problem.asked).toBe(1)
    expect(sent).toBeNull()
  })

  it('--yes and CI ask nothing and wait for nothing', async () => {
    vanillaApp()
    await wizard()
    expect(sent).toMatchObject({ metadata: { source: 'cli_wizard' } })
    vi.stubEnv('CI', 'true')
    try {
      await atTerminal('yes')
    } finally {
      vi.unstubAllEnvs()
    }
    expect(problem.asked).toBe(0)
    expect(sent).toMatchObject({ metadata: { source: 'cli_wizard' } })
    expect(paths).not.toContain('/v1/admin/reports/r-1')
  })

  it('an answer the server would refuse is caught at the prompt', async () => {
    await answering('Save is broken')
    expect(problem.refused).toContain('at least 20 characters')
  })

  it.each([
    [{ status: 'new', processing_error: 'quota_exceeded:NO_SUBSCRIPTION_OVER_FREE' }, "This month's diagnoses are used up, so there is no answer yet"],
    [{ status: 'classified', summary: 'guess', processing_error: 'stage1_llm_unavailable: no key' }, 'no AI answered on your server. Check its AI key: https://console.test/settings?tab=byok'],
    [{ status: 'dismissed' }, `You can read the answer here: ${LINK}`],
  ])('a report without a diagnosis says why: %o', async (row, text) => {
    looks = [{ row }]
    const out = await answering(PROBLEM)
    expect(out).toContain(text)
    expect(out).toContain(LINK)
    expect(out).not.toContain('What happens:')
  })

  it('a key that can only send, and a key the server refuses, get the link', async () => {
    looks = [{ status: 403 }]
    expect(await answering(PROBLEM)).toContain(`Your report arrived. You can read the answer here: ${LINK}`)
    paths = []
    saveConfig({ apiKey: KEY, projectId: PROJECT, endpoint: ENDPOINT, apiKeyEndpoint: ENDPOINT })
    problem.answer = PROBLEM
    expect(await atTerminal('yes')).toContain(`Your report arrived. You can read the answer here: ${LINK}`)
    expect(paths).not.toContain('/v1/admin/reports/r-1')
  })

  it('a refused report is not called saved, and the setup still ends with its checklist', async () => {
    sendStatus = 402
    const out = await answering(PROBLEM)
    expect(out).toContain('yours was not saved. See your plan: https://console.test/billing')
    expect(out).toContain('[ ] Report received')
    expect(process.exitCode).toBeUndefined()
  })
})

describe('a Next.js app: the button needs two files', () => {
  const PROVIDERS = "'use client'\nimport { MushiProvider } from 'mushi-mushi/react'\nexport function Providers({ children }) { return <MushiProvider config={{}}>{children}</MushiProvider> }\n"
  const TICK = "[x] SDK added to your app's code"
  function nextApp(files: Record<string, string> = {}): void {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo', dependencies: { next: '16.0.0', react: '19.0.0' } }))
    writeFileSync(join(dir, 'package-lock.json'), '{}')
    mkdirSync(join(dir, 'src/app'), { recursive: true })
    writeFileSync(join(dir, 'src/app/layout.tsx'), 'export default function RootLayout({ children }) { return <html><body>{children}</body></html> }\n')
    for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text)
  }

  it('prints both, names the real paths, and changes neither', async () => {
    nextApp()
    const before = readFileSync(join(dir, 'src/app/layout.tsx'), 'utf8')
    const out = await wizard()
    expect(out).toContain('// src/app/providers.tsx')
    expect(out).toContain('src/app/layout.tsx')
    expect(out).toContain('<Providers>{children}</Providers>')
    expect(out).toContain('The button does not show until you do this')
    expect(out).toContain('Two edits left')
    expect(out).not.toContain(TICK)
    expect(readFileSync(join(dir, 'src/app/layout.tsx'), 'utf8')).toBe(before)
  })

  it('the first file alone: no tick, and the second file is printed again', async () => {
    nextApp({ 'src/app/providers.tsx': PROVIDERS })
    const out = await wizard()
    expect(out).toContain("[ ] SDK added to your app's code: added, not yet used: in src/app/layout.tsx, wrap {children} in <Providers>")
    expect(out).toContain('<Providers>{children}</Providers>')
    expect(out).not.toContain('already uses Mushi Mushi')
    expect(await wizard({ dryRun: true })).toContain('src/app/layout.tsx does not use it yet')
  })

  it('both files: ticked, and nothing left to paste', async () => {
    nextApp({ 'src/app/providers.tsx': PROVIDERS, 'src/app/layout.tsx': "import { Providers } from './providers'\nexport default ({ children }) => <html><body><Providers>{children}</Providers></body></html>\n" })
    const out = await wizard()
    expect(out).toContain(`${TICK}: src/app/layout.tsx`)
    expect(out).not.toContain('The button does not show until you do this')
  })
})

it('an import that nothing uses: no "already uses", the code is printed, and the checklist says what to do', async () => {
  vanillaApp()
  writeFileSync(join(dir, 'src/main.js'), "import { Mushi } from 'mushi-mushi'\nconsole.log('app')\n")
  const out = await wizard()
  expect(out).not.toContain('already uses Mushi Mushi')
  expect(out).toContain('src/main.js imports Mushi Mushi, but nothing starts it yet')
  expect(out).toContain('Mushi.init({')
  expect(out).toContain("[ ] SDK added to your app's code: added, not yet used: start it in src/main.js")
  expect(await wizard({ dryRun: true })).toContain('src/main.js imports Mushi Mushi but does not start it')
})
