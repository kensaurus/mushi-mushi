import { expect, it, vi } from 'vitest'
import type * as ConfigModule from '../config.js'
import { okReply, runCli, TEST_CONFIG } from '../test-harness.js'
import { registerDiagnosticsCommands } from './diagnostics.js'

vi.mock('../config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ConfigModule>()
  return { ...actual, loadConfig: () => ({ ...TEST_CONFIG }) }
})

it('mushi test marks its report as a test, so the full diagnosis stays for the first report from the app', async () => {
  const run = await runCli(registerDiagnosticsCommands, ['test'], () => okReply({ reportId: 'r1', status: 'new' }))
  expect(run.calls).toHaveLength(1)
  expect(run.calls[0]).toMatchObject({ method: 'POST', path: '/v1/reports', body: { metadata: { source: 'cli_wizard' }, environment: { url: 'cli://test' } } })
})
