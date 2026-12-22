import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { GUIDE_STAGE_ROW_NEUTRAL } from './guideSurfaces'

describe('guideSurfaces', () => {
  it('uses opaque surfaces — no transparent or alpha-mixed page bleed', () => {
    expect(GUIDE_STAGE_ROW_NEUTRAL).not.toMatch(/bg-transparent/)
    expect(GUIDE_STAGE_ROW_NEUTRAL).not.toMatch(/surface-(overlay|raised)\/\d+/)
  })

  it('a guide is one panel on the page and draws no box inside a card (ADR 0147)', () => {
    const source = readFileSync(join(__dirname, '../components/FeatureExplainPanel.tsx'), 'utf8')
    expect(source).toContain("nested ? 'layout-nested' : 'layout-section'")
    expect(source).not.toMatch(/rounded-(md|lg)|shadow-/)
  })
})
