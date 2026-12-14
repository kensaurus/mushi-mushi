/**
 * FILE: apps/admin/src/lib/navBadges.test.ts
 * PURPOSE: Lock the nav-meta slice set the sidebar requests.
 *
 * `layoutHeroFromStats` used to read the current page's slices. After it
 * was deleted, that page must not add slices unless its badge is actually
 * in the sidebar (Layout side: `components/Layout.navSlices.test.tsx`).
 * `dashboard` stays the default even when `/health` does not list it.
 */

import { describe, expect, it } from 'vitest'
import { navSlicesForPaths, renderNavBadge, resolveNavBadge } from './navBadges'
import { keepMissingSlices, type NavCounts } from './useNavCounts'
import { EMPTY_NAV_STAT_SLICES } from './extendedNavMeta'
import { BUILDER_CORE_NAV_PATHS } from './navRegistry'

describe('navSlicesForPaths', () => {
  it('always asks for dashboard, /health included', () => {
    expect(navSlicesForPaths([])).toEqual(['dashboard'])
    expect(navSlicesForPaths(['/inbox', '/reports'])).toEqual(['dashboard'])
    expect(navSlicesForPaths(['/health'])).toEqual(['dashboard', 'health'])
  })

  it('keeps the stats routes that fill badge counters, not slices.*', () => {
    expect(navSlicesForPaths(['/projects'])).toEqual(['dashboard', 'projects'])
    expect(navSlicesForPaths(['/organization/members'])).toEqual(['dashboard', 'members'])
  })

  it('strips the query before looking up a path', () => {
    expect(navSlicesForPaths(['/skills?tab=catalog'])).toEqual(['dashboard', 'skills'])
    expect(navSlicesForPaths(['/team?view=billing'])).toEqual(['dashboard'])
  })

  it('the core sidebar requests only its own badges', () => {
    // Home and the top level of the owner's North Star UI spec (2026-12-14, P3). Connect is under
    // Settings now and had no badge of its own, so its setup slice is no longer read on every page.
    expect(navSlicesForPaths(BUILDER_CORE_NAV_PATHS)).toEqual(['dashboard', 'fixes', 'settings'])
  })

  it('Pipeline as a Lab still carries the local worker flags (ADR 0048 amendment 2026-10-28)', () => {
    expect(navSlicesForPaths([...BUILDER_CORE_NAV_PATHS, '/pipeline'])).toContain('workers')
  })

  it('an enabled Lab adds that page\'s badge and nothing else', () => {
    expect(navSlicesForPaths([...BUILDER_CORE_NAV_PATHS, '/releases'])).toEqual([
      'dashboard',
      'fixes',
      'releases',
      'settings',
    ])
  })
})

describe('Settings badge stays put (owner walkthrough, 2026-11-17)', () => {
  // "1 key failing" appeared, vanished on the next load and came back.
  const base = { ready: true, slices: EMPTY_NAV_STAT_SLICES } as unknown as NavCounts
  const failing = { byokKeysFailing: 1, byokKeysUntested: 0, byokKeysExpiring: 0 } as unknown as NavCounts['slices']['settings']

  // Lead 2026-12-06 (owner's header review): grey skeleton pills beside nav labels read as slop. No
  // badge element exists until its count does; once known, the badge shows.
  it('shows nothing before the first load, and the badge once its count is known', () => {
    expect(renderNavBadge('/settings', { ...base, ready: false }, { openCriticalBugs: 0 })).toBeNull()
    expect(renderNavBadge('/inbox', { ...base, ready: false }, { openCriticalBugs: 0 })).toBeNull()
    const loaded = { ...base, slices: { ...EMPTY_NAV_STAT_SLICES, settings: failing } } as NavCounts
    expect(renderNavBadge('/settings', loaded, { openCriticalBugs: 0 })).not.toBeNull()
  })

  it('a load for the same app that lacks the settings slice keeps its last value', () => {
    const prev = { ...base, slices: { ...EMPTY_NAV_STAT_SLICES, settings: failing } } as NavCounts
    const next = { ...base, slices: { ...EMPTY_NAV_STAT_SLICES, settings: null } } as NavCounts
    expect(keepMissingSlices(prev, next, true).slices.settings).toBe(failing)
    // Another app or team never inherits it.
    expect(keepMissingSlices(prev, next, false).slices.settings).toBeNull()
  })
})

describe('Sign-offs badge (owner\'s North Star UI spec, 2026-12-14, §3.4)', () => {
  const base = { ready: true, slices: EMPTY_NAV_STAT_SLICES } as unknown as NavCounts
  it('counts the held fixes nobody read since they shipped, and shows nothing while unknown or zero', () => {
    expect(resolveNavBadge('/sign-offs', base, { openCriticalBugs: 0, signOffsWaiting: 61 })).toEqual({
      kind: 'health',
      tone: 'warn',
      count: 61,
      label: '61 held fixes shipped past a hold, not read since',
      hideWhenZero: true,
    })
    expect(resolveNavBadge('/sign-offs', base, { openCriticalBugs: 0, signOffsWaiting: 0 })).toBeNull()
    expect(resolveNavBadge('/sign-offs', base, { openCriticalBugs: 0, signOffsWaiting: null })).toBeNull()
    expect(resolveNavBadge('/sign-offs', base, { openCriticalBugs: 0 })).toBeNull()
  })
})
