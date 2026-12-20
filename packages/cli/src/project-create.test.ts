/**
 * FILE: project-create.test.ts
 * PURPOSE: `mushi project create` file writes — `.env.local`, MCP merge, `saveConfig`.
 *
 * OVERVIEW:
 * - `persistProjectCreate` is the step the create command runs after sign-in.
 * - Tests use a temp directory so they never touch the real CLI config.
 *
 * DEPENDENCIES: vitest, node:fs/promises, ./commands/project.js
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { Command } from 'commander'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { persistProjectCreate, registerProjectCommands } from './commands/project.js'

// The command saves to the CLI's own config: point it at a temp folder before config.ts reads the variable.
const configHome = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  return (process.env['XDG_CONFIG_HOME'] = mkdtempSync(path.join(os.tmpdir(), 'mushi-project-create-home-')))
})
afterAll(() => rm(configHome, { recursive: true, force: true }))

const created = {
  endpoint: 'https://api.example.test',
  projectId: 'proj_1',
  sdkKey: 'mushi_sdk_1',
  cliKey: 'mushi_cli_1',
  consoleUrl: 'https://console.example.test',
}

/** What the CLI config holds afterwards. */
const savedConfig = {
  endpoint: created.endpoint,
  projectId: created.projectId,
  consoleUrl: created.consoleUrl,
  apiKey: created.cliKey,
  sdkKey: { projectId: created.projectId, key: created.sdkKey },
}

const ENV_KEYS = ['MUSHI_API_KEY', 'MUSHI_PROJECT_ID', 'MUSHI_API_ENDPOINT', 'MUSHI_ENDPOINT', 'MUSHI_CONSOLE_URL', 'MUSHI_PROFILE'] as const

describe('persistProjectCreate', () => {
  const dirs: string[] = []
  const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {}

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key]
      delete process.env[key]
    }
  })

  afterEach(async () => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key]
      else process.env[key] = savedEnv[key]
    }
    await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
  })

  async function tempDir(): Promise<string> {
    const d = await mkdtemp(join(tmpdir(), 'mushi-project-create-'))
    dirs.push(d)
    return d
  }

  it('creates .env.local, .cursor/mcp.json, and the CLI config', async () => {
    const cwd = await tempDir()
    const configPath = join(cwd, 'config.json')
    const res = await persistProjectCreate({ cwd, configPath, ...created })
    expect(res).toMatchObject({ envUpdated: false, mcpUpdated: false })

    const env = await readFile(join(cwd, '.env.local'), 'utf8')
    expect(env).toContain(`MUSHI_API_ENDPOINT=${created.endpoint}`)
    expect(env).toContain(`MUSHI_PROJECT_ID=${created.projectId}`)
    // The app's file gets the send-only key and never the one that can read reports.
    expect(env).toContain(`MUSHI_API_KEY=${created.sdkKey}`)
    expect(env).not.toContain(created.cliKey)

    const mcp = JSON.parse(await readFile(join(cwd, '.cursor', 'mcp.json'), 'utf8')) as {
      mcpServers: Record<string, { env?: Record<string, string> }>
    }
    expect(mcp.mcpServers.mushi?.env?.MUSHI_PROJECT_ID).toBe(created.projectId)
    expect(mcp.mcpServers.mushi?.env?.MUSHI_API_ENDPOINT).toBe(created.endpoint)
    // No key here: with the variable unset, the MCP server reads the CLI config's key.
    expect(mcp.mcpServers.mushi?.env?.MUSHI_API_KEY).toBe('${env:MUSHI_API_KEY}')
    expect(JSON.stringify(mcp)).not.toMatch(/mushi_(?:sdk|cli)_1/)

    const saved = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>
    expect(saved).toEqual(savedConfig)
  })

  it('merges .env.local and mcp.json and keeps other saved config fields', async () => {
    const cwd = await tempDir()
    const configPath = join(cwd, 'config.json')
    await writeFile(
      configPath,
      JSON.stringify({ telemetryNoticeShown: true, clientId: 'cli_abc12345' }),
      'utf8',
    )
    await writeFile(
      join(cwd, '.env.local'),
      ['DATABASE_URL=postgres://x', '# Mushi MCP — old comment', 'MUSHI_API_KEY=old', 'STRIPE_SECRET_KEY=sk_test'].join('\n'),
      'utf8',
    )
    await mkdir(join(cwd, '.cursor'))
    await writeFile(
      join(cwd, '.cursor', 'mcp.json'),
      JSON.stringify({ mcpServers: { other: { command: 'echo' }, mushi: { command: 'old' } } }),
      'utf8',
    )

    const res = await persistProjectCreate({ cwd, configPath, ...created })
    expect(res).toMatchObject({ envUpdated: true, mcpUpdated: true })

    const env = await readFile(join(cwd, '.env.local'), 'utf8')
    expect(env).toContain('DATABASE_URL=postgres://x')
    expect(env).toContain('STRIPE_SECRET_KEY=sk_test')
    expect(env).not.toContain('MUSHI_API_KEY=old')
    expect(env).not.toContain('old comment')
    expect(env).toContain(`MUSHI_API_KEY=${created.sdkKey}`)
    expect(env.match(/^# Mushi /gm)).toHaveLength(1)

    const mcp = JSON.parse(await readFile(join(cwd, '.cursor', 'mcp.json'), 'utf8')) as {
      mcpServers: Record<string, { command?: string; env?: Record<string, string> }>
    }
    expect(mcp.mcpServers.other?.command).toBe('echo')
    expect(mcp.mcpServers.mushi?.env?.MUSHI_PROJECT_ID).toBe(created.projectId)
    expect(mcp.mcpServers.mushi?.command).not.toBe('old')

    const saved = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>
    expect(saved).toEqual({ ...savedConfig, telemetryNoticeShown: true, clientId: 'cli_abc12345' })
  })

  it('is idempotent when the same project is written again', async () => {
    const cwd = await tempDir()
    const configPath = join(cwd, 'config.json')
    await persistProjectCreate({ cwd, configPath, ...created })
    const env1 = await readFile(join(cwd, '.env.local'), 'utf8')
    const mcp1 = await readFile(join(cwd, '.cursor', 'mcp.json'), 'utf8')
    const cfg1 = await readFile(configPath, 'utf8')

    const res = await persistProjectCreate({ cwd, configPath, ...created })
    expect(res).toMatchObject({ envUpdated: true, mcpUpdated: true })
    expect(await readFile(join(cwd, '.env.local'), 'utf8')).toBe(env1)
    expect(await readFile(join(cwd, '.cursor', 'mcp.json'), 'utf8')).toBe(mcp1)
    expect(await readFile(configPath, 'utf8')).toBe(cfg1)
  })

  it('keeps the send-only key out of the CLI slot when the second key could not be made and one is saved for the project', async () => {
    const cwd = await tempDir()
    const configPath = join(cwd, 'config.json')
    await persistProjectCreate({ cwd, configPath, ...created })
    await persistProjectCreate({ cwd, configPath, ...created, sdkKey: 'mushi_sdk_2', cliKey: undefined })
    const saved = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>
    expect(saved).toMatchObject({ apiKey: created.cliKey, sdkKey: { key: 'mushi_sdk_2' } })
  })
})

