/**
 * One storage verdict for the open app: an app on the built-in storage has
 * nothing to check (it no longer reads "not checked yet" beside a team-wide
 * "1 failing"), and other apps' failing buckets are their own clause.
 */

import { describe, expect, it } from 'vitest'
import { storageVerdict } from './storageVerdict'
import { EMPTY_STORAGE_STATS, type StorageStats } from './types'

const stats = (over: Partial<StorageStats>): StorageStats => ({ ...EMPTY_STORAGE_STATS, projectId: 'p1', projectName: 'yen-yen', ...over })

describe('storageVerdict', () => {
  it('draws the unchecked built-in storage neutral, and leaves other apps to their own rows', () => {
    const v = storageVerdict(stats({ activeProjectConfigured: false, activeProjectHealthStatus: 'unknown', configuredCount: 1, failingCount: 1 }))
    expect(v).toMatchObject({ tone: 'neutral', chip: 'Built-in storage', action: 'configure' })
    expect(v.sentence).toBe("yen-yen stores screenshots in Mushi Mushi's built-in storage.")
    expect(v.sentence).not.toMatch(/not checked|failing/)
  })

  it("does not count this app's own failing bucket as another app's", () => {
    const v = storageVerdict(stats({ activeProjectConfigured: true, activeProjectProvider: 's3', activeProjectHealthStatus: 'failing', failingCount: 1 }))
    expect(v).toMatchObject({ tone: 'danger', chip: 'Needs attention', action: 'reprobe' })
    expect(v.sentence).not.toMatch(/other app/)
  })

  it('asks for a first check only on a saved bucket nobody has checked', () => {
    expect(storageVerdict(stats({ activeProjectConfigured: true, activeProjectProvider: 'r2', activeProjectHealthStatus: 'unknown' }))).toMatchObject({
      chip: 'Not checked yet',
      action: 'probe',
    })
    expect(storageVerdict(stats({ activeProjectConfigured: true, activeProjectHealthStatus: 'healthy' }))).toMatchObject({ tone: 'ok', chip: 'Working', action: null })
    expect(storageVerdict(stats({ projectId: null }))).toMatchObject({ chip: 'No app picked', action: null })
  })
})

// Walk r9 #36: the open app's verdict said "failed its last check" from a check 206 days old.
describe('storageVerdict with an old check', () => {
  const now = Date.parse('2026-12-11T00:00:00Z')
  it('says how old the failed check is and asks for a new one, not "Needs attention"', () => {
    const v = storageVerdict(stats({ activeProjectConfigured: true, activeProjectProvider: 'supabase', activeProjectHealthStatus: 'failing', lastHealthCheckAt: '2026-05-19T00:00:00Z' }), now)
    expect(v).toMatchObject({ tone: 'info', chip: 'Not checked yet', action: 'reprobe' })
    expect(v.sentence).toBe("yen-yen's supabase bucket has not been checked for 206 days. Its last check had a problem; check it again to see if it still does.")
  })
  it('a failure from yesterday still needs attention', () => {
    const v = storageVerdict(stats({ activeProjectConfigured: true, activeProjectProvider: 's3', activeProjectHealthStatus: 'failing', lastHealthCheckAt: '2026-12-10T00:00:00Z' }), now)
    expect(v).toMatchObject({ tone: 'danger', chip: 'Needs attention' })
  })
})
