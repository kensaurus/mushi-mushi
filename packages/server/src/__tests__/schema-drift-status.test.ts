/**
 * FILE: packages/server/src/__tests__/schema-drift-status.test.ts
 * PURPOSE: A schema-drift run fails only on an error finding (a removed table). Walk r9 NEW 1:
 *          "Full-stack audit ✕ failed" on Checks while the audit page said "7 warnings · 4 notes".
 */
import { describe, expect, it } from 'vitest'
import { schemaDriftRunStatus } from '../../supabase/functions/_shared/schema-drift-status.ts'

describe('schemaDriftRunStatus', () => {
  it('warnings and notes only are warn', () => {
    expect(schemaDriftRunStatus({ insertErrors: 0, errorFindings: 0 })).toBe('warn')
  })
  it('an error finding fails the run', () => {
    expect(schemaDriftRunStatus({ insertErrors: 0, errorFindings: 1 })).toBe('fail')
  })
  it('findings that could not be saved make the run an error', () => {
    expect(schemaDriftRunStatus({ insertErrors: 2, errorFindings: 1 })).toBe('error')
  })
})
