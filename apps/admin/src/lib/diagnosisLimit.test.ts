/**
 * A report whose diagnosis waits for the plan limit: the console's rule and
 * words are the server's, and the bug page says the limit, not "Sorted".
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { reportDiagnosisView, waitingCause } from './reportDiagnosis'

const rules = (path: string) => {
  const src = readFileSync(resolve(__dirname, path), 'utf8')
  return src.slice(src.indexOf('/** True while the diagnosis waits'))
}

describe('diagnosisLimit', () => {
  it('is the same rule and text as the server', () => {
    expect(rules('./diagnosisLimit.ts')).toBe(rules('../../../../packages/server/supabase/functions/_shared/diagnosis-limit.ts'))
  })

  it('reads as waiting although the first check sorted the report', () => {
    const report = { status: 'new', stage1_classification: { category: 'bug' }, processing_error: 'quota_exceeded:SPEND_CAP_REACHED' }
    expect(reportDiagnosisView(report)).toEqual({ kind: 'waiting', message: expect.stringContaining('spend cap') })
    expect(waitingCause(report)).toContain('limit')
    expect(reportDiagnosisView({ ...report, status: 'triaged' }).kind).not.toBe('waiting')
  })
})