describe('mushi project create asks for two keys', () => {
  it.each([
    ['a new app', ['--name', 'shop'], '', ['POST /cli/projects', 'POST /cli/projects/proj_1/keys']],
    ['an existing app', [], '1\n', ['POST /cli/projects/proj_1/keys', 'POST /cli/projects/proj_1/keys']],
  ] as const)("%s: a send-only key for the app's file, and a reading key in the person's own config", async (_what, args, typed, want) => {
    const asked: Array<{ call: string; scopes: unknown }> = []
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname.replace(/^.*\/v1/, '')
      const json = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (path.endsWith('/device/start')) return json({ device_code: 'd', user_code: 'AAAA-BBBB', verification_uri: 'https://console.example.test/cli', expires_in: 60, interval: 1 })
      if (path.endsWith('/device/token')) return json({ cli_token: 't' })
      if (init?.method !== 'POST') return json({ projects: typed ? [{ id: 'proj_1', name: 'shop', slug: 'shop' }] : [] })
      const { scopes } = JSON.parse(String(init.body)) as { scopes?: string[] }
      asked.push({ call: `POST ${path}`, scopes })
      // As the server does: no scopes asked for means every one of them.
      const key = scopes?.length === 1 ? 'mushi_sdk_made' : 'mushi_cli_made'
      return json({ id: 'proj_1', name: 'shop', slug: 'shop', apiKey: key, key })
    })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const stdin = Object.getOwnPropertyDescriptor(process, 'stdin')!
    Object.defineProperty(process, 'stdin', { configurable: true, value: Readable.from(typed ? [typed] : []) })
    const before = process.cwd()
    const cwd = await mkdtemp(join(tmpdir(), 'mushi-project-create-cmd-'))
    process.chdir(cwd)
    try {
      const program = new Command().exitOverride()
      registerProjectCommands(program)
      await program.parseAsync(['node', 'mushi', 'project', 'create', '--no-browser', '--endpoint', 'https://api.example.test', ...args])
      expect(asked.map((a) => a.call)).toEqual(want)
      expect(asked.map((a) => a.scopes)).toEqual([['report:write'], ['report:write', 'mcp:read']])
      const env = await readFile(join(cwd, '.env.local'), 'utf8')
      expect(env).toContain('MUSHI_API_KEY=mushi_sdk_made')
      expect(env).not.toContain('mushi_cli_made')
      const saved = JSON.parse(await readFile(join(configHome, 'mushi', 'config.json'), 'utf8')) as Record<string, unknown>
      expect(saved).toMatchObject({ apiKey: 'mushi_cli_made', endpoint: 'https://api.example.test', projectId: 'proj_1' })
    } finally {
      process.chdir(before)
      Object.defineProperty(process, 'stdin', stdin)
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
      await rm(cwd, { recursive: true, force: true })
    }
  })
})
