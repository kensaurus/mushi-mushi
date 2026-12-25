import { afterEach, describe, expect, it, vi } from 'vitest'
import { classifiedShare, parseMinCoverage } from './coverage.js'

const inputs: Record<string, string> = {}
const failed: string[] = []
const outputs: Record<string, string> = {}
vi.mock('@actions/core', () => ({
  getInput: (name: string) => inputs[name] ?? '',
  setOutput: (name: string, value: string) => { outputs[name] = value },
  setFailed: (message: string) => { failed.push(message) },
  info: () => {},
  warning: () => {},
}))

/** Run `check-coverage` against this answer of /v1/admin/stats; returns why the step failed. */
async function checkCoverage(data: unknown, minCoverage = ''): Promise<string[]> {
  failed.length = 0
  vi.resetModules()
  Object.assign(inputs, { 'api-key': 'mushi_test_key_0123456789', 'project-id': 'p1', 'api-endpoint': 'https://api.example.com', command: 'check-coverage', 'min-coverage': minCoverage }) // gitleaks:allow
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ok: true, data }), { status: 200 }))
  await import('./cli.js')
  await new Promise((r) => setTimeout(r, 20))
  return [...failed]
}
afterEach(() => vi.unstubAllGlobals())

describe('check-coverage', () => {
  it('fails the step below min-coverage and passes at it', async () => {
    expect(await checkCoverage({ total: 10, byStatus: { new: 4, classified: 6 } })).toEqual(['classification coverage 0.600 below threshold 0.8'])
    expect(outputs.coverage).toBe('0.600')
    expect(await checkCoverage({ total: 10, byStatus: { new: 2, fixed: 8 } })).toEqual([])
  })

  it('fails on an answer without counts and on a threshold that is no share', async () => {
    expect(await checkCoverage({ total: 10 })).toEqual([expect.stringContaining('nothing was checked')])
    expect(await checkCoverage({ total: 1, byStatus: { new: 1 } }, '80%')).toEqual([expect.stringContaining('min-coverage must be')])
  })
})

describe('classifiedShare', () => {
  it('counts every report past the first statuses as classified', () => {
    expect(classifiedShare({ total: 10, byStatus: { new: 2, queued: 1, classified: 3, fixing: 1, fixed: 2, dismissed: 1 } })).toBeCloseTo(0.7)
    expect(classifiedShare({ total: 4, byStatus: { new: 4 } })).toBe(0)
  })

  it('is 1 for a project without reports', () => {
    expect(classifiedShare({ total: 0, byStatus: {} })).toBe(1)
  })

  it('is null without usable counts, so the check cannot pass on them', () => {
    for (const stats of [null, {}, { total: 5 }, { byStatus: [] }, { byStatus: { new: 'many' } }]) expect(classifiedShare(stats)).toBeNull()
  })
})

describe('parseMinCoverage', () => {
  it('takes a share from 0 to 1 and refuses the rest', () => {
    expect(parseMinCoverage('')).toBe(0.8)
    expect(parseMinCoverage('0.95')).toBe(0.95)
    for (const raw of ['80', '80%', 'most', '-1']) expect(parseMinCoverage(raw)).toBeNull()
  })
})
