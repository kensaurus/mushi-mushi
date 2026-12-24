import { beforeAll, describe, expect, it, vi } from 'vitest'
import type * as ConfigModule from '../config.js'
import { apiRoutes, refusalOf } from '../../../../scripts/lib/caller-routes.mjs'
import { errorReply, okReply, runCli, TEST_CONFIG, TEST_PROJECT_ID } from '../test-harness.js'
import { registerFixCommands } from './fix.js'

vi.mock('../config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ConfigModule>()
  return { ...actual, loadConfig: () => ({ ...TEST_CONFIG }) }
})

const REPORT = '44444444-5555-4666-8777-888888888888'
const FRONTEND = '33333333-aaaa-4bbb-8ccc-000000000001'
const BACKEND = '33333333-aaaa-4bbb-8ccc-000000000002'
const LINKED = [
  { id: FRONTEND, repo_url: 'https://github.com/acme/solo-boss-cloud' },
  { id: BACKEND, repo_url: 'git@github.com:Acme/solo-boss-cloud_backend.git' },
]

const dispatchReply = okReply({ dispatchId: 'd-1', status: 'queued' })

// Reading the route table takes seconds on a busy machine: not in the first test's time.
beforeAll(() => void apiRoutes(), 30_000)

describe('mushi fix --repo', () => {
  it('sends a repo id as targetRepoId', async () => {
    const run = await runCli(registerFixCommands, ['fix', REPORT, '--repo', BACKEND], () => dispatchReply)
    expect(run.calls).toHaveLength(1)
    expect(run.calls[0]).toMatchObject({
      method: 'POST',
      path: '/v1/admin/fixes/dispatch',
      body: { reportId: REPORT, projectId: TEST_PROJECT_ID, targetRepoId: BACKEND },
    })
  })

  it('resolves owner/name through the linked repos, ignoring case and .git', async () => {
    const run = await runCli(registerFixCommands, ['fix', REPORT, '--repo', 'acme/solo-boss-cloud_backend'], (call) =>
      call.path.startsWith('/v1/admin/repo/repos') ? okReply(LINKED) : dispatchReply,
    )
    expect(run.calls[0]!.path).toBe(`/v1/admin/repo/repos?project_id=${TEST_PROJECT_ID}`)
    expect(run.calls[1]).toMatchObject({ path: '/v1/admin/fixes/dispatch', body: { targetRepoId: BACKEND } })
  })

  it('refuses a name that is not linked, listing the linked ones, and dispatches nothing', async () => {
    const run = await runCli(registerFixCommands, ['fix', REPORT, '--repo', 'acme/elsewhere'], () => okReply(LINKED))
    expect(run.calls).toHaveLength(1)
    expect(run.error?.code).toBe('E_INVALID_INPUT')
    expect(run.error?.message).toContain('acme/elsewhere is not linked')
  })

  it('rejects a malformed repo id before calling the API', async () => {
    const run = await runCli(registerFixCommands, ['fix', REPORT, '--repo', 'backend'])
    expect(run.calls).toHaveLength(0)
    expect(run.error?.code).toBe('E_INVALID_INPUT')
  })

  it('--wait polls the dispatch job the route returned', async () => {
    let polls = 0
    const run = await runCli(registerFixCommands, ['fix', REPORT, '--wait'], (call) => {
      if (call.method === 'POST') return dispatchReply
      polls++
      expect(call.path).toBe('/v1/admin/fixes/dispatch/d-1')
      return okReply({ status: 'completed', pr_url: 'https://github.com/acme/app/pull/7' })
    })
    expect(polls).toBe(1)
    expect(run.error).toBeNull()
    expect(run.exitCode).toBe(0)
  }, 20_000)

  it('sends no targetRepoId without --repo', async () => {
    const run = await runCli(registerFixCommands, ['fix', REPORT], () => dispatchReply)
    expect(run.calls[0]!.body).toEqual({ reportId: REPORT, projectId: TEST_PROJECT_ID, agent: 'claude_code' })
  })
})

const FIX = '55555555-6666-4777-8888-999999999999'
const VERIFICATION = {
  headSha: 'abcdef1234567890',
  passed: false,
  gates: [
    { id: 'review', status: 'pass', label: 'AI review: merge', detail: '' },
    { id: 'ci', status: 'pass', label: 'CI green', detail: '' },
    { id: 'fail_to_pass', status: 'not_set_up', label: 'Test proves the fix', detail: 'Add the mushi-verify workflow: mushi verify workflow.' },
    { id: 'protected', status: 'fail', label: 'No tests weakened', detail: 'src/a.test.ts removes 2 assertions.' },
    { id: 'budget', status: 'pass', label: 'Small change (2 files, 48 lines)', detail: '' },
    { id: 'second_review', status: 'pending', label: 'Second review', detail: 'Runs after the other gates pass.' },
  ],
  autoMerge: { state: 'none', detail: null },
  regressions: [
    { signal: 'report_reopened', detail: null, revert_state: 'pr_opened', revert_pr_url: 'https://github.com/acme/app/pull/9' },
    { signal: 'ci_failed_on_merge', detail: 'test job failed', revertState: 'not_safe', revertPrUrl: null },
    { signal: 'person_asked', detail: 'Not reverted: this is a security fix.', revertState: 'needs_person', revertPrUrl: null },
  ],
}

