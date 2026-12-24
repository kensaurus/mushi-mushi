import { beforeAll, describe, expect, it, vi } from 'vitest'
import type * as ConfigModule from '../config.js'
import { apiRoutes, refusalOf } from '../../../../scripts/lib/caller-routes.mjs'
import { errorReply, okReply, runCli, TEST_CONFIG, TEST_PROJECT_ID } from '../test-harness.js'
import { registerTddCommands } from './tdd.js'

vi.mock('../config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ConfigModule>()
  return { ...actual, loadConfig: () => ({ ...TEST_CONFIG }) }
})

// Reading the route table takes seconds on a busy machine: not in the first test's time.
beforeAll(() => void apiRoutes(), 30_000)

describe('mushi tdd improve', () => {
  it('starts the improver on a route that takes a writing key, and says how many it improved', async () => {
    const run = await runCli(registerTddCommands, ['tdd', 'improve'], () => okReply({ improved: 2, message: 'improved 2 stories' }))
    expect(run.calls).toHaveLength(1)
    expect(refusalOf({ ...run.calls[0]!, scopes: ['mcp:write'] })).toBeNull()
    expect(run.calls[0]!.body).toEqual({ project_id: TEST_PROJECT_ID })
    expect(run.stdout).toContain('Improved 2 QA stories')
  })

  it('no improvement is not shown as a success', async () => {
    const run = await runCli(registerTddCommands, ['tdd', 'improve'], () => okReply({ improved: 0, message: 'no stories to improve' }))
    expect(run.stdout).toContain('No QA story was improved')
    expect(run.stdout).not.toContain('✓')
  })

  it('a refusal ends with its reason and an error code', async () => {
    const run = await runCli(registerTddCommands, ['tdd', 'improve'], () => errorReply(429, 'QUOTA_EXCEEDED', 'Daily limit for generated tests reached (20/20).'))
    expect(run.stderr).toContain('Daily limit for generated tests reached')
    expect(run.exitCode).toBe(1)
  })
})

describe('mushi tdd run', () => {
  it('prints the id the server sends (run_id)', async () => {
    const run = await runCli(registerTddCommands, ['tdd', 'run', 'story-1'], () => ({ status: 202, body: { ok: true, data: { run_id: 'run-42', queued: true } } }))
    expect(run.calls[0]!.path).toBe(`/v1/admin/projects/${TEST_PROJECT_ID}/qa-stories/story-1/run`)
    expect(run.stdout).toContain('run-42')
    expect(run.stdout).not.toContain('undefined')
  })
})
