import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as ConfigModule from '../config.js'
import { errorReply, okReply, runCli } from '../test-harness.js'
import { registerReportsCommands } from './reports.js'

vi.mock('../config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ConfigModule>()
  return {
    ...actual,
    loadConfig: () => ({ apiKey: 'mushi_test_key_0123', endpoint: 'https://api.test/functions/v1/api', projectId: '11111111-2222-4333-8444-555555555555' }), // gitleaks:allow — fake key for the CLI test harness
  }
})

const PID = '11111111-2222-4333-8444-555555555555'
const OTHER = '99999999-2222-4333-8444-555555555555'
const RID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

const filed = (over: Record<string, unknown> = {}) => ({
  reportId: RID, projectId: PID, title: 'Checkout adds tax twice', status: 'new', severity: null, component: null, ...over,
})

describe('mushi reports file: input checks', () => {
  const file = (args: string[]) => runCli(registerReportsCommands, ['reports', 'file', ...args], () => okReply(filed()))

  it('trims and sends only the fields given', async () => {
    const plain = await file(['--title', '  Checkout adds tax twice ', '--description', ' Cart of 2 '])
    expect(plain.calls[0]!.body).toEqual({ title: 'Checkout adds tax twice', description: 'Cart of 2' })
    const full = await file(['--title', 'Bump sharp', '--description', 'x', '--severity', 'LOW', '--component', ' build '])
    expect(full.calls[0]!.body).toEqual({ title: 'Bump sharp', description: 'x', severity: 'low', component: 'build' })
  })

  it.each([
    [['--title', 'ab', '--description', 'x'], /--title/],
    [['--title', 'x'.repeat(201), '--description', 'x'], /--title/],
    [['--title', 'fine title', '--description', '  '], /--description/],
    [['--title', 'fine title', '--description', 'x'.repeat(10_001)], /--description/],
    [['--title', 'fine title', '--description', 'x', '--severity', 'urgent'], /--severity/],
    [['--title', 'fine title', '--description', 'x', '--component', 'c'.repeat(201)], /--component/],
  ])('refuses %j before calling the API', async (args, message) => {
    const run = await file(args)
    expect(run.calls).toHaveLength(0)
    expect(run.error?.code).toBe('E_INVALID_INPUT')
    expect(run.error?.message).toMatch(message)
  })
})

describe('mushi reports file', () => {
  it('posts to the configured project and prints the new report', async () => {
    const run = await runCli(
      registerReportsCommands,
      ['reports', 'file', '--title', 'Checkout adds tax twice', '--description', 'Cart of 2 shows tax x2', '--severity', 'high', '--component', 'checkout'],
      () => okReply(filed({ severity: 'high', component: 'checkout' })),
    )
    expect(run.calls).toHaveLength(1)
    expect(run.calls[0]).toMatchObject({
      method: 'POST',
      path: `/v1/admin/projects/${PID}/reports`,
      body: { title: 'Checkout adds tax twice', description: 'Cart of 2 shows tax x2', severity: 'high', component: 'checkout' },
    })
    expect(run.stdout).toContain(`Filed report ${RID}`)
    expect(run.stdout).toContain(`mushi reports show ${RID}`)
    expect(run.exitCode).toBe(0)
  })

  it('files on another project with --project or --project-id', async () => {
    for (const flag of ['--project', '--project-id']) {
      const run = await runCli(
        registerReportsCommands,
        ['reports', 'file', '--title', 'Blank settings page', '--description', 'White screen', flag, OTHER],
        () => okReply(filed({ projectId: OTHER })),
      )
      expect(run.calls[0]!.path).toBe(`/v1/admin/projects/${OTHER}/reports`)
    }
  })

  it('prints JSON with --json', async () => {
    const run = await runCli(
      registerReportsCommands,
      ['reports', 'file', '--title', 'Blank settings page', '--description', 'White screen', '--json'],
      () => okReply(filed()),
    )
    expect(JSON.parse(run.stdout)).toMatchObject({ reportId: RID, status: 'new' })
  })

  it('refuses a bad severity or project id before calling the API', async () => {
    const bad = await runCli(registerReportsCommands, ['reports', 'file', '--title', 'fine title', '--description', 'x', '--severity', 'urgent'])
    expect(bad.calls).toHaveLength(0)
    expect(bad.error?.message).toMatch(/--severity/)
    const badProject = await runCli(registerReportsCommands, ['reports', 'file', '--title', 'fine title', '--description', 'x', '--project', 'nope'])
    expect(badProject.calls).toHaveLength(0)
  })

  it('surfaces a rate limit from the server', async () => {
    const run = await runCli(
      registerReportsCommands,
      ['reports', 'file', '--title', 'fine title', '--description', 'x'],
      () => errorReply(429, 'RATE_LIMITED', 'This app already had 30 reports filed in the last hour. Try again later.'),
    )
    expect(run.exitCode).not.toBe(0)
    expect(run.stderr).toContain('RATE_LIMITED')
  })
})

