/**
 * FILE: packages/server/src/__tests__/seen-version.test.ts
 * PURPOSE: THE app version (_shared/seen-version.ts). Live walk 2026-12-01:
 *          Home said 1.117.0 while Releases led with a hand-typed release
 *          note "v1.2.3, 7 months ago". Releases now reads the same version.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { latestSeenVersion, loadSeenVersion } from '../../supabase/functions/_shared/seen-version.ts'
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

  it('a failed read is "not seen", never an error', async () => {
    expect(await loadSeenVersion(fakeDb(null, new Error('boom')), 'p1')).toBeNull()
  })

  it('Home and Releases share one helper', () => {
    expect(homeLatestSeenVersion).toBe(latestSeenVersion)
    const releases = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/releases.ts'), 'utf8')
    expect(releases).toMatch(/loadSeenVersion\(db, pid\)/)
  })
})
