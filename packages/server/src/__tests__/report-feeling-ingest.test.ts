/**
 * Report ingest and the reporter's optional "What happened?" choice (ADR 0131):
 * - reportSubmissionSchema keeps a known `feeling`, and drops an unknown or
 *   malformed one without refusing the report.
 * - insertReportRow stores `reporter_feeling`, and if the column is not on the
 *   database yet (functions deploy before the hand-applied migration) stores
 *   the report without it instead of losing the report.
 */
import { describe, expect, it } from 'vitest'
import { reportSubmissionSchema } from '../../supabase/functions/_shared/schemas.ts'
import { insertReportRow } from '../../supabase/functions/_shared/report-insert.ts'
import { REPORTER_FEELINGS } from '../../supabase/functions/_shared/experience-breakdown.ts'

const report = (extra: Record<string, unknown> = {}) => ({
  projectId: '00000000-0000-4000-8000-0000000000aa',
  category: 'bug',
  description: 'The save button spins and nothing is saved',
  environment: {
    userAgent: 'Mozilla/5.0 (unit) Chrome/120',
    platform: 'Win32',
    language: 'en-US',
    viewport: { width: 1440, height: 900 },
    url: 'https://example.com/settings',
    referrer: '',
    timestamp: '2026-12-08T09:00:00Z',
    timezone: 'Asia/Tokyo',
  },
  reporterToken: 'mushi_feeling-test',
  createdAt: '2026-12-08T09:00:00Z',
  ...extra,
})

describe('reportSubmissionSchema: feeling', () => {
  it.each(REPORTER_FEELINGS)('keeps %s', (feeling) => {
    const parsed = reportSubmissionSchema.safeParse(report({ feeling }))
    expect(parsed.success).toBe(true)
    expect(parsed.success && parsed.data.feeling).toBe(feeling)
  })

  it.each([
    ['an unknown value', 'very_angry'],
    ['a breakdown code', 'ack'],
    ['a label instead of the value', 'Nothing happened'],
    ['a number', 3],
    ['an object', { feeling: 'not_expected' }],
    ['null', null],
  ])('drops %s and still accepts the report', (_name, feeling) => {
    const parsed = reportSubmissionSchema.safeParse(report({ feeling }))
    expect(parsed.success).toBe(true)
    expect(parsed.success && parsed.data.feeling).toBeUndefined()
  })

  it('a report without feeling is unchanged', () => {
    const parsed = reportSubmissionSchema.safeParse(report())
    expect(parsed.success).toBe(true)
    expect(parsed.success && 'feeling' in parsed.data ? parsed.data.feeling : undefined).toBeUndefined()
  })
})

function fakeDb(errors: Array<{ code?: string; message?: string } | null>) {
  const rows: Array<Record<string, unknown>> = []
  return {
    rows,
    from: (table: string) => {
      expect(table).toBe('reports')
      return {
        insert: async (row: Record<string, unknown>) => {
          rows.push(row)
          return { error: errors.shift() ?? null }
        },
      }
    },
  }
}

describe('insertReportRow', () => {
  it('stores reporter_feeling when the column exists', async () => {
    const db = fakeDb([null])
    const res = await insertReportRow(db, { id: 'r1', reporter_feeling: 'not_expected' })
    expect(res).toEqual({ error: null, droppedFeeling: false })
    expect(db.rows).toEqual([{ id: 'r1', reporter_feeling: 'not_expected' }])
  })

  it.each(['PGRST204', '42703'])('on %s (no such column) stores the report without the feeling', async (code) => {
    const db = fakeDb([{ code, message: "Could not find the 'reporter_feeling' column of 'reports'" }, null])
    const res = await insertReportRow(db, { id: 'r1', reporter_feeling: 'not_expected' })
    expect(res).toEqual({ error: null, droppedFeeling: true })
    expect(db.rows).toEqual([{ id: 'r1', reporter_feeling: 'not_expected' }, { id: 'r1' }])
  })

  it('does not retry other errors, or a row without a feeling', async () => {
    const dup = fakeDb([{ code: '23505', message: 'duplicate key' }])
    expect(await insertReportRow(dup, { id: 'r1', reporter_feeling: 'not_expected' })).toEqual({
      error: { code: '23505', message: 'duplicate key' },
      droppedFeeling: false,
    })
    expect(dup.rows).toHaveLength(1)

    const noFeeling = fakeDb([{ code: '42703', message: 'column "x" does not exist' }])
    const res = await insertReportRow(noFeeling, { id: 'r1' })
    expect(res.droppedFeeling).toBe(false)
    expect(res.error?.code).toBe('42703')
    expect(noFeeling.rows).toHaveLength(1)
  })
})
