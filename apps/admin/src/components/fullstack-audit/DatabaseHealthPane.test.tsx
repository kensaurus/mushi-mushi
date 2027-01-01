/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/fullstack-audit/DatabaseHealthPane.test.tsx
 * PURPOSE: Database health says what state the app's Supabase project is in
 *          and what to do: the grade, size against the tier, cache, sharing,
 *          advice and the top issues with fix links; and, when the app is not
 *          linked, the one setting to fill in.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { databaseState, DatabaseHealthPane, sizeLine, type DbHealthPayload } from './DatabaseHealthPane'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
const render = (payload: unknown, readAt: string | null = null) => act(() => root.render(createElement(MemoryRouter, null, createElement(DatabaseHealthPane, { payload: payload as DbHealthPayload | null, readAt }))))

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const HEALTH = {
  grade: 'act' as const,
  tier: { name: 'Micro', memoryGb: 1, recommendedMaxGb: 10, monthlyUsd: 10 },
  sizeMb: 1934,
  sizePctOfRecommended: 19,
  cacheHitPct: 99.95,
  connections: 18,
  maxConnections: 60,
  statsReset: '2026-10-14T05:00:00Z',
  counts: { error: 1, warn: 134, info: 330 },
  top: [{ name: 'security_definer_view', title: 'Security Definer View', level: 'ERROR' as const, category: 'security' as const, count: 1, remediation: 'https://supabase.com/docs/x' }],
  advice: ['Fix the 1 error first: security definer view.'],
}

describe('DatabaseHealthPane', () => {
  it('says when the numbers were read, also for a kept answer', () => {
    render({ projectRef: 'jghcferpoaqntpfqvayf', sharedWith: [], health: HEALTH }, new Date(Date.now() - 3 * 3_600_000).toISOString())
    expect(container.querySelector('header')?.textContent).toMatch(/Read from Supabase 3 ?h/)
  })

  it('shows the grade, the facts, who shares the project, the advice and fix links', () => {
    render({ projectRef: 'jghcferpoaqntpfqvayf', sharedWith: ['Garden log', 'Night bus'], health: HEALTH })
    const text = container.textContent ?? ''
    expect(text).toContain('Needs you')
    // REGRESSION (2027-01-01): two apps showed the same numbers and neither said why.
    expect(container.querySelector('[data-testid="database-shared"]')?.textContent).toBe('Garden log and Night bus use this database too, with these same numbers.')
    expect(text).toContain('1.9 GB of 10 GB recommended (Micro, 1 GB memory, about $10/mo)')
    expect(text).toContain('18 of 60 in use')
    expect(text).toContain('Fix the 1 error first')
    expect(text).toContain('1 error, 134 warnings, 330 suggestions')
    expect(container.querySelector('a[href="https://supabase.com/docs/x"]')?.textContent).toContain('How to fix')
  })

  it('names the one setting to fill in when the app is not linked', () => {
    render({ projectRef: null, reason: 'no_project_ref' })
    expect(container.querySelector('a[href="/settings?tab=general"]')?.textContent).toContain('Link the project')
    render({ projectRef: null, reason: 'no_supabase_pat' })
    expect(container.querySelector('a[href="/settings?tab=byok"]')).not.toBeNull()
  })

  it('gives the list the state and the one thing to know, and no pass without a read', () => {
    expect(databaseState({ projectRef: 'r', health: HEALTH })).toEqual({ state: 'blocks', words: '1 error, 134 warnings, 330 suggestions' })
    expect(databaseState({ projectRef: null, reason: 'no_project_ref' })).toEqual({ state: 'not_checked', words: 'No Supabase project is linked' })
    expect(databaseState(null).state).toBe('not_checked')
    expect(databaseState({ projectRef: 'r', sharedWith: ['Garden log', 'Night bus'], health: HEALTH }).words).toBe('1 error, 134 warnings, 330 suggestions. Shared with 2 other apps')
  })

  it('says it when nobody knows whether the database is shared', () => {
    render({ projectRef: 'r', sharedWith: null, health: HEALTH })
    expect(container.querySelector('[data-testid="database-shared"]')?.textContent).toContain('could not read')
    render({ projectRef: 'r', sharedWith: ['Night bus'], health: HEALTH })
    expect(container.querySelector('[data-testid="database-shared"]')?.textContent).toBe('Night bus uses this database too, with these same numbers.')
    render({ projectRef: 'r', sharedWith: [], health: HEALTH })
    expect(container.querySelector('[data-testid="database-shared"]')).toBeNull()
  })

  it('says when the stats could not be read, instead of hiding them', () => {
    render({ projectRef: 'ref', health: { ...HEALTH, sizeMb: null, cacheHitPct: null, connections: null }, statsError: 'execute_sql returned no rows Mushi could read' })
    expect(container.textContent).toContain('Size, cache and connections could not be read this time')
  })

  it('lists where time and space go, and says why a list is empty', () => {
    const hotspots = {
      slow: null,
      slowSince: null,
      tables: [{ name: 'public.cron_runs', bytes: 180 * 1_048_576, rows: 133_723, dead: 17_223 }],
      unusedIndexes: [{ name: 'public.idx_cron_runs_job_started', table: 'cron_runs', bytes: 12 * 1_048_576 }],
    }
    render({ projectRef: 'ref', health: { ...HEALTH, hotspots } })
    const text = container.querySelector('[data-testid="database-hotspots"]')?.textContent ?? ''
    expect(text).toContain('Query timings could not be read')
    expect(text).toContain('public.cron_runs180 MB, about 133,723 rows, 17,223 dead rows')
    expect(text).toContain('Unused indexes (1, 12 MB)')
  })

  it('sizeLine without a known tier is just the size', () => {
    expect(sizeLine({ ...HEALTH, tier: null, sizeMb: 512 })).toBe('512 MB')
  })
})