describe('mushi fixes verify', () => {
  it('reads the verification and prints each gate as glyph, word, label and what to do', async () => {
    const run = await runCli(registerFixCommands, ['fixes', 'verify', FIX], () => okReply(VERIFICATION))
    expect(run.calls).toEqual([expect.objectContaining({ method: 'GET', path: `/v1/admin/fixes/${FIX}/verification` })])
    expect(run.stdout).toContain('Head abcdef1: not verified yet')
    expect(run.stdout).toMatch(/✓ pass\s+AI review: merge/)
    expect(run.stdout).toMatch(/○ not set up\s+Test proves the fix\n\s+Add the mushi-verify workflow/)
    expect(run.stdout).toMatch(/✗ fail\s+No tests weakened\n\s+src\/a.test.ts removes 2 assertions./)
    expect(run.stdout).toMatch(/… pending\s+Second review/)
    expect(run.stdout).toContain('Automatic merge: not merged by Mushi')
    expect(run.stdout).toContain('Regression: the report was reopened')
    expect(run.stdout).toContain('Revert PR: https://github.com/acme/app/pull/9')
    expect(run.stdout).toContain('Regression: CI failed on the merge commit: test job failed')
    expect(run.stdout).toContain('No revert PR: later commits changed the same files')
    expect(run.stdout).toContain('No revert PR: a person decides (see the reason above).')
    expect(run.exitCode).toBe(0)
  })

  it('--rerun re-checks first, then reads; --json prints the payload', async () => {
    const run = await runCli(registerFixCommands, ['fixes', 'verify', FIX, '--rerun', '--json'], (c) =>
      c.method === 'POST' ? okReply({ ...VERIFICATION, evaluatedAt: 'before' }) : okReply({ ...VERIFICATION, evaluatedAt: 'after' }))
    expect(run.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `POST /v1/admin/fixes/${FIX}/verify`,
      `GET /v1/admin/fixes/${FIX}/verification`,
    ])
    expect(JSON.parse(run.stdout)).toEqual({ ok: true, status: 'checked', verification: { ...VERIFICATION, evaluatedAt: 'after' } })
  })

  it('--rerun before the first check is "queued", not a failure and not a result', async () => {
    const reply = (c: { method: string }) =>
      c.method === 'POST' ? okReply(null) : errorReply(404, 'NOT_FOUND', 'Mushi Mushi has not checked this fix yet.')
    const json = await runCli(registerFixCommands, ['fixes', 'verify', FIX, '--rerun', '--json'], reply)
    expect(JSON.parse(json.stdout)).toEqual({ ok: true, status: 'queued', verification: null })
    expect(json.exitCode).toBe(0)
    const text = await runCli(registerFixCommands, ['fixes', 'verify', FIX, '--rerun'], reply)
    expect(text.stdout).toContain('Re-check queued; its result is not in yet')
  })

  it('--rerun never passes off the result from before it as the new one', async () => {
    const old = { ...VERIFICATION, passed: true, evaluatedAt: '2026-12-20T08:00:00Z' }
    const json = await runCli(registerFixCommands, ['fixes', 'verify', FIX, '--rerun', '--json'], () => okReply(old))
    expect(JSON.parse(json.stdout)).toEqual({ ok: true, status: 'queued', verification: old })
    const text = await runCli(registerFixCommands, ['fixes', 'verify', FIX, '--rerun'], () => okReply(old))
    expect(text.stdout).toContain('The result from before the re-check (2026-12-20T08:00:00Z):')
  })

  it('without --rerun, no result says not_checked, and an unknown fix stays an error', async () => {
    const none = await runCli(registerFixCommands, ['fixes', 'verify', FIX, '--json'], () => okReply(null))
    expect(JSON.parse(none.stdout)).toEqual({ ok: true, status: 'not_checked', verification: null })
    const missing = await runCli(registerFixCommands, ['fixes', 'verify', FIX, '--json'], () => errorReply(404, 'NOT_FOUND', 'Fix not found'))
    expect(JSON.parse(missing.stdout).ok).toBe(false)
    expect(missing.exitCode).toBe(1)
  })

  it('stops when the re-check is refused and reads nothing', async () => {
    const run = await runCli(registerFixCommands, ['fixes', 'verify', FIX, '--rerun'], () => errorReply(429, 'RATE_LIMITED', 'Six re-checks an hour'))
    expect(run.calls).toHaveLength(1)
    expect(run.exitCode).toBe(1)
    expect(run.stderr).toContain('Re-check not started: Six re-checks an hour')
  })

  it('rejects a fix id that is not a UUID before calling the API', async () => {
    const run = await runCli(registerFixCommands, ['fixes', 'verify', '../../projects'])
    expect(run.calls).toHaveLength(0)
    expect(run.error?.code).toBe('E_INVALID_INPUT')
  })
})

