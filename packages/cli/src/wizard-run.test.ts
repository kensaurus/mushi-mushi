// Whole wizard runs with the package manager and the network stubbed and the
// CLI config in a temp folder: what the wizard says must match what happened.
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as ChildProcess from 'node:child_process'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  // Before config.ts reads them: never the developer's own config or keys.
  const home = `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/mushi-wizard-home-${process.pid}`
  for (const name of Object.keys(process.env)) if (name.startsWith('MUSHI_')) delete process.env[name]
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

import { runInit, type InitOptions } from './init.js'
import { visitsNote } from './wizard-milestones.js'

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

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mushi-wizard-run-'))
  diagnostic = { last_sdk_seen_at: null }
  paths = []
  serverProject = PROJECT
  h.installExit = 0
  h.spawned.length = 0
  process.exitCode = undefined
  vi.stubGlobal('fetch', async (url: string) => {
    const path = String(url).replace(ENDPOINT, '')
    paths.push(path)
    const reply = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    if (path === '/v1/admin/mcp/account-overview') return reply(403, { ok: false, error: { code: 'INSUFFICIENT_SCOPE', message: '' } })
    if (path === '/v1/sync/ingest-setup') {
      return reply(200, { ok: true, data: { project_id: serverProject, project_name: 'Demo', ready: false, required_complete: 2, required_total: 4, steps: [], diagnostic } })
    }
    if (path === '/v1/reports') return reply(201, { ok: true, data: { reportId: 'r-1', status: 'submitted' } })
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
  try {
    await runInit({ ...FLAGS, cwd: dir, ...options })
  } finally {
    spy.mockRestore()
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

describe('what goes into the env file', () => {
  it('a project ID with a line break changes nothing: it would add settings of its own', async () => {
    vanillaApp()
    serverProject = `${PROJECT}\nNODE_OPTIONS=--require=./x.js`
    await expect(wizard()).rejects.toThrow('nothing was changed')
    expect(existsSync(join(dir, '.env.local'))).toBe(false)
    expect(h.spawned).toEqual([])
  })
})

describe('a run ends with what is proven', () => {
  it('a first run is not "complete": the app has not checked in', async () => {
    vanillaApp()
    const out = await wizard()
    expect(out).toContain('[x] Dependencies installed')
    expect(out).toContain('[x] Settings written: .env.local')
    expect(out).toContain("[x] SDK added to your app's code: src/main.js")
    expect(out).toContain('[ ] App connected')
    expect(out).toContain('[x] Test report received')
    expect(out).toContain('Not finished yet: 4 of 5 done. Next: start your app and open it')
    expect(out).not.toContain('Setup complete.')
    expect(process.exitCode).toBeUndefined()
    expect(out).toContain('Mushi Mushi counts visits. Say so in your privacy page, or turn it off with analytics: { enabled: false }')
  })

  it('says nothing about visits where the SDK counts none', () => {
    expect(visitsNote('react-native')).toContain('counts visits')
    for (const id of ['express', 'node', 'capacitor'] as const) expect(visitsNote(id)).toBeNull()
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
