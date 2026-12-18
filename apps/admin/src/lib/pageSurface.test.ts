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
    const rules = css.match(/\[data-page-surface='panels'\] [^{]*\.(?:notice|alert-cell)[^{]*\{/g) ?? []
    expect(rules.length).toBeGreaterThan(0)
    for (const rule of rules) expect(rule).toContain(':not(:is(.layout-section, .layout-nested, .card-flat, .panel) *)')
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
