/**
 * FILE: packages/server/src/__tests__/experience-read.test.ts
 * PURPOSE: The read side of the Experience Breakdown Taxonomy (ADR 0131): the Bugs list's
 *          `breakdown` and `reporter_kind` filters, the missing-column check that keeps the list
 *          up before its migration, and Home's "Where flow breaks" aggregate.
 */
import { describe, expect, it } from 'vitest'

import {
  aggregateExperienceHeat,
  isMissingColumnError,
  parseBreakdownByFilter,
  parseBreakdownFilter,
  parseReporterKindFilter,
  type HeatSourceRow,
} from '../../supabase/functions/_shared/experience-read.ts'

describe('parseBreakdownFilter', () => {
  it('reads nothing as no filter', () => {
    expect(parseBreakdownFilter(undefined)).toEqual({ ok: true, codes: null })
    expect(parseBreakdownFilter('  ')).toEqual({ ok: true, codes: null })
  })

  it('reads one code', () => {
    expect(parseBreakdownFilter('ack')).toEqual({ ok: true, codes: ['ack'] })
    expect(parseBreakdownFilter('none')).toEqual({ ok: true, codes: ['none'] })
  })

  it('reads a family letter, either case, as every code in it', () => {
    expect(parseBreakdownFilter('T')).toEqual({ ok: true, codes: ['ack', 'wait', 'con'] })
    expect(parseBreakdownFilter('r')).toEqual({ ok: true, codes: ['reg', 'dup', 'exp', 'mis'] })
    expect(parseBreakdownFilter('F')).toEqual({ ok: true, codes: ['dead', 'void'] })
    expect(parseBreakdownFilter('O')).toEqual({ ok: true, codes: ['other'] })
  })

  it('refuses anything else instead of listing every report', () => {
    for (const bad of ['ACK', 'X', 'TT', 'crash', 'ack,wait']) {
      const r = parseBreakdownFilter(bad)
      expect(r.ok, bad).toBe(false)
    }
  })
})

describe('parseBreakdownByFilter (review r3)', () => {
  it('reads checked, nothing as no filter, and refuses the rest', () => {
    expect(parseBreakdownByFilter(undefined)).toEqual({ ok: true, checkedOnly: false })
    expect(parseBreakdownByFilter('checked')).toEqual({ ok: true, checkedOnly: true })
    for (const bad of ['Checked', 'first_read', 'stage2']) expect(parseBreakdownByFilter(bad).ok, bad).toBe(false)
  })
})

describe('parseReporterKindFilter', () => {
  it('accepts the four kinds and refuses the rest', () => {
    expect(parseReporterKindFilter('')).toEqual({ ok: true, kind: null })
    expect(parseReporterKindFilter('end_user')).toEqual({ ok: true, kind: 'end_user' })
    expect(parseReporterKindFilter('person').ok).toBe(false)
  })
})

describe('isMissingColumnError', () => {
  it('knows the PostgREST and Postgres missing-column codes', () => {
    expect(isMissingColumnError({ code: '42703', message: 'column reports.eb_primary does not exist' })).toBe(true)
    expect(isMissingColumnError({ code: 'PGRST204' })).toBe(true)
    expect(isMissingColumnError({ code: '57014', message: 'canceling statement due to statement timeout' })).toBe(false)
    expect(isMissingColumnError(null)).toBe(false)
  })
})

describe('aggregateExperienceHeat', () => {
  const row = (over: Partial<HeatSourceRow>): HeatSourceRow => ({
    area_tag: 'Checkout',
    eb_primary: 'ack',
    reporter_kind: 'end_user',
    ...over,
  })

  it('groups by area, code and who wrote it, biggest first', () => {
    const { rows, total } = aggregateExperienceHeat([
      row({}),
      row({}),
      row({ reporter_kind: 'agent' }),
      row({ area_tag: 'Settings', eb_primary: 'mis' }),
      row({}),
    ])
    expect(total).toBe(5)
    expect(rows).toEqual([
      { area: 'Checkout', family: 'T', code: 'ack', reporter_kind: 'end_user', n: 3, first_read: 0, checked: 0 },
      { area: 'Checkout', family: 'T', code: 'ack', reporter_kind: 'agent', n: 1, first_read: 0, checked: 0 },
      { area: 'Settings', family: 'R', code: 'mis', reporter_kind: 'end_user', n: 1, first_read: 0, checked: 0 },
    ])
  })

  it('leaves out no-impact, unknown and empty codes', () => {
    const { rows, total } = aggregateExperienceHeat([
      row({ eb_primary: 'none' }),
      row({ eb_primary: 'crash' }),
      row({ eb_primary: null }),
    ])
    expect(rows).toEqual([])
    expect(total).toBe(0)
  })

  it('keeps reports with no area as area null', () => {
    const { rows } = aggregateExperienceHeat([row({ area_tag: null }), row({ area_tag: '   ' })])
    expect(rows).toEqual([{ area: null, family: 'T', code: 'ack', reporter_kind: 'end_user', n: 2, first_read: 0, checked: 0 }])
  })

  it('never derives who wrote it: an empty stored kind is unknown, so the list filter agrees', () => {
    const { rows } = aggregateExperienceHeat([row({ reporter_kind: null }), row({ reporter_kind: 'person' }), row({ reporter_kind: 'machine' })])
    expect(rows).toEqual([
      { area: 'Checkout', family: 'T', code: 'ack', reporter_kind: 'unknown', n: 2, first_read: 0, checked: 0 },
      { area: 'Checkout', family: 'T', code: 'ack', reporter_kind: 'machine', n: 1, first_read: 0, checked: 0 },
    ])
  })

  it('splits each group into first reads and checked breakdowns (review r3)', () => {
    const { rows } = aggregateExperienceHeat([
      row({ eb_source: 'stage1' }),
      row({ eb_source: 'stage1' }),
      row({ eb_source: 'stage2' }),
      row({ eb_source: 'person' }),
      row({ eb_source: 'reporter' }),
      row({ eb_source: 'check_rule' }),
      row({ eb_source: 'signal_rule' }),
      // No alias: experience.source is read instead. An unknown source counts in n only.
      row({ experience: { source: 'stage1' } }),
      row({ eb_source: null }),
    ])
    expect(rows).toEqual([{ area: 'Checkout', family: 'T', code: 'ack', reporter_kind: 'end_user', n: 9, first_read: 3, checked: 5 }])
  })
})
