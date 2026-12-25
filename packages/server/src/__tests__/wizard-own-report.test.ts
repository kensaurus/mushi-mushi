/**
 * FILE: packages/server/src/__tests__/wizard-own-report.test.ts
 * PURPOSE: The builder's own answer in the setup wizard gets one full
 *          diagnosis and never uses up the one kept for the first real report.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  WIZARD_OWN_REPORT_SOURCE,
  canBeFirstReport,
  firstRealReportId,
  isEarlyRealReport,
  isNonRealReport,
} from '../../supabase/functions/_shared/first-report.ts'
import { isActivationCandidate } from '../../supabase/functions/_shared/activation.ts'

const row = (id: string, source?: string) => ({ id, custom_metadata: source ? { source } : {} })
const own = { source: WIZARD_OWN_REPORT_SOURCE }

describe('the wizard answer', () => {
  it('is marked cli_wizard_own, the name the CLI sends', () => {
    expect(WIZARD_OWN_REPORT_SOURCE).toBe('cli_wizard_own')
  })

  it('gets a full diagnosis once per project', () => {
    const rows = [row('sample', 'mushi_sample'), row('w1', 'cli_wizard_own'), row('w2', 'cli_wizard_own')]
    expect(isEarlyRealReport(rows, 'w1')).toBe(true)
    expect(isEarlyRealReport(rows, 'w2')).toBe(false)
  })

  it('leaves the full diagnosis of the first real report alone', () => {
    const rows = [row('w1', 'cli_wizard_own'), row('real1'), row('real2')]
    expect(isEarlyRealReport(rows, 'real1')).toBe(true)
    expect(isEarlyRealReport(rows, 'real2')).toBe(false)
    expect(firstRealReportId(rows)).toBe('real1')
  })

  it('never marks the project as done at ingest', () => {
    expect(canBeFirstReport(own)).toBe(false)
    expect(canBeFirstReport({ source: 'cli_wizard' })).toBe(false)
    expect(canBeFirstReport({ source: 'widget' })).toBe(true)
    const ingest = readFileSync(resolve(__dirname, '../../supabase/functions/api/helpers.ts'), 'utf8')
    expect(ingest).toContain('!firstReportEmitted.has(projectId) && canBeFirstReport(enrichedMetadata)')
  })

  it('does not stamp the first diagnosis either, so the steps stay in order', () => {
    const classify = readFileSync(resolve(__dirname, '../../supabase/functions/classify-report/index.ts'), 'utf8')
    expect(classify).toContain('if (canBeFirstReport(report.custom_metadata')
    expect(classify).toContain('(row) => canBeFirstReport(row.custom_metadata)')
  })

  it('still gets its own when real reports came first', () => {
    expect(isEarlyRealReport([row('real1'), row('w1', 'cli_wizard_own')], 'w1')).toBe(true)
  })

  it('is a real report, but not one from a user of the app', () => {
    expect(isNonRealReport(own)).toBe(false)
    expect(isActivationCandidate({ id: 'w1', source: 'widget', custom_metadata: own, url: 'cli://wizard' })).toBe(false)
  })
})
