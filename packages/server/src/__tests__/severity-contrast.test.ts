/**
 * The console's severity palette (ADR 0169) in every theme: a word on its fill at least 6:1, a fill or its
 * edge at least 3:1 on the page (WCAG 1.4.11), and the age bar's fill too. In the server suite for the same
 * reason as console-tone-contrast.test.ts (the admin rootDir cannot import design-color.ts).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contrastRatio, parseCssColor, type Rgba } from '../../supabase/functions/_shared/design-color.ts'

const read = (file: string) => readFileSync(resolve(__dirname, '../../../../apps/admin/src/styles', file), 'utf8')

function tokens(css: string, rule: string): Map<string, string> {
  const start = css.indexOf(rule)
  if (start < 0) throw new Error(`missing ${rule}`)
  return new Map([...css.slice(start, css.indexOf('\n}', start)).matchAll(/\n\s*(--color-[\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]))
}

const dark = tokens(read('theme-tokens.css'), '@theme {')
const base = read('base-and-density.css')
const THEMES = {
  dark,
  light: new Map([...dark, ...tokens(base, 'html[data-theme="light"] {')]),
  'high-contrast': new Map([...dark, ...tokens(base, 'html[data-theme="high-contrast"] {')]),
}
const SEVERITIES = ['critical', 'high', 'medium', 'low', 'unrated']

// The cream of the light theme was the brightest thing on a dark page, for the least serious bugs (2026-12-28).
it('dark: Low is duller than every other severity', () => {
  const onPage = (s: string) => contrastRatio(parseCssColor(dark.get(`--color-sev-${s}`)!)!, parseCssColor(dark.get('--color-surface')!)!)
  for (const other of SEVERITIES.filter((s) => s !== 'low')) expect(onPage('low')).toBeLessThan(onPage(other))
})

describe.each(Object.entries(THEMES))('severity colours, %s', (_name, theme) => {
  const colour = (name: string): Rgba => {
    const c = parseCssColor(theme.get(`--color-${name}`) ?? '')
    if (!c) throw new Error(`--color-${name} cannot be read`)
    return c
  }

  it.each(SEVERITIES)('%s: its word reads on its fill, and its fill or edge stands out from the page', (severity) => {
    const fill = colour(`sev-${severity}`)
    expect(contrastRatio(colour(severity === 'critical' ? 'on-sev-critical' : 'on-sev'), fill)).toBeGreaterThanOrEqual(6)
    for (const page of ['surface', 'surface-raised', 'surface-overlay']) {
      expect(Math.max(contrastRatio(fill, colour(page)), contrastRatio(colour('sev-line'), colour(page)))).toBeGreaterThanOrEqual(3)
    }
  })

  it('the age bar stands out from the page', () => {
    for (const page of ['surface', 'surface-raised', 'surface-overlay']) expect(contrastRatio(colour('age'), colour(page))).toBeGreaterThanOrEqual(3)
  })
})
