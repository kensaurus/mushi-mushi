/**
 * FILE: packages/server/src/__tests__/seen-version.test.ts
 * PURPOSE: THE app version (_shared/seen-version.ts). Live walk 2026-12-01:
 *          Home said 1.117.0 while Releases led with a hand-typed release
 *          note "v1.2.3, 7 months ago". Releases now reads the same version.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { deployVersion, latestSeenVersion, liveDeployFrom, loadSeenVersion } from '../../supabase/functions/_shared/seen-version.ts'
import { latestSeenVersion as homeLatestSeenVersion } from '../../supabase/functions/_shared/project-home.ts'

function fakeDb(deploy: unknown, reports: unknown[] | Error) {
  const chain = (result: unknown) => {
    const c: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'not', 'or', 'order', 'limit']) c[m] = () => c
    c.maybeSingle = () => Promise.resolve(result)
    c.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
      (result instanceof Error ? Promise.reject(result) : Promise.resolve(result)).then(ok, bad)
    return c
  }
  return {
    from: (t: string) => (t === 'deploy_observations' ? chain({ data: deploy }) : chain(reports instanceof Error ? reports : { data: reports })),
  }
}

describe('loadSeenVersion', () => {
  it('takes the highest version from a deploy check or recent reports, as Home does', async () => {
    const db = fakeDb({ observed_at: '2026-10-01T00:00:00Z', observed_version: '1.105.0', ok: true }, [
      { created_at: '2026-11-30T00:00:00Z', app_version: '1.117.0', sentry_release: null },
      { created_at: '2026-11-29T00:00:00Z', app_version: null, sentry_release: 'glot-it@1.116.0' },
    ])
    expect(await loadSeenVersion(db, 'p1')).toEqual({ version: '1.117.0', at: '2026-11-30T00:00:00Z', seenIn: 'report' })
  })

  it('an old React Native SDK sent the phone\'s own version: it is not the app\'s (2026-12-29)', async () => {
    const rn = { app_version: '27.0.1', sentry_release: null, sdk_package: '@mushi-mushi/react-native' }
    const app = { created_at: '2026-12-26T00:00:00Z', app_version: '1.22.85 (1406)', sentry_release: null, sdk_package: '@mushi-mushi/react-native', sdk_version: '0.27.0' }
    expect(await loadSeenVersion(fakeDb(null, [app, { ...rn, created_at: '2026-12-07T00:00:00Z', sdk_version: '0.24.7' }]), 'p1')).toMatchObject({ version: '1.22.85 (1406)' })
    // Android's bare "36" is the phone's; a real "1.12.3" from an old SDK is the app's (yen-yen, 2026-10-26).
    const old = { ...rn, created_at: '2026-12-07T00:00:00Z', sdk_version: '0.24.3' }
    expect(await loadSeenVersion(fakeDb(null, [{ ...old, app_version: '36' }]), 'p1')).toBeNull()
    expect(await loadSeenVersion(fakeDb(null, [{ ...old, app_version: '36' }, { ...old, app_version: '1.12.3' }]), 'p1')).toMatchObject({ version: '1.12.3' })
    // Open case: an app that is itself at 14.2 cannot be told from a phone, so nothing is claimed.
    expect(await loadSeenVersion(fakeDb(null, [{ ...old, app_version: '14.2' }]), 'p1')).toBeNull()
    // From 0.25.0 on it is the app's own, also at 27.
    expect(await loadSeenVersion(fakeDb(null, [{ ...rn, created_at: '2026-12-07T00:00:00Z', sdk_version: '0.25.0' }]), 'p1')).toMatchObject({ version: '27.0.1' })
  })

  it('a failed read is "not seen", never an error', async () => {
    expect(await loadSeenVersion(fakeDb(null, new Error('boom')), 'p1')).toBeNull()
  })

  it('Home and Releases share one helper', () => {
    expect(homeLatestSeenVersion).toBe(latestSeenVersion)
    const releases = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/releases.ts'), 'utf8')
    expect(releases).toMatch(/loadSeenVersion\(db, pid\)/)
  })
})

// Lead's walk 2026-12-10 (mushi-mushi): "Your app is at 0.1.787" (a bug report five days old) while
// 13856c5 was live. GitHub deployments record the short sha as their version.
describe('what is live is a deploy, by time; a sha is never a version', () => {
  const SHA = '13856c5dced551d7e34428c88a8189b814414136'

  it('deployVersion keeps versions and drops shas', () => {
    expect(deployVersion('13856c5', SHA)).toBeNull()
    expect(deployVersion('13856c5dced551d7e34428c88a8189b814414136')).toBeNull()
    expect(deployVersion('v1.103.0')).toBe('v1.103.0')
    expect(deployVersion('glot-it@1.117.0')).toBe('1.117.0')
    expect(deployVersion('  ')).toBeNull()
  })

  it('a deploy whose version is a sha never competes with a report version', () => {
    expect(latestSeenVersion({ at: '2026-12-10T01:27:00Z', version: '13856c5', ok: true }, [{ created_at: '2026-12-05T00:00:00Z', app_version: '0.1.787' }])).toEqual({
      version: '0.1.787',
      at: '2026-12-05T00:00:00Z',
      seenIn: 'report',
    })
  })

  it('liveDeployFrom takes the newest production deploy that worked, by time, not by version', () => {
    const live = liveDeployFrom([
      { observed_at: '2026-12-09T13:56:00Z', observed_version: '9.9.9', observed_commit: 'c1db7ee506', ok: true, environment: 'production', source: 'github_deployment' },
      { observed_at: '2026-12-10T01:27:00Z', observed_version: '13856c5', observed_commit: SHA, ok: true, environment: 'production', source: 'github_deployment' },
      { observed_at: '2026-12-10T02:00:00Z', observed_version: null, observed_commit: 'ffffffffff', ok: true, environment: 'staging', source: 'github_deployment' },
      { observed_at: '2026-12-10T03:00:00Z', observed_version: null, observed_commit: 'eeeeeeeeee', ok: false, environment: 'production', source: 'workflow_run' },
    ])
    expect(live).toEqual({ at: '2026-12-10T01:27:00Z', commit: SHA, version: null, source: 'github_deployment' })
    // Re-checked later, or seen by its deploy run first: live since the first sighting.
    const rechecked = liveDeployFrom([
      { observed_at: '2026-12-10T01:26:11Z', observed_version: null, observed_commit: SHA, ok: true, environment: 'production', source: 'workflow_run' },
      { observed_at: '2026-12-10T04:00:00Z', observed_version: '13856c5', observed_commit: SHA.slice(0, 10), ok: true, environment: 'production', source: 'github_deployment' },
    ])
    expect(rechecked).toMatchObject({ at: '2026-12-10T01:26:11Z', commit: SHA, version: null })
    expect(liveDeployFrom([])).toBeNull()
    expect(liveDeployFrom([{ observed_at: '2026-12-10T01:27:00Z', observed_version: 'v2.0.0', ok: true }])).toMatchObject({ version: 'v2.0.0', commit: null })
  })
})
