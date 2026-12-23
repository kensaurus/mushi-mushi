import { describe, expect, it, vi } from 'vitest'
import type * as ConfigModule from '../config.js'
import { errorReply, okReply, runCli, type RecordedCall } from '../test-harness.js'
import { registerSkillsCommands } from './skills.js'

vi.mock('../config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ConfigModule>()
  return {
    ...actual,
    loadConfig: () => ({ apiKey: 'mushi_test_key_0123', endpoint: 'https://api.test/functions/v1/api', projectId: '11111111-2222-4333-8444-555555555555' }), // gitleaks:allow — fake key for the CLI test harness
  }
})

const PID = '11111111-2222-4333-8444-555555555555'
const SRC = '22222222-3333-4444-8555-666666666666'
const NOTICE = 'Mushi Mushi kept out the new version of the skill "deploy". scripts/setup.sh hides code.'

/** The source list and one sync answer. The list carries the notice the sync stored. */
const server = (sync: unknown, notice: string | null = NOTICE) => (call: RecordedCall) =>
  call.method === 'POST' ? okReply(sync) : okReply([{ id: SRC, repo_slug: 'acme/skills', last_sync_error: notice }])

describe('mushi skills sync', () => {
  it('counts a kept-out skill on its own, not as an error, and prints the notice', async () => {
    const run = await runCli(registerSkillsCommands, ['skills', 'sync'], server({ synced: 2, skipped: 1, failed: 0, kept_out: 1, errors: 1 }))
    expect(run.stdout).toContain('Done: 2 synced, 1 skipped, 1 kept out, 0 errors')
    expect(run.stdout).toContain(NOTICE)
    expect(run.stderr).toBe('')
    expect(run.exitCode).toBe(0)
  })

  it('still counts files that failed as errors beside a kept-out skill', async () => {
    const run = await runCli(registerSkillsCommands, ['skills', 'sync'], server({ synced: 0, skipped: 0, failed: 2, kept_out: 1, errors: 3 }))
    expect(run.stdout).toContain('1 kept out, 2 errors')
  })

  it('reads the notice for a single source too', async () => {
    const run = await runCli(registerSkillsCommands, ['skills', 'sync', '--source-id', SRC], server({ synced: 0, skipped: 0, kept_out: 1, errors: 1 }))
    expect(run.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `POST /v1/admin/skills/sources/${SRC}/sync`,
      `GET /v1/admin/skills/sources?project_id=${PID}`,
    ])
    expect(run.stdout).toContain(NOTICE)
  })

  it('says where to look when the notice cannot be read', async () => {
    const run = await runCli(registerSkillsCommands, ['skills', 'sync', '--source-id', SRC], (call) =>
      call.method === 'POST' ? okReply({ synced: 0, skipped: 0, kept_out: 1, errors: 1 }) : errorReply(500, 'DB_ERROR', 'no answer'))
    expect(run.stdout).toContain('1 kept out, 0 errors')
    expect(run.stdout).toContain('Skill Pipelines page in the console')
    expect(run.exitCode).toBe(0)
  })

  it('prints the line as before when nothing was kept out, also from a server without the count', async () => {
    for (const sync of [{ synced: 3, skipped: 0, errors: 1 }, { synced: 3, skipped: 0, kept_out: 0, errors: 1 }]) {
      const run = await runCli(registerSkillsCommands, ['skills', 'sync'], server(sync))
      expect(run.stdout).toContain('Done: 3 synced, 0 skipped, 1 errors')
      expect(run.stdout).not.toContain('kept out')
      expect(run.calls).toHaveLength(2)
    }
  })
})
