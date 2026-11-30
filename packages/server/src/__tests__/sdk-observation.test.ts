/**
 * FILE: sdk-observation.test.ts
 * PURPOSE: Pin SDK observation validation, merge logic, and idempotent
 *          replacement rules used by the projects list freshness pipeline.
 */

import { describe, it, expect } from 'vitest'
import {
  isValidSdkObservation,
  shouldReplaceObservation,
  resolveProjectSdkIdentity,
  fetchLatestReportsBatch,
  fetchLatestReportTimestamps,
  fetchLatestStampedSdkReports,
  SDK_SEED_VERSION,
} from '../../supabase/functions/_shared/sdk-observation.ts'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

describe('isValidSdkObservation', () => {
  it('rejects missing fields and QA seed sentinel', () => {
    expect(isValidSdkObservation(null, '1.0.0')).toBe(false)
    expect(isValidSdkObservation('@mushi-mushi/web', null)).toBe(false)
    expect(isValidSdkObservation('@mushi-mushi/react-native', SDK_SEED_VERSION)).toBe(false)
  })

  it('accepts stamped @mushi-mushi/* semver rows', () => {
    expect(isValidSdkObservation('@mushi-mushi/react-native', '0.13.1')).toBe(true)
    expect(isValidSdkObservation('@mushi-mushi/web', '1.7.8')).toBe(true)
  })

  it('rejects unknown packages and non-semver versions', () => {
    expect(isValidSdkObservation('@other/pkg', '1.0.0')).toBe(false)
    expect(isValidSdkObservation('@mushi-mushi/web', 'latest')).toBe(false)
  })
})

describe('shouldReplaceObservation', () => {
  it('replaces when incoming observed_at is newer', () => {
    expect(
      shouldReplaceObservation(
        { sdk_version: '0.13.0', observed_at: '2026-06-01T00:00:00Z' },
        { sdk_version: '0.13.1', observed_at: '2026-06-13T00:00:00Z' },
      ),
    ).toBe(true)
  })

  it('does not replace when incoming is older', () => {
    expect(
      shouldReplaceObservation(
        { sdk_version: '0.13.1', observed_at: '2026-06-13T00:00:00Z' },
        { sdk_version: '0.13.0', observed_at: '2026-06-01T00:00:00Z' },
      ),
    ).toBe(false)
  })

  it('at same timestamp prefers higher semver', () => {
    const ts = '2026-06-13T08:21:00Z'
    expect(
      shouldReplaceObservation(
        { sdk_version: '0.13.0', observed_at: ts },
        { sdk_version: '0.13.1', observed_at: ts },
      ),
    ).toBe(true)
  })
})

describe('resolveProjectSdkIdentity', () => {
  it('prefers curated observation over stamped report fallback', () => {
    const resolved = resolveProjectSdkIdentity(
      {
        project_id: 'p1',
        sdk_package: '@mushi-mushi/react-native',
        sdk_version: '0.14.0',
        source: 'heartbeat',
        observed_at: '2026-06-18T00:00:00Z',
      },
      {
        project_id: 'p1',
        created_at: '2026-06-13T00:00:00Z',
        sdk_package: '@mushi-mushi/react-native',
        sdk_version: '0.13.1',
      },
    )
    expect(resolved.sdk_version).toBe('0.14.0')
    expect(resolved.sdk_observation_source).toBe('heartbeat')
  })

  it('falls back to stamped report when observation table is empty', () => {
    const resolved = resolveProjectSdkIdentity(undefined, {
      project_id: 'p1',
      created_at: '2026-06-13T00:00:00Z',
      sdk_package: '@mushi-mushi/react-native',
      sdk_version: '0.13.1',
    })
    expect(resolved.sdk_version).toBe('0.13.1')
    expect(resolved.sdk_observation_source).toBe('report_fallback')
  })

  it('returns unknown when latest report is unstamped (yen-yen regression)', () => {
    const resolved = resolveProjectSdkIdentity(undefined, {
      project_id: 'yen-yen',
      created_at: '2026-06-17T00:00:00Z',
      sdk_package: null,
      sdk_version: null,
    })
    expect(resolved.sdk_package).toBeNull()
    expect(resolved.sdk_version).toBeNull()
    expect(resolved.sdk_observation_source).toBeNull()
  })
})

// GET /v1/admin/projects read these with two queries per project (~28 report
// reads a call, 2026-11-29/30); project_latest_reports answers them in one.
describe('fetchLatestReportsBatch', () => {
  const A = '1000000a-0000-4000-8000-000000000000'
  const B = '1000000b-0000-4000-8000-000000000000'
  const C = '1000000c-0000-4000-8000-000000000000'
  const seed = () => ({
    reports: [
      { id: 'r1', project_id: A, created_at: '2026-11-01T00:00:00.000+00:00', sdk_package: '@mushi-mushi/web', sdk_version: '1.40.0' },
      { id: 'r2', project_id: A, created_at: '2026-11-03T00:00:00.000+00:00', sdk_package: null, sdk_version: null },
      { id: 'r3', project_id: A, created_at: '2026-11-02T00:00:00.000+00:00', sdk_package: '@mushi-mushi/web', sdk_version: SDK_SEED_VERSION },
      { id: 'r4', project_id: B, created_at: '2026-11-05T00:00:00.000+00:00', sdk_package: '@mushi-mushi/react', sdk_version: '1.2.0' },
    ],
  })
  const ids = [A, B, C]

  it('answers in one call with exactly what the two per-project reads answer', async () => {
    const db = makeFakeDb(seed())
    const old = {
      latest: await fetchLatestReportTimestamps(db as never, ids),
      stamped: await fetchLatestStampedSdkReports(db as never, ids),
    }
    const fresh = makeFakeDb(seed())
    const reads: string[] = []
    const from = fresh.from.bind(fresh)
    fresh.from = ((t: string) => (reads.push(t), from(t))) as typeof fresh.from
    const got = await fetchLatestReportsBatch(fresh as never, ids)
    expect(got).toEqual(old)
    expect(got.latest).toEqual([
      { project_id: A, created_at: '2026-11-03T00:00:00.000+00:00' },
      { project_id: B, created_at: '2026-11-05T00:00:00.000+00:00' },
      { project_id: C, created_at: null },
    ])
    expect(got.stamped[0]).toEqual({ project_id: A, created_at: '2026-11-01T00:00:00.000+00:00', sdk_package: '@mushi-mushi/web', sdk_version: '1.40.0' })
    expect(fresh.rpcCalls).toEqual([{ fn: 'project_latest_reports', args: { p_project_ids: ids, p_seed_version: SDK_SEED_VERSION } }])
    expect(reads).toEqual([])
  })

  it('falls back to the per-project reads while the function is missing, with the same answer', async () => {
    const db = makeFakeDb(seed(), { rpcError: (fn) => (fn === 'project_latest_reports' ? { code: 'PGRST202', message: 'not found' } : null) })
    const want = {
      latest: await fetchLatestReportTimestamps(makeFakeDb(seed()) as never, ids),
      stamped: await fetchLatestStampedSdkReports(makeFakeDb(seed()) as never, ids),
    }
    expect(await fetchLatestReportsBatch(db as never, ids)).toEqual(want)
  })

  it('reads nothing for no projects', async () => {
    const db = makeFakeDb(seed())
    expect(await fetchLatestReportsBatch(db as never, [])).toEqual({ latest: [], stamped: [] })
    expect(db.rpcCalls).toEqual([])
  })
})
