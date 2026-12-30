import type * as Fs from 'node:fs'
import { Command } from 'commander'
import { afterEach, describe, expect, it, vi } from 'vitest'

const spawned = vi.hoisted(() => [] as Array<{ cmd: string; argv: string[]; shell: unknown; env?: NodeJS.ProcessEnv }>)
const exits = vi.hoisted(() => [] as Array<(code: number | null) => void>)
const kills = vi.hoisted(() => [] as string[])
const login = vi.hoisted(() => ({ config: {} as Record<string, string> }))
vi.mock('../config.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadConfig: () => login.config,
}))
// npm sits beside the Node of a normal install, but not beside every Node (a distribution's own, a container's).
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof Fs>()
  return { ...actual, existsSync: (p: string) => /npx-cli\.js$/.test(p) || actual.existsSync(p) }
})
vi.mock('node:child_process', () => ({
  spawn: (cmd: string, argv: string[], opts: { shell?: unknown; env?: NodeJS.ProcessEnv }) => {
    spawned.push({ cmd, argv, shell: opts.shell, env: opts.env })
    return { on: (event: string, fn: (code: number | null) => void) => void (event === 'exit' && exits.push(fn)), kill: (s: string) => kills.push(s) }
  },
}))

import { readFileSync } from 'node:fs'
import { __resetSignalHandlersForTesting, handleInterrupt } from '../signals.js'
import { registerUxCommands, UX_PACKAGE } from './ux.js'

async function run(args: string[]) {
  const program = new Command().exitOverride()
  registerUxCommands(program)
  await program.parseAsync(['node', 'mushi', 'ux', ...args])
  return spawned.at(-1)
}

afterEach(() => {
  spawned.length = 0
  exits.length = 0
  kills.length = 0
  __resetSignalHandlersForTesting()
  delete process.env.MUSHI_UX_BIN
  login.config = {}
})

describe('mushi ux', () => {
  it('runs npm\'s npx-cli.js with the current Node and no shell, so arguments arrive intact', async () => {
    const call = await run(['run', '--dev', 'pnpm dev --port {port}', '--agent', 'cursor', '--model', 'grok-4.7?a=b&c=d'])
    // A shell (cmd.exe for the npx.cmd shim) would split "pnpm dev --port {port}"
    // and treat ^ & as operators; spawning node directly avoids it.
    expect(call?.shell).toBe(false)
    expect(call?.cmd).toBe(process.execPath)
    expect(call?.argv[0]).toMatch(/npx-cli\.js$/)
    expect(call?.argv.slice(1)).toEqual([
      '--yes',
      '--package',
      UX_PACKAGE,
      'mushi-ux',
      'run',
      '--dev',
      'pnpm dev --port {port}',
      '--agent',
      'cursor',
      '--model',
      'grok-4.7?a=b&c=d',
    ])
  })

  it('uses a local build when MUSHI_UX_BIN is set', async () => {
    process.env.MUSHI_UX_BIN = '/repo/packages/ux/dist/cli.js'
    const call = await run(['discover', '--url', 'http://localhost:5173'])
    expect(call).toMatchObject({
      cmd: process.execPath,
      argv: ['/repo/packages/ux/dist/cli.js', 'discover', '--url', 'http://localhost:5173'],
      shell: false,
    })
  })

  it('hands the studio the CLI login when there is one, and still opens it without', async () => {
    login.config = { apiKey: 'mushi_k', projectId: '542b34e0-019e-41fe-b900-7b637717bb86', endpoint: 'https://api.test' }
    const withLogin = await run(['ui'])
    expect(withLogin?.env).toMatchObject({ MUSHI_API_KEY: 'mushi_k', MUSHI_PROJECT_ID: '542b34e0-019e-41fe-b900-7b637717bb86', MUSHI_API_ENDPOINT: 'https://api.test' })
    login.config = {}
    const without = await run(['ui'])
    expect(without?.argv.slice(-1)).toEqual(['ui'])
    expect(without?.env?.MUSHI_PROJECT_ID).toBe(process.env.MUSHI_PROJECT_ID)
  })

  it('waits on Ctrl+C until mushi-ux has stopped, and passes a SIGTERM on', async () => {
    const ended = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    await run(['run', '--dev', 'x'])
    const done = vi.fn()
    const stopping = handleInterrupt('SIGINT', done)
    await Promise.resolve()
    expect(done).not.toHaveBeenCalled()
    exits.forEach((fn) => fn(0))
    await stopping
    expect(done).toHaveBeenCalledWith(130)
    // The end of mushi-ux must not end this command first, as a success: a script reads 130 (143 for SIGTERM).
    expect(ended).not.toHaveBeenCalled()
    expect(kills).toEqual([])
    __resetSignalHandlersForTesting()
    exits.length = 0
    await run(['run', '--dev', 'x'])
    const terminated = handleInterrupt('SIGTERM', done)
    await vi.waitFor(() => expect(kills).toEqual(['SIGTERM']))
    exits.forEach((fn) => fn(null))
    await terminated
    expect(done).toHaveBeenLastCalledWith(143)
    expect(ended).not.toHaveBeenCalled()
    ended.mockRestore()
  })

  it('tells mushi-ux how it was typed, so the commands it prints can be copied', async () => {
    vi.stubEnv('npm_command', '')
    expect((await run(['audit']))?.env?.MUSHI_UX_TYPED_AS).toBe('mushi ux')
    vi.stubEnv('npm_command', 'exec')
    expect((await run(['audit']))?.env?.MUSHI_UX_TYPED_AS).toBe('npx mushi-mushi ux')
    vi.unstubAllEnvs()
  })

  it('passes the login to a fresh-eyes run that files, and not to a dry run', async () => {
    login.config = { apiKey: 'mushi_k', projectId: '542b34e0-019e-41fe-b900-7b637717bb86', endpoint: 'https://api.test' }
    const filing = await run(['fresh-eyes', '--url', 'https://app.test', '--goal', 'get my first report', '--file'])
    expect(filing?.argv).toContain('fresh-eyes')
    expect(filing?.env).toMatchObject({ MUSHI_API_KEY: 'mushi_k', MUSHI_PROJECT_ID: '542b34e0-019e-41fe-b900-7b637717bb86' })
    const dry = await run(['fresh-eyes', '--url', 'https://app.test', '--goal', 'x', '--dry-run'])
    expect(dry?.env?.MUSHI_API_KEY).toBe(process.env.MUSHI_API_KEY)
  })
})

// 2026-12-25: with a range, npx's cached copy outside the sandbox and the new one inside it wanted different browsers.
describe('the ux package the CLI runs', () => {
  it('is exactly the version of the workspace @mushi-mushi/ux', () => {
    const ux = JSON.parse(readFileSync(new URL('../../../ux/package.json', import.meta.url), 'utf8')) as { version: string }
    expect(UX_PACKAGE).toBe(`@mushi-mushi/ux@${ux.version}`)
  })
})
