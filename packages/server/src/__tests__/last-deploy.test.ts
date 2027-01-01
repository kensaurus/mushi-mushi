/**
 * FILE: packages/server/src/__tests__/last-deploy.test.ts
 * PURPOSE: "Last deploy before the first report" (competitor lesson 7): the newest production deploy before
 *          the bug's first report, a file only when that deploy is known to have changed it and the diagnosis
 *          names it, and nothing at all when no deploy is known or a read failed. Every packet carries it.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeFakeDb, type Row } from './__stubs__/fake-supabase.ts'

;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: (k: string) => process.env[k] } }
const { lastDeployBefore } = await import('../../supabase/functions/_shared/last-deploy.ts')
const { composeFixPacket, fixPacketContextFromReport } = await import('../../supabase/functions/_shared/fix-packet.ts')
const { composeTogetherPacket } = await import('../../supabase/functions/_shared/fix-together.ts')

const sha = (c: string) => c.repeat(40)
const deploy = (observed_at: string, c: string, over: Row = {}): Row => ({ project_id: 'p', observed_at, observed_commit: sha(c), source: 'workflow_run', environment: 'production', ok: true, ...over })
const bug = (over: Row = {}): Row => ({ id: 'r2', project_id: 'p', created_at: '2026-12-30T10:00:00Z', report_group_id: null, summary: 'Pay fails', component: null, stage2_analysis: { rootCause: 'src/pay/charge.ts drops the amount' }, ...over })
const read = (tables: Record<string, Row[]>, row = bug(), broken?: string) =>
  lastDeployBefore(makeFakeDb({ reports: [], fix_attempts: [], deploy_observations: [], ...tables }, { failRead: (t) => (t === broken ? 'timeout' : null) }) as never, row)

describe('lastDeployBefore', () => {
  it('is the newest production deploy before the report; never a later, failed, staging or nameless one', async () => {
    const res = await read({ deploy_observations: [
      deploy('2026-12-28T08:00:00Z', 'a'),
      deploy('2026-12-29T08:05:00Z', 'b'),
      deploy('2026-12-30T07:00:00Z', 'c', { environment: 'staging' }),
      deploy('2026-12-30T08:00:00Z', 'd', { ok: false }),
      deploy('2026-12-30T09:00:00Z', 'e', { observed_commit: null }),
      deploy('2026-12-30T09:10:00Z', 'e', { observed_commit: 'not a commit' }),
      deploy('2026-12-30T11:00:00Z', 'f'),
      deploy('2026-12-30T09:30:00Z', '1', { project_id: 'other' }),
    ] })
    expect(res).toEqual({ at: '2026-12-29T08:05:00Z', commit: sha('b'), files: [], line: 'Last deploy before the first report: 2026-12-29 08:05 UTC, commit bbbbbbbbbbbb.' })
  })

  it('counts from the first report of the same bug, not from this one', async () => {
    const res = await read(
      { reports: [{ id: 'r1', project_id: 'p', report_group_id: 'g', created_at: '2026-12-28T12:00:00Z' }, { id: 'r2', project_id: 'p', report_group_id: 'g', created_at: '2026-12-30T10:00:00Z' }], deploy_observations: [deploy('2026-12-28T08:00:00Z', 'a'), deploy('2026-12-29T08:00:00Z', 'b')] },
      bug({ report_group_id: 'g' }),
    )
    expect(res?.commit).toBe(sha('a'))
  })

  it('names a file that deploy changed and the diagnosis names, and is silent about the rest', async () => {
    const deploy_observations = [deploy('2026-12-29T08:00:00Z', 'b')]
    const attempt = (files_changed: string[], over: Row = {}): Row => ({ project_id: 'p', live_commit: sha('b'), merge_commit_sha: null, files_changed, ...over })
    const res = await read({ deploy_observations, fix_attempts: [attempt(['src/pay/charge.ts', 'README.md'])] })
    expect(res?.files).toEqual(['src/pay/charge.ts'])
    expect(res?.line).toContain('It changed src/pay/charge.ts, which the diagnosis names.')
    for (const fix_attempts of [[attempt(['README.md'])], [attempt(['src/pay/charge.ts'], { live_commit: sha('9') })]]) {
      const other = await read({ deploy_observations, fix_attempts })
      expect(other?.files).toEqual([])
      expect(other?.line).not.toContain('diagnosis')
    }
    // The reporter typed it; the diagnosis does not name it.
    const typed = await read({ deploy_observations, fix_attempts: [attempt(['src/pay/charge.ts'])] }, bug({ stage2_analysis: null, description: 'see src/pay/charge.ts' }))
    expect(typed?.files).toEqual([])
  })

  it('says nothing when no deploy is known or a read failed', async () => {
    expect(await read({})).toBeNull()
    const known = { deploy_observations: [deploy('2026-12-29T08:00:00Z', 'b')] }
    expect(await read(known, bug(), 'deploy_observations')).toBeNull()
    expect(await read(known, bug({ report_group_id: 'g' }), 'reports')).toBeNull()
    expect(await read(known, bug({ created_at: undefined }))).toBeNull()
    expect((await read(known, bug(), 'fix_attempts'))?.files).toEqual([])
  })
})

describe('the packets', () => {
  const line = 'Last deploy before the first report: 2026-12-29 08:05 UTC, commit bbbbbbbbbbbb.'
  it('carry the line, and no word of it when unknown', () => {
    const packet = composeFixPacket(fixPacketContextFromReport(bug(), { lastDeploy: line }))
    expect(packet).toContain(line)
    expect(packet).not.toMatch(/caused by/i)
    expect(composeFixPacket(fixPacketContextFromReport(bug()))).not.toContain('Last deploy')
    expect(composeTogetherPacket([fixPacketContextFromReport(bug()), fixPacketContextFromReport(bug({ id: 'r3' }), { lastDeploy: line })])).toContain(line)
  })

  it('every caller reads the columns it needs', () => {
    const src = (p: string) => readFileSync(resolve(__dirname, '../../supabase/functions/api/routes', p), 'utf8')
    for (const [file, name] of [['report-agent-context.ts', 'FIX_CONTEXT_COLUMNS'], ['work.ts', 'REPORT_DETAIL_COLUMNS']] as const) {
      const columns = new RegExp(`const ${name} =([\\s\\S]*?)\\nconst |const ${name} =([\\s\\S]*?);`).exec(src(file))![0]
      for (const column of ['created_at', 'report_group_id', 'project_id', 'stage2_analysis']) expect(columns, `${file} ${column}`).toContain(column)
    }
  })
})
