/**
 * `mushi upkeep` for a job given by its number: what it asks and tells the server. The steps themselves run
 * against real repositories in upkeep/run.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ConfigModule from '../config.js'
import { errorReply, okReply, runCli, type ScriptedReply } from '../test-harness.js'
import { registerUpkeepCommands } from './upkeep.js'

vi.mock('../config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ConfigModule>()
  return { ...actual, loadConfig: () => ({ apiKey: 'mushi_test_key_0123', endpoint: 'https://api.test/functions/v1/api', projectId: '11111111-2222-4333-8444-555555555555' }) } // gitleaks:allow — fake key for the CLI test harness
})
const steps = vi.hoisted(() => ({ openJob: vi.fn(), sendJob: vi.fn(), proveJob: vi.fn(), closeJob: vi.fn(), keepHold: vi.fn(), holdOf: vi.fn() }))
vi.mock('../upkeep/run.js', () => steps)
vi.mock('node:timers/promises', () => ({ setTimeout: async () => undefined }))

const BASE = '/v1/admin/projects/11111111-2222-4333-8444-555555555555/upkeep'
const START = 'a'.repeat(40)
const COMMIT = 'c'.repeat(40)
const item = { kind: 'unused', names: ['old'], files: ['src/a.ts'], size: 3 }
const numbers = { lines: 3, movedLines: 0, testLines: 0, files: 1, removedAssertions: [] }
const measured = (n: number) => ({ typecheck: true, tests: true, found: { unused: n, copied: 0, large_file: 0, backlog: 0 } })
const proof = { outcome: 'ok', start: START, commit: COMMIT, numbers, before: measured(2), after: measured(1), usedBy: [] }

let state = 'held'
const server = (state_: string, prove: () => ScriptedReply = () => okReply({ state: 'accepted' })) => (call: { path: string }): ScriptedReply =>
  call.path === BASE
    ? okReply({ run: { jobs: [{ id: 'job-uuid', number: 12, name: 'ab12cd34-12', state: state_, item, start: START, commit: state_ === 'held' ? null : COMMIT }] } })
    : prove()
const run = (args: string[], respond: (call: { path: string; method: string }) => ScriptedReply = server(state)) => runCli(registerUpkeepCommands, ['upkeep', ...args], respond)

beforeEach(() => {
  state = 'held'
  for (const f of Object.values(steps)) f.mockReset()
})

describe('without MCP', () => {
  const HOLD = '5000000a-0000-4000-8000-000000000002'
  const job = { number: 12, holdId: HOLD, heldUntil: '2026-12-28T10:45:00.000Z', job: { id: 'ab12cd34-12', start: START, item } }
  const reply = (data: unknown) => (call: { path: string; method: string }): ScriptedReply => (call.path === BASE && call.method === 'GET' ? server('held')(call) : okReply(data))

  it('next takes a job, keeps its hold on this machine only and never prints it', async () => {
    for (const flags of [[], ['--json']]) {
      const r = await run(['next', ...flags], reply({ job }))
      expect(r.calls).toMatchObject([{ method: 'POST', path: `${BASE}/next` }])
      expect(steps.keepHold.mock.calls.at(-1)!.slice(0, 2)).toEqual([job.job, HOLD])
      expect(r.stdout + r.stderr).not.toContain(HOLD)
      expect(r.stdout).toContain('12')
    }
    expect((await run(['next'], reply({ job }))).stdout).toContain('mushi upkeep open 12')
  })

  it('an answer that got lost is asked for again, and gives the job this key has', async () => {
    let n = 0
    const r = await run(['next'], () => (++n === 1 ? errorReply(502, 'BAD_GATEWAY', 'no') : okReply({ job, again: true })))
    expect([n, r.exitCode, r.stdout.includes('You have this job already: job 12')]).toEqual([2, 0, true])
  })

  it('says in the words of the server why there is none', async () => {
    const r = await run(['next'], reply({ job: null, why: 'daily_limit', text: '3 jobs in the last 24 hours is the most this app allows.' }))
    expect([r.exitCode, r.stdout.trim()]).toEqual([0, '3 jobs in the last 24 hours is the most this app allows.'])
    expect(steps.keepHold).not.toHaveBeenCalled()
  })

  it('send gives the commit to the server when the job was taken here, and shows its no', async () => {
    steps.sendJob.mockResolvedValue({ outcome: 'ok', commit: COMMIT, pushed: true, numbers })
    steps.holdOf.mockResolvedValue(HOLD)
    const sent = await run(['send', '12'], reply({ state: 'awaiting_proof', text: 'Now it needs its proof.' }))
    expect(sent.calls.at(-1)).toMatchObject({ method: 'POST', path: `${BASE}/jobs/job-uuid/send`, body: { holdId: HOLD, commit: COMMIT } })
    expect(sent.stdout).toContain('Now it needs its proof.')
    expect(sent.stdout).not.toContain('finish_upkeep_job')
    const no = await run(['send', '12'], reply({ state: 'refused', reason: 'file_deleted', problems: ['It deletes src/b.ts.'], text: 'This job is over.' }))
    expect([no.exitCode, no.stdout.includes('It deletes src/b.ts.')]).toEqual([1, true])
    // A change the machine itself refuses never reaches the server.
    steps.sendJob.mockResolvedValue({ outcome: 'refused', reason: 'too_many_lines', problems: ['Too many.'] })
    expect((await run(['send', '12'], reply({}))).calls.map((c) => c.method)).toEqual(['GET'])
  })

  it('give-back names the reason, and only for a job taken here', async () => {
    steps.holdOf.mockResolvedValue(HOLD)
    const r = await run(['give-back', '12', '--reason', 'still_used', '--nothing-to-do', '--detail', 'A script calls it.'], reply({ state: 'nothing_to_do' }))
    expect(r.calls.at(-1)).toMatchObject({ path: `${BASE}/jobs/job-uuid/give-back`, body: { holdId: HOLD, reason: 'still_used', nothingToDo: true, detail: 'A script calls it.' } })
    steps.holdOf.mockResolvedValue(null)
    const other = await run(['give-back', '12', '--reason', 'x'], reply({}))
    expect([other.error?.message, other.calls.map((c) => c.method)]).toEqual(['Job 12 was not taken in this clone with npx mushi-mushi upkeep next.', ['GET']])
  })

  it('open says how a job that cannot be done goes back', async () => {
    steps.openJob.mockResolvedValue({ outcome: 'given_back', reason: 'already_gone', problems: ['The item is not in the code any more.'] })
    steps.holdOf.mockResolvedValue(HOLD)
    expect((await run(['open', '12'])).stdout).toContain('mushi upkeep give-back 12 --reason already_gone')
    steps.holdOf.mockResolvedValue(null)
    expect((await run(['open', '12'])).stdout).toContain('finish_upkeep_job')
  })
})

describe('a job by its number', () => {
  it('is opened and sent as the server names it, and says how its commit is given', async () => {
    steps.openJob.mockResolvedValue({ outcome: 'ok', folder: '/jobs/12', task: 'Remove it.' })
    steps.sendJob.mockResolvedValue({ outcome: 'ok', commit: COMMIT, pushed: true, numbers })
    const opened = await run(['open', '12'])
    expect(steps.openJob.mock.calls[0]![0]).toEqual({ id: 'ab12cd34-12', start: START, item })
    expect(opened.stdout).toContain('mushi upkeep send 12')
    const sent = await run(['send', '12'])
    expect(sent.stdout).toContain('finish_upkeep_job')
    expect(sent.stdout).toContain(`mushi upkeep prove 12 ${COMMIT}`)
    expect(sent.calls.map((c) => c.method)).toEqual(['GET'])
  })

  it('is proven on the commit the server waits for, and the server is told what was measured', async () => {
    steps.proveJob.mockResolvedValue(proof)
    for (const args of [['prove', '12'], ['prove', '12', COMMIT.slice(0, 7)]]) {
      const r = await run(args, server('awaiting_proof'))
      expect(steps.proveJob.mock.calls.at(-1)![1]).toMatchObject({ commit: COMMIT })
      expect(r.calls.at(-1)).toMatchObject({ method: 'POST', path: `${BASE}/jobs/job-uuid/prove`, body: { commit: COMMIT, result: proof } })
      expect(r.stdout).toContain('the server has read the commit')
    }
    expect((await run(['prove', '12'], server('awaiting_proof', () => okReply({ state: 'machine_only' })))).stdout).toContain('checked on your machine')
  })

  it('tells the server about a no as well, and ends with 1', async () => {
    steps.proveJob.mockResolvedValue({ outcome: 'refused', reason: 'tests_red_after', problems: ['The tests are red after the change.'], detail: 'x' })
    const r = await run(['prove', '12'], server('awaiting_proof', () => okReply({ state: 'refused' })))
    expect(r.calls.at(-1)!.body).toEqual({ commit: COMMIT, result: { outcome: 'refused', reason: 'tests_red_after', problems: ['The tests are red after the change.'], detail: 'x' } })
    expect([r.exitCode, r.stdout.includes('Refused.')]).toEqual([1, true])
  })

  it('a bad moment of the server does not lose a proof', async () => {
    steps.proveJob.mockResolvedValue(proof)
    let n = 0
    const r = await run(['prove', '12'], server('awaiting_proof', () => (++n < 3 ? errorReply(502, 'BAD_GATEWAY', 'no') : okReply({ state: 'accepted' }))))
    expect([n, r.exitCode]).toEqual([3, 0])
  })

  it('says what is wrong before anything runs', async () => {
    expect((await run(['prove', '12'])).error?.message).toBe('Job 12 has no commit yet.')
    expect((await run(['prove', '12', 'd'.repeat(12)], server('awaiting_proof'))).error?.message).toContain('waits for the proof of cccccccccccc')
    for (const step of ['open', 'send', 'prove']) expect((await run([step, '12'], server('machine_only'))).error?.message).toBe('Job 12 is over (machine only).')
    expect((await run(['open', '13'])).error?.message).toContain('no job 13')
    expect((await run(['open', '12'], () => okReply({ run: null }))).error?.message).toContain('no open upkeep run')
    for (const old of [errorReply(404, 'NOT_FOUND', 'No such route.'), { status: 404, body: '404 Not Found', contentType: 'text/plain' }]) {
      expect((await run(['open', '12'], () => old)).error?.message).toBe('This server has no upkeep yet. Update it.')
    }
    const off = await run(['open', '12'], () => errorReply(409, 'UPKEEP_OFF', 'Clean-up is off for this app.'))
    expect([off.exitCode, off.stderr.includes('Clean-up is off')]).toEqual([1, true])
    expect(Object.values(steps).flatMap((f) => f.mock.calls)).toEqual([])
  })
})
