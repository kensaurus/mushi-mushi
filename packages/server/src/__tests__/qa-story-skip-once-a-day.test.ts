/**
 * FILE: packages/server/src/__tests__/qa-story-skip-once-a-day.test.ts
 * PURPOSE: A story the edge runner cannot run (the `local` provider, CLI only)
 *          writes one "skipped" run per UTC day, not one per scheduled tick.
 *          On 2026-12-06 three such stories had written 504 skipped rows in
 *          7 days. The Scheduled tests day strip still gets its one skipped
 *          row a day (api/routes/qa-coverage.ts).
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const runnerSrc = readFileSync(resolve(__dirname, '../../supabase/functions/qa-story-runner/index.ts'), 'utf8')

type Filter = { col: string; op: string; val: unknown }

/** A tiny query-builder stub over an in-memory qa_story_runs table. */
function fakeDb(rows: Array<{ id: string; story_id: string; status: string; created_at: string }>, failRead = false) {
  return {
    from(table: string) {
      expect(table).toBe('qa_story_runs')
      const filters: Filter[] = []
      const q = {
        select: () => q,
        eq: (col: string, val: unknown) => (filters.push({ col, op: 'eq', val }), q),
        gte: (col: string, val: unknown) => (filters.push({ col, op: 'gte', val }), q),
        limit: async (n: number) => {
          if (failRead) return { data: null, error: { message: 'boom' } }
          const hit = rows.filter((r) =>
            filters.every((f) =>
              f.op === 'eq'
                ? (r as Record<string, unknown>)[f.col] === f.val
                : String((r as Record<string, unknown>)[f.col]) >= String(f.val),
            ),
          )
          return { data: hit.slice(0, n), error: null }
        },
      }
      return q
    },
  }
}

describe('skip-once-a-day', () => {
  it('knows which providers the edge runner executes', async () => {
    const { edgeCannotRun } = await import('../../supabase/functions/qa-story-runner/skip-once-a-day.ts')
    expect(edgeCannotRun('local')).toBe(true)
    expect(edgeCannotRun(null)).toBe(true)
    expect(edgeCannotRun('firecrawl_actions')).toBe(false)
    expect(edgeCannotRun('browserbase')).toBe(false)
  })

  it('finds a skipped run from earlier the same UTC day, and only that', async () => {
    const { skippedAlreadyToday, utcDayStart } = await import(
      '../../supabase/functions/qa-story-runner/skip-once-a-day.ts'
    )
    const now = new Date('2026-12-06T15:00:00.000Z')
    expect(utcDayStart(now)).toBe('2026-12-06T00:00:00.000Z')
    const rows = [
      { id: 'a', story_id: 's1', status: 'skipped', created_at: '2026-12-06T01:00:00.000Z' },
      { id: 'b', story_id: 's2', status: 'skipped', created_at: '2026-12-05T23:00:00.000Z' },
      { id: 'c', story_id: 's3', status: 'passed', created_at: '2026-12-06T02:00:00.000Z' },
    ]
    const db = fakeDb(rows) as never
    expect(await skippedAlreadyToday(db, 's1', now)).toBe(true)
    expect(await skippedAlreadyToday(db, 's2', now)).toBe(false) // yesterday's
    expect(await skippedAlreadyToday(db, 's3', now)).toBe(false) // not a skip
  })

  it('a failed read writes the row rather than losing the day', async () => {
    const { skippedAlreadyToday } = await import('../../supabase/functions/qa-story-runner/skip-once-a-day.ts')
    expect(await skippedAlreadyToday(fakeDb([], true) as never, 's1', new Date())).toBe(false)
  })

  it('the scheduled loop checks before it inserts the running row', () => {
    const check = runnerSrc.indexOf('edgeCannotRun(story.browser_provider) && (await skippedAlreadyToday(db, story.id, now))')
    const insertRunning = runnerSrc.indexOf(".insert({ story_id: story.id, project_id: pid, status: 'running' })")
    expect(check).toBeGreaterThan(-1)
    expect(insertRunning).toBeGreaterThan(check)
  })
})
