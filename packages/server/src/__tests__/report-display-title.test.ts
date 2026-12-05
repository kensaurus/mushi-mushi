/**
 * FILE: packages/server/src/__tests__/report-display-title.test.ts
 * PURPOSE: Skill run and pipeline lists attach a bug title from the report
 *          row. A failed read must not drop the list.
 */

import { describe, expect, it } from 'vitest'
import { loadReportDisplayTitles, reportDisplayTitle } from '../../supabase/functions/_shared/report-display-title.ts'

const ID = '11111111-2222-3333-4444-555555555555'

describe('reportDisplayTitle', () => {
  it('prefers title, then summary, then description, as one line', () => {
    expect(reportDisplayTitle({ title: 'Saved search is empty', summary: 'longer' })).toBe('Saved search is empty')
    expect(reportDisplayTitle({ summary: 'Checkout button does nothing', description: 'the handler is missing' })).toBe('Checkout button does nothing')
    expect(reportDisplayTitle({ description: 'Line one\nline two' })).toBe('Line one line two')
    expect(reportDisplayTitle({ title: '  ' })).toBeNull()
    expect(reportDisplayTitle(null)).toBeNull()
  })
})

describe('loadReportDisplayTitles', () => {
  it('maps the ids the list asked for', async () => {
    const titles = await loadReportDisplayTitles({
      from: () => ({
        select: () => ({
          in: async () => ({
            data: [{ id: ID, title: null, summary: 'Checkout button does nothing', description: null }],
            error: null,
          }),
        }),
      }),
    }, [ID, null, 'not-a-uuid'])
    expect(titles.get(ID)).toBe('Checkout button does nothing')
  })

  it('returns nothing when the read fails or there are no ids', async () => {
    const failed = await loadReportDisplayTitles({
      from: () => ({
        select: () => ({
          in: async () => ({ data: null, error: { message: 'nope' } }),
        }),
      }),
    }, [ID])
    expect(failed.size).toBe(0)
    let called = false
    const empty = await loadReportDisplayTitles({
      from: () => {
        called = true
        return { select: () => ({ in: async () => ({ data: [], error: null }) }) }
      },
    }, [null])
    expect(called).toBe(false)
    expect(empty.size).toBe(0)
  })
})
