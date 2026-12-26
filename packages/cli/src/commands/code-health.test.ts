import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type * as ConfigModule from '../config.js'
import { okReply, runCli } from '../test-harness.js'
import { registerCodeHealthCommands } from './code-health.js'

vi.mock('../config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ConfigModule>()
  return {
    ...actual,
    loadConfig: () => ({ apiKey: 'mushi_test_key_0123', endpoint: 'https://api.test/functions/v1/api', projectId: '11111111-2222-4333-8444-555555555555' }), // gitleaks:allow — fake key for the CLI test harness
  }
})

const PID = '11111111-2222-4333-8444-555555555555'

describe('mushi code-health show', () => {
  it('reads the configured project with the trend window', async () => {
    const run = await runCli(registerCodeHealthCommands, ['code-health', 'show', '--days', '14'], () => okReply({
      godFiles: [{ id: 'f1', rule_id: 'god_file', severity: 'error', file_path: 'app/screens/Home.tsx', line: null, message: '2,400 lines', suggested_fix: null }],
      latestRunAt: '2026-10-02T00:00:00Z',
      latestRunStatus: 'fail',
      summary: { error_count: 1, warn_count: 0, max_loc: 2400, latest_bundle_kb: 512 },
    }))
    expect(run.calls[0]!.path).toBe(`/v1/admin/code-health?project_id=${PID}&days=14`)
    expect(run.stdout).toContain('1 error(s), 0 warning(s)')
    expect(run.stdout).toContain('largest file 2400 lines')
    expect(run.stdout).toContain('app/screens/Home.tsx')
    expect(run.stdout).toContain('[f1]')
  })

  it('explains how data arrives when nothing has run', async () => {
    const run = await runCli(registerCodeHealthCommands, ['code-health', 'show'], () => okReply({
      godFiles: [], latestRunAt: null, latestRunStatus: null, summary: { error_count: 0, warn_count: 0, max_loc: null, latest_bundle_kb: null },
    }))
    expect(run.stdout).toContain('No code-health run yet')
    expect(run.stdout).toContain('/v1/ingest/metrics')
  })
})

describe('mushi code-health find --from', () => {
  const items = [
    { kind: 'unused', names: ['late'], files: ['src/shelf.ts'], size: 4, line: 15, tool: 'knip', rule: 'exports' },
    { kind: 'unused', names: ['SCALE'], files: ['src/shelf.ts'], size: 1, usedInFile: true, tool: 'knip', rule: 'exports' },
    { kind: 'copied', names: [], files: ['src/a.ts', 'src/b.ts'], size: 14, hash: 'h1', tool: 'jscpd', rule: 'copy' },
  ]
  const from = async (text: string, ...more: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), 'mushi-from-'))
    try {
      writeFileSync(join(dir, 'list.json'), text)
      return await runCli(registerCodeHealthCommands, ['code-health', 'find', '--from', join(dir, 'list.json'), ...more], () => okReply({}))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  it('shows the largest first, says what cannot be removed, and asks no server', async () => {
    const run = await from(JSON.stringify({ items }))
    expect(run.calls).toEqual([])
    expect(run.stdout).toContain('Unused names and files: 2. Copied code: 1. Large files: 0.')
    expect(run.stdout).toContain('1 of the unused names are used in their own file')
    expect(run.stdout.indexOf('copied, 14 lines: src/a.ts, src/b.ts')).toBeLessThan(run.stdout.indexOf('unused late, 4 lines: src/shelf.ts:15'))
    expect(run.stdout).toContain('for you to read')
    expect(JSON.parse((await from(JSON.stringify({ items }), '--json')).stdout)).toEqual({ items })
  })
  it('gives the list to the app only with --send, as one to read when it comes from a file', async () => {
    const run = await from(JSON.stringify({ items }), '--send')
    expect(run.calls.map((c) => `${c.method} ${c.path}`)).toEqual([`POST /v1/admin/projects/${PID}/upkeep/items`])
    expect(run.calls[0]!.body).toEqual({ commit: expect.stringMatching(/^[0-9a-f]{40}$/), items: [items[2], items[0], items[1]], missing: [], listedOnly: true })
  })
  it('lists no backlog rows of a project that names its backlog, and says so', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mushi-rows-'))
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: dir, stdio: 'ignore' })
    const save = (path: string, text: string) => writeFileSync(join(dir, path), text)
    try {
      git('init', '-q')
      mkdirSync(join(dir, '.mushi'))
      save('.mushi/upkeep.json', JSON.stringify({ test: ['node', '--test'], find: ['node', 'find.js'], backlog: 'TODO.md' }))
      save('find.js', 'console.log(JSON.stringify({ items: [] }))\n')
      save('TODO.md', '| ID | Title | Status |\n|---|---|---|\n| T-1 | `find.js` is slow | open |\n')
      git('add', '-A')
      git('commit', '-qm', 'rows')
      save('find.js', 'console.log(JSON.stringify({ items: [] })) // faster\n')
      git('commit', '-qam', 'faster')
      vi.spyOn(process, 'cwd').mockReturnValue(dir)
      const run = await runCli(registerCodeHealthCommands, ['code-health', 'find', '--json'], () => okReply({}))
      expect(JSON.parse(run.stdout)).toMatchObject({ items: [] })
      expect(run.stderr).toContain('Upkeep does not close backlog rows yet, so TODO.md was not read.')
    } finally {
      vi.restoreAllMocks()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)
  it('says what a list looks like when the file is none', async () => {
    expect((await from('{"issues": []}')).error?.message).toMatch(/not a list of the form/)
  })
})

describe('mushi code-health stats', () => {
  it('prints the counts', async () => {
    const run = await runCli(registerCodeHealthCommands, ['code-health', 'stats', '--project-id', PID], () => okReply({
      hasAnyProject: true, projectName: 'Habit app', errorCount: 2, warnCount: 1, godFileCount: 3, hasRun: true, latestRunAt: '2026-10-02T00:00:00Z', topPriorityLabel: 'Split Home.tsx',
    }))
    expect(run.calls[0]!.path).toBe(`/v1/admin/code-health/stats?project_id=${PID}`)
    expect(run.stdout).toContain('Habit app: 2 error(s), 1 warning(s), 3 oversized file(s)')
    expect(run.stdout).toContain('Next: Split Home.tsx')
  })
})
