/**
 * The landing's real-diagnosis card quotes a model output a reader will judge
 * the product by, so its honesty markers are pinned: the provenance line says
 * the report is a sample and the diagnosis can be wrong, and every trim of the
 * model's answer is marked with an ellipsis.
 */
import { createElement, type FunctionComponent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import fixtures from '../../../packages/server/supabase/functions/_shared/demo-report-fixtures.json'
import { RealDiagnosisCard } from '../components/landing/RealDiagnosisCard'
import { LANDING_REAL_DIAGNOSIS } from './landing-copy'
import { LANDING_REAL_DIAGNOSIS_JA, type LandingLang } from './landing-copy-ja'

const Card: FunctionComponent<{ lang?: LandingLang }> = RealDiagnosisCard

describe('landing real-diagnosis card', () => {
  it('says the report is a sample and the diagnosis can be wrong', () => {
    expect(LANDING_REAL_DIAGNOSIS.provenance).toMatch(/sample we wrote/i)
    expect(LANDING_REAL_DIAGNOSIS.provenance).toMatch(/can be wrong/i)
  })

  it('shows the evidence step the fixture supports, not a confidence number', () => {
    const fixture = fixtures.find((r) => r.id === 'celebration-zero-xp-streak')
    expect(fixture).toMatchObject({ consoleLogs: [], networkLogs: [], breadcrumbs: [] })
    expect(LANDING_REAL_DIAGNOSIS).toMatchObject({ evidence: 'One sign' })
    expect(LANDING_REAL_DIAGNOSIS).not.toHaveProperty('confidence')
  })

  it('says the same on the Japanese page, with the report and the answer left in English as written', () => {
    expect(LANDING_REAL_DIAGNOSIS_JA.provenance).toContain('サンプル')
    expect(LANDING_REAL_DIAGNOSIS_JA.provenance).toContain('間違うこともあります')
    for (const key of ['report', 'title', 'rootCause', 'suggestedFix'] as const) expect(LANDING_REAL_DIAGNOSIS_JA[key]).toBe(LANDING_REAL_DIAGNOSIS[key])
    const html = renderToStaticMarkup(createElement(Card, { lang: 'ja' }))
    expect(html).toContain(LANDING_REAL_DIAGNOSIS_JA.provenance)
    expect(html).toContain(LANDING_REAL_DIAGNOSIS_JA.labels.cause)
    expect(html.match(/lang="en"/g)?.length).toBeGreaterThanOrEqual(4)
  })

  it('marks every trim with an ellipsis', () => {
    for (const field of [LANDING_REAL_DIAGNOSIS.report, LANDING_REAL_DIAGNOSIS.rootCause]) {
      expect(field).toContain('…')
    }
    // Both answers open with numbering ("(1)", "1. **XP display**:") that the
    // card drops, so each must start with an ellipsis.
    expect(LANDING_REAL_DIAGNOSIS.rootCause.startsWith('… ')).toBe(true)
    expect(LANDING_REAL_DIAGNOSIS.suggestedFix.startsWith('… ')).toBe(true)
  })
})