describe('report text on a terminal', () => {
  const summary = 'Save\u001b[2K fails\nfixed \u009b1A\u202eon checkout'
  const list = () => okReply({ reports: [{ id: RID, summary, status: 'new', severity: 'high', created_at: '2026-12-01T00:00:00Z' }], total: 1 })
  const line = 'Save fails fixed on checkout'

  it('shows the words of a report on one line, without control characters', async () => {
    const run = await runCli(registerReportsCommands, ['reports', 'list'], list)
    expect(run.stdout.split('\n').filter((l) => l.includes(line))).toHaveLength(1)
    expect(run.stdout).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e]/)
  })

  it('--json gives the text as it is stored', async () => {
    const run = await runCli(registerReportsCommands, ['reports', 'list', '--json'], list)
    expect(JSON.parse(run.stdout).reports[0].summary).toBe(summary)
  })

  it('an error message from the server is cleaned too', async () => {
    const run = await runCli(registerReportsCommands, ['reports', 'list'], () => errorReply(500, 'E', 'no\u001b[2J answer'))
    expect(run.stderr).toContain('no answer')
    expect(run.stderr).not.toContain('\u001b')
  })
})

describe('mushi reports show', () => {
  const show = (over: Record<string, unknown>) =>
    runCli(registerReportsCommands, ['reports', 'show', RID], () => okReply({ id: RID, status: 'new', severity: null, summary: 'Pay fails', description: 'Pay fails on tap', created_at: '2026-12-01T00:00:00Z', ...over }))

  it('prints the server’s warnings before the words of the report', async () => {
    const { stdout } = await show({ agent_notice: '**Warning:** one (in the console).\n\n**Warning:** two (in the network).' })
    expect(stdout).toContain('  Warning: one (in the console).\n  Warning: two (in the network).\n')
    expect(stdout.lastIndexOf('Warning:')).toBeLessThan(stdout.indexOf('Pay fails'))
  })

  it('says nothing when nothing was found, or the server is older', async () => {
    expect((await show({ agent_notice: '' })).stdout).not.toContain('Warning')
    expect((await show({})).stdout).not.toContain('Warning')
  })
})

describe('mushi reports verify', () => {
  it('calls nothing and says who confirms a fix', async () => {
    const run = await runCli(registerReportsCommands, ['reports', 'verify', RID, '--note', 'works'], () => okReply({}))
    expect(run.calls).toEqual([])
    expect(run.exitCode).toBe(1)
    expect(run.stderr).toContain('a person confirms that a fix works')
    expect(run.stderr).toContain(`mushi reports resolve ${RID}`)
  })
})

describe('mushi reports list', () => {
  const row = { id: RID, status: 'new', severity: 'high', summary: 'Checkout button does nothing on iPhone when the cart holds more than nine articles', created_at: '2026-12-01T00:00:00Z' }
  const list = (args: string[] = [], reports: unknown[] = [row]) =>
    runCli(registerReportsCommands, ['reports', 'list', ...args], () => okReply({ reports, total: reports.length }))
  const tty = (columns: number | undefined) => {
    Object.defineProperty(process.stdout, 'isTTY', { value: columns !== undefined, configurable: true })
    Object.defineProperty(process.stdout, 'columns', { value: columns, configurable: true })
  }
  const before = { isTTY: process.stdout.isTTY, columns: process.stdout.columns }
  afterEach(() => {
    Object.defineProperty(process.stdout, 'isTTY', { value: before.isTTY, configurable: true })
    Object.defineProperty(process.stdout, 'columns', { value: before.columns, configurable: true })
  })

  it('asks the server for the status it stores: resolved is saved as fixed', async () => {
    expect((await list(['--status', 'resolved'])).calls[0]!.path).toContain('status=fixed')
    expect((await list(['--status', 'in-progress'])).calls[0]!.path).toContain('status=in_progress')
  })

  it('refuses a status or severity nobody knows instead of finding nothing', async () => {
    for (const args of [['--status', 'open'], ['--severity', 'urgent']]) {
      const run = await list(args)
      expect(run.calls).toHaveLength(0)
      expect(run.error?.code).toBe('E_INVALID_INPUT')
    }
  })

  it('fits 80 columns with the whole id, and stays a table in a pipe', async () => {
    tty(80)
    const narrow = (await list()).stdout
    expect(narrow).toContain(RID)
    for (const line of narrow.split('\n')) expect(line.length).toBeLessThanOrEqual(80)
    tty(undefined)
    expect((await list()).stdout).toMatch(/^ID +SEV +STATUS +CREATED +SUMMARY/)
  })

  it('says what to do when there is nothing', async () => {
    expect((await list([], [])).stdout).toContain('mushi test')
    expect((await list(['--status', 'new'], [])).stdout).toContain('Without a filter')
  })

  it('refuses a cut-off id before it calls the server', async () => {
    const run = await runCli(registerReportsCommands, ['reports', 'show', 'aaaaaaaa'], () => okReply({}))
    expect(run.calls).toHaveLength(0)
    expect(run.error?.hint).toContain('mushi reports list')
  })
})