const APPROVAL = {
  id: '66666666-7777-4888-8999-aaaaaaaaaaaa',
  kind: 'fix_dispatch',
  status: 'pending',
  summary: 'Start a fix agent on report 44444444',
  url: 'https://console.test/mushi-mushi/admin/approvals?id=66666666-7777-4888-8999-aaaaaaaaaaaa',
  expiresAt: '2026-12-03T00:00:00Z',
}
const approvalRequired = (approval: Record<string, unknown> = APPROVAL) => ({
  status: 409,
  body: {
    ok: false,
    error: { code: 'APPROVAL_REQUIRED', message: 'A person must OK this before Mushi will start a fix agent on this report.' },
    data: { status: 'approval_required', approval },
  },
})

describe("a key's fix or merge waits for a person's OK (ADR 0088)", () => {
  it('mushi fix prints the console link and exits 4 without starting anything', async () => {
    const run = await runCli(registerFixCommands, ['fix', REPORT], () => approvalRequired())
    expect(run.calls).toHaveLength(1)
    expect(run.stderr).toContain(`Waiting for a person's OK: ${APPROVAL.url}`)
    expect(run.stderr).not.toContain('Error dispatching fix')
    expect(run.exitCode).toBe(4)
  })

  it('mushi fix --wait polls the approval, then the dispatch it started', async () => {
    const paths: string[] = []
    const run = await runCli(registerFixCommands, ['fix', REPORT, '--wait'], (call) => {
      paths.push(`${call.method} ${call.path}`)
      if (call.method === 'POST') return approvalRequired()
      if (call.path.startsWith('/v1/admin/approvals/')) {
        return okReply({ approval: { ...APPROVAL, status: 'approved', result: { dispatchId: 'd-9' } } })
      }
      return okReply({ status: 'completed', pr_url: 'https://github.com/acme/app/pull/8' })
    })
    expect(paths).toEqual([
      'POST /v1/admin/fixes/dispatch',
      `GET /v1/admin/approvals/${APPROVAL.id}`,
      'GET /v1/admin/fixes/dispatch/d-9',
    ])
    expect(run.exitCode).toBe(0)
  }, 30_000)

  it('mushi fix --wait exits 1 when a person declines', async () => {
    const run = await runCli(registerFixCommands, ['fix', REPORT, '--wait'], (call) =>
      call.method === 'POST' ? approvalRequired() : okReply({ approval: { ...APPROVAL, status: 'declined' } }))
    expect(run.stderr).toContain('A person declined the request. Nothing ran.')
    expect(run.exitCode).toBe(1)
  }, 20_000)

  it('mushi fixes merge prints the link and exits 4; a key without fixes:merge gets the server message', async () => {
    const merge = { ...APPROVAL, kind: 'fix_merge', summary: 'Merge PR #195 in acme/app' }
    const asked = await runCli(registerFixCommands, ['fixes', 'merge', FIX], () => approvalRequired(merge))
    expect(asked.stderr).toContain(`Waiting for a person's OK: ${APPROVAL.url}`)
    expect(asked.stderr).not.toContain('Merge failed')
    expect(asked.exitCode).toBe(4)

    const scope = 'This API key has "mcp:write" but merging a fix needs "fixes:merge", which mcp:write does not include.'
    const refused = await runCli(registerFixCommands, ['fixes', 'merge', FIX], () => errorReply(403, 'INSUFFICIENT_SCOPE', scope))
    expect(refused.stderr).toContain(scope)
    expect(refused.exitCode).toBe(1)
  })

  it('mushi fixes merge --wait reports a merge Mushi refused after the approval', async () => {
    const run = await runCli(registerFixCommands, ['fixes', 'merge', FIX, '--wait'], (call) =>
      call.method === 'POST'
        ? approvalRequired({ ...APPROVAL, kind: 'fix_merge' })
        : okReply({ approval: { ...APPROVAL, status: 'failed', result: { code: 'CI_FAILED', message: 'CI failed on this commit: test.' } } }))
    expect(run.stderr).toContain('Mushi refused to run it: CI failed on this commit: test.')
    expect(run.exitCode).toBe(1)
  }, 20_000)
})

