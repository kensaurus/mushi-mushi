import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ConfigModule from '../config.js'
import type { ConnectOptions } from '../connect.js'
import { CLOUD_API_ENDPOINT } from '../endpoint.js'
import { runCli } from '../test-harness.js'
import { registerConnectCommand } from './connect-cli.js'

const PID = '11111111-2222-4333-8444-555555555555'
const state = vi.hoisted(() => ({ saved: {} as ConfigModule.CliConfig, got: [] as ConnectOptions[] }))
vi.mock('../config.js', async (importOriginal) => ({ ...(await importOriginal<typeof ConfigModule>()), loadConfig: () => state.saved }))
vi.mock('../connect.js', () => ({
  runConnect: async (opts: ConnectOptions) => {
    state.got.push(opts)
    return { ok: true, envPath: null, mcpPath: null, heartbeat: null, messages: [] }
  },
}))

beforeEach(() => {
  state.got.length = 0
  vi.stubEnv('MUSHI_API_KEY', undefined)
})

describe('mushi connect without its two ids', () => {
  it('uses the project and server the sign-in saved', async () => {
    state.saved = { apiKey: 'mushi_k', projectId: PID, endpoint: 'https://own.test/functions/v1/api' } // gitleaks:allow (made up)
    await runCli(registerConnectCommand, ['connect'])
    expect(state.got[0]).toMatchObject({ projectId: PID, endpoint: 'https://own.test/functions/v1/api' })
  })

  it('takes Mushi Mushi Cloud when no server was saved, and a flag over what was', async () => {
    state.saved = { apiKey: 'mushi_k', projectId: PID } // gitleaks:allow (made up)
    await runCli(registerConnectCommand, ['connect', '--project-id', 'p-2'])
    expect(state.got[0]).toMatchObject({ projectId: 'p-2', endpoint: CLOUD_API_ENDPOINT })
  })

  it('says how to get a project when none is saved', async () => {
    state.saved = { apiKey: 'mushi_k' } // gitleaks:allow (made up)
    const run = await runCli(registerConnectCommand, ['connect'])
    expect(state.got).toHaveLength(0)
    expect(run.exitCode).toBe(2)
    expect(run.stderr).toContain('npx mushi-mushi login')
  })
})
