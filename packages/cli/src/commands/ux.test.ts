import type * as Fs from 'node:fs'
import { Command } from 'commander'
import { afterEach, describe, expect, it, vi } from 'vitest'

const spawned = vi.hoisted(() => [] as Array<{ cmd: string; argv: string[]; shell: unknown; env?: NodeJS.ProcessEnv }>)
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
    return { on: () => undefined }
  },
}))

import { readFileSync } from 'node:fs'
import { registerUxCommands, UX_PACKAGE } from './ux.js'

async function run(args: string[]) {
  const program = new Command().exitOverride()
  registerUxCommands(program)
  await program.parseAsync(['node', 'mushi', 'ux', ...args])
  return spawned.at(-1)
}

afterEach(() => {
  spawned.length = 0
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
      '@mushi-mushi/ux@^0.7.0',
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

  it('passes the login to a fresh-eyes run that files, and not to a dry run', async () => {
    login.config = { apiKey: 'mushi_k', projectId: '542b34e0-019e-41fe-b900-7b637717bb86', endpoint: 'https://api.test' }
    const filing = await run(['fresh-eyes', '--url', 'https://app.test', '--goal', 'get my first report', '--file'])
    expect(filing?.argv).toContain('fresh-eyes')
    expect(filing?.env).toMatchObject({ MUSHI_API_KEY: 'mushi_k', MUSHI_PROJECT_ID: '542b34e0-019e-41fe-b900-7b637717bb86' })
    const dry = await run(['fresh-eyes', '--url', 'https://app.test', '--goal', 'x', '--dry-run'])
    expect(dry?.env?.MUSHI_API_KEY).toBe(process.env.MUSHI_API_KEY)
  })
})

// N14 2026-12-05: the CLI asked npx for ux ^0.5.0, which on 0.x never reaches 0.6 or 0.7, so the
// worker's branch capture ran `mushi-ux capture` on 0.5.2: "unknown command 'capture'".
describe('the ux package the CLI runs', () => {
  it('is a range the workspace @mushi-mushi/ux version is in (0.x caret: same minor)', () => {
    const ux = JSON.parse(readFileSync(new URL('../../../ux/package.json', import.meta.url), 'utf8')) as { version: string }
    const m = /^@mushi-mushi\/ux@\^(\d+)\.(\d+)\.(\d+)$/.exec(UX_PACKAGE)
    expect(m).not.toBeNull()
    const [maj, min, pat] = m!.slice(1).map(Number) as [number, number, number]
    const [vMaj, vMin, vPat] = ux.version.split(/[.-]/).map(Number) as [number, number, number]
    expect(vMaj).toBe(maj)
    // Caret on 0.x pins the minor; on 1+ it pins the major only.
    if (maj === 0) expect(vMin).toBe(min)
    else expect(vMin).toBeGreaterThanOrEqual(min)
    expect(vMin > min || vPat >= pat).toBe(true)
  })
})
