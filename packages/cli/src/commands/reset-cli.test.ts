import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { okReply, runCli } from '../test-harness.js'
import { registerResetCommand } from './reset-cli.js'

const PID = '11111111-2222-4333-8444-555555555555'

describe('mushi reset', () => {
  beforeEach(() => { vi.stubEnv('MUSHI_CONSOLE_URL', 'https://console.test') })
  afterEach(() => { vi.unstubAllEnvs() })

  it.each([[['reset']], [['reset', PID]], [['reset', PID, '--confirm']]])('%j calls nothing, says where an app is deleted and fails', async (argv) => {
    const run = await runCli(registerResetCommand, argv, () => okReply({ ok: true }))
    expect(run.calls).toEqual([])
    expect(run.exitCode).toBe(1)
    expect(run.stderr).toContain('Nothing was deleted.')
    expect(run.stderr).toContain('https://console.test/projects')
  })

  it('fails with --json too, so a script does not read it as success', async () => {
    const run = await runCli(registerResetCommand, ['reset', PID, '--confirm', '--json'], () => okReply({ ok: true }))
    expect(run.calls).toEqual([])
    expect(run.exitCode).toBe(1)
    expect(JSON.parse(run.stdout)).toEqual({ ok: false, error: { code: 'CONSOLE_ONLY', message: expect.stringContaining('https://console.test/projects') } })
  })
})
