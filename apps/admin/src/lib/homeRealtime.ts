/**
 * FILE: apps/admin/src/lib/homeRealtime.ts
 * PURPOSE: What reloads Home (DashboardPage), in one place so its request budget is tested
 *          against the real subscription (lib/realtimeBudget.test.ts, MB-089).
 *
 * Only this app's rows that carry a status: a new or changed report, a fix attempt, a dispatch
 * job. Not fix_events: a busy pipeline appends one every few seconds and none of them changes
 * Home until its attempt's status moves. One /home read is 44+ PostgREST reads, so at most one
 * reload per 5 s after the last change and one per 15 s while changes keep coming.
 */

export const HOME_RELOAD_TABLES = ['reports', 'fix_attempts', 'fix_dispatch_jobs'] as const

export const HOME_RELOAD_TIMING = { debounceMs: 5000, maxWaitMs: 15_000 } as const
