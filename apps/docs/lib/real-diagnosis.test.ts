/**
 * Two diagnosis cards a reader will judge the product by, so their honesty
 * markers are pinned.
 *   - The landing's card (ADR 0150, note of 2027-01-01) is the sample of
 *     /demo/diagnosis in plain words, from the same file, and says we wrote it.
 *   - The card on /demo/diagnosis quotes a model output: the provenance line says
 *     the report is a sample and the diagnosis can be wrong, and every trim of
 *     the model's answer is marked with an ellipsis.
 */
import { createElement, type FunctionComponent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import fixtures from '../../../packages/server/supabase/functions/_shared/demo-report-fixtures.json'
import { RealDiagnosisCard } from '../components/landing/RealDiagnosisCard'
import { SampleDiagnosisCard } from '../components/landing/SampleDiagnosisCard'
import report from '../data/sample-report.json'
import { LANDING_DIAGNOSIS, LANDING_REAL_DIAGNOSIS } from './landing-copy'
import { landingCopy, type LandingLang } from './landing-copy-ja'

/** What a reader sees: no tags, entities decoded. */
const text = (html: string) =>
  html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ')

describe('landing diagnosis card', () => {
  const Card: FunctionComponent<{ lang?: LandingLang }> = SampleDiagnosisCard
  const card = (lang: LandingLang) => renderToStaticMarkup(createElement(Card, { lang }))

  it.each(['en', 'ja'] as const)('shows the sample of /demo/diagnosis, in its words, and links to it (%s)', (lang) => {
    const shown = text(card(lang))
    for (const words of [report.description, report.stage2_analysis.title, report.stage2_analysis.summary]) expect(shown).toContain(words)
    expect(card(lang)).toContain('href="/demo/diagnosis"')
    expect(shown).toContain(landingCopy(lang).LANDING_DIAGNOSIS.provenance)
  })

  it('says that we wrote both halves, and that a real one can be wrong', () => {
    expect(LANDING_DIAGNOSIS.provenance).toMatch(/sample: we wrote the report and the diagnosis/)
    expect(LANDING_DIAGNOSIS.caution).toMatch(/can be wrong/)
    const ja = landingCopy('ja').LANDING_DIAGNOSIS
    expect(ja.provenance).toMatch(/サンプルです。報告も診断も、私たちが書きました/)
    expect(ja.caution).toContain('間違うこともあります')
    // The Japanese words for the cause are ours, and the label says so.
    expect(text(card('ja'))).toContain(`${ja.labels.translation} ${ja.translation}`)
    for (const lang of ['en', 'ja'] as const) {
      const shown = text(card(lang))
      expect(shown).toContain(landingCopy(lang).LANDING_DIAGNOSIS.caution)
      // First on the card: on a phone a note under it was a screen away.
      expect(shown.indexOf(landingCopy(lang).LANDING_DIAGNOSIS.provenance)).toBeLessThan(shown.indexOf(report.description))
    }
    expect(LANDING_DIAGNOSIS.evidence.replace('’', "'")).toBe(report.evidence.signs)
  })

  it('keeps the technical part and the full text closed, and its button says it copies the sample', () => {
    const html = card('en')
    expect(html.match(/<details[^>]*>/g)).toEqual(['<details class="landing-tap">', '<details class="landing-tap">'])
    expect(html).toContain(`<summary>${LANDING_DIAGNOSIS.technicalLabel}</summary>`)
    const closed = [...html.matchAll(/<details[\s\S]*?<\/details>/g)].map((m) => text(m[0]))
    expect(closed[0]).toContain('SAMPLE, do not fix')
    expect(closed[1]).toContain(report.stage2_analysis.rootCause)
    expect(LANDING_DIAGNOSIS.copyLabel).toBe('Copy the sample text')
    expect(text(html)).toContain(LANDING_DIAGNOSIS.copyLabel)
  })

  it('has no word only a programmer knows before a tap', () => {
    const shown = text(card('en').replace(/<details[\s\S]*?<\/details>/g, ' '))
    expect(shown).toContain(report.stage2_analysis.summary)
    for (const word of [/handler/i, /\bstate\b/, /props/i, /async/i, /\bAPI\b/, /undefined|null/i, /\.tsx?\b/, /component/i, /haptic/i, /regression/i, /fails silently/i, /\bXP\b/]) {
      expect(shown).not.toMatch(word)
    }
  })
})

describe('the diagnosis the model wrote (/demo/diagnosis)', () => {
  it('shows its provenance every time', () => {
    expect(text(renderToStaticMarkup(createElement(RealDiagnosisCard)))).toContain(LANDING_REAL_DIAGNOSIS.provenance)
  })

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
