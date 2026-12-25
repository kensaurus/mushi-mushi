import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { pageSurfaceForPath } from './pageLayout'

const css = readFileSync(join(__dirname, '..', 'styles', 'components.css'), 'utf8')

describe('one level of panel (ADR 0147)', () => {
  it('gives every page panels, and a map its own surface', () => {
    for (const path of ['/dashboard', '/reports', '/reports/abc', '/org/acme/settings/audit', '/anything-new']) expect(pageSurfaceForPath(path)).toBe('panels')
    expect(pageSurfaceForPath('/explore')).toBe('canvas')
    expect(pageSurfaceForPath('/graph')).toBe('canvas')
  })

  it('keeps a notice inside a section out of a second box', () => {
    const plain = css.replace(/\/\*[\s\S]*?\*\//g, '')
    const rules = [...plain.matchAll(/([^{};]*\.(?:notice|alert-cell)\b[^{]*)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim(), body: m[2]! }))
    // What a person sees as a box: an edge, a ground, a round corner or a shadow. A rule that only sets a
    // padding or takes an edge away draws none.
    const drawsABox = (body: string) => /(?:^|;)\s*(?:border(?!-radius)[\w-]*|background[\w-]*|box-shadow|border-radius|outline)\s*:(?!\s*(?:0(?![.\d])|none\b|transparent\b))/.test(body)
    const panels = rules.filter((r) => r.selector.includes("[data-page-surface='panels']") && drawsABox(r.body))
    expect(panels.length).toBeGreaterThan(0)
    for (const { selector } of panels) {
      const outside = /:not\(:is\(([^)]*)\) \*\)/.exec(selector)?.[1]?.split(',').map((name) => name.trim()) ?? []
      expect(outside, selector).toEqual(expect.arrayContaining(['.layout-section', '.layout-nested', '.card-flat', '.panel']))
    }
  })

  it('draws a panel only outside every other section: never a box in a box', () => {
    const rule = /\[data-page-surface='panels'\] :is\(\.layout-section, \.card-flat, \.panel(?:, \.page-block)?\):not\(:is\(([^)]*)\) \*\) \{([^}]*)\}/.exec(css)
    expect(rule, 'the panel rule and its :not()').not.toBeNull()
    for (const cls of ['.layout-section', '.layout-nested', '.card-flat', '.panel']) expect(rule?.[1]).toContain(cls)
    // Dense and flat: an edge instead of a shadow, and no corner over 6 px (--radius-md).
    expect(rule?.[2]).not.toContain('shadow')
    expect(rule?.[2]).toContain('var(--radius-md)')
  })

  it('lets a max-width on a paragraph beat the page-wide measure: the rule sits in a layer', () => {
    const at = css.indexOf('max-width: var(--container-line)')
    expect(at).toBeGreaterThan(0)
    expect(css.slice(0, at).lastIndexOf('@layer base {')).toBeGreaterThan(css.slice(0, at).lastIndexOf('\n}'))
  })
})