describe('mushi fixes tail', () => {
  const DISPATCH = '66666666-7777-4888-8999-aaaaaaaaaaaa'
  const frame = (event: string, data: unknown) => `event: ${event}\nid: ${DISPATCH}:1\ndata: ${JSON.stringify(data)}\n\n`
  const envelope = (type: string, payload: unknown) => frame(type, { type, id: `${DISPATCH}:1`, ts: '2026-12-23T00:00:00Z', runId: DISPATCH, protocol: '0.4', payload })
  const stream = (body: string) => (call: { path: string }) =>
    call.path.endsWith('/stream') ? { contentType: 'text/event-stream', body } : okReply({ id: REPORT, active_dispatch: { id: DISPATCH }, fix_attempts: [] })

  it('finds the running fix of the report, then follows its stream, on routes the api has', async () => {
    const run = await runCli(registerFixCommands, ['fixes', 'tail', '--report-id', REPORT], stream(
      ': agui-heartbeat 1\n\n' +
      envelope('run.started', { resource: 'fix_dispatch', resourceId: DISPATCH }) +
      envelope('run.status', { status: 'running' }) +
      frame('status', { status: 'running', prUrl: null }) +
      frame('fix.event', { kind: 'step', status: 'ok', label: 'Read the report', detail: null }) +
      envelope('run.completed', { output: { prUrl: 'https://github.com/acme/app/pull/7' } }) +
      frame('done', { done: true }),
    ))
    expect(run.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `GET /v1/admin/reports/${REPORT}`,
      `GET /v1/admin/fixes/dispatch/${DISPATCH}/stream`,
    ])
    for (const call of run.calls) expect(refusalOf({ ...call, scopes: ['mcp:read'] })).toBeNull()
    expect(run.stdout).toMatch(/run\.status\s+running/)
    expect(run.stdout.match(/running/g)).toHaveLength(1)
    expect(run.stdout).toMatch(/fix\.event\s+Read the report/)
    expect(run.stdout).toMatch(/run\.completed\s+https:\/\/github\.com\/acme\/app\/pull\/7/)
    expect(run.exitCode).toBe(0)
  })

  it('a failed fix ends with an error code and its reason', async () => {
    const run = await runCli(registerFixCommands, ['fixes', 'tail', '--report-id', REPORT], stream(
      envelope('run.failed', { code: 'FIX_FAILED', message: 'The tests failed.' }),
    ))
    expect(run.stdout).toMatch(/run\.failed\s+The tests failed\./)
    expect(run.exitCode).toBe(1)
  })

  it('connects again when the stream ends before the fix, and prints each line once', async () => {
    const step = (id: string, label: string) => `event: fix.event\nid: ${DISPATCH}:fix:${id}\ndata: ${JSON.stringify({ label })}\n\n`
    const opening = envelope('run.started', {}) + envelope('run.status', { status: 'running' }) + step('e1', 'Read the report')
    // The api's own time limit, then a connection cut without a word, then the end.
    const bodies = [
      opening + envelope('run.failed', { code: 'STREAM_TIMEOUT', message: 'Reconnect to keep watching', retryable: true }),
      opening,
      opening + step('e2', 'Opened the PR') + envelope('run.completed', { output: {} }),
    ]
    let connections = 0
    const run = await runCli(registerFixCommands, ['fixes', 'tail', '--report-id', REPORT], (call) =>
      call.path.endsWith('/stream') ? { contentType: 'text/event-stream', body: bodies[connections++]! } : stream('')(call))
    expect(connections).toBe(3)
    expect(run.stdout).not.toContain('run.failed')
    expect(run.stdout.match(/Read the report/g)).toHaveLength(1)
    expect(run.stdout.match(/run\.started/g)).toHaveLength(1)
    expect(run.stdout).toContain('Opened the PR')
    expect(run.exitCode).toBe(0)
  })

  it('gives up with an error code when connections bring nothing', async () => {
    const run = await runCli(registerFixCommands, ['fixes', 'tail', '--report-id', REPORT], stream(''))
    expect(run.calls.filter((c) => c.path.endsWith('/stream'))).toHaveLength(5)
    expect(run.stderr).toContain('before the fix finished')
    expect(run.exitCode).toBe(1)
  }, 15_000)

  it('says so when no fix is running, with how the last one ended', async () => {
    const run = await runCli(registerFixCommands, ['fixes', 'tail', '--report-id', REPORT], () =>
      okReply({ id: REPORT, active_dispatch: null, fix_attempts: [{ id: 'f-1', status: 'completed', pr_url: 'https://github.com/acme/app/pull/7' }] }))
    expect(run.calls).toHaveLength(1)
    expect(run.stdout).toContain('No fix is running for this report.')
    expect(run.stdout).toContain('Last attempt: completed, https://github.com/acme/app/pull/7')
    expect(run.exitCode).toBe(0)
  })
})
