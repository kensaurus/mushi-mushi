/**
 * Button kinds (ADR 0130, apps/admin/src/lib/buttonKind.ts) in dark, light and high contrast:
 * label and icon ink at least 4.5:1, edges at least 3:1, and the solid fills far enough apart to
 * tell from each other and from the status colours. Read from the real recipes and tokens.
 * Server suite for the same reason as console-tone-contrast.test.ts.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contrastRatio, parseCssColor, type Rgba } from '../../supabase/functions/_shared/design-color.ts'

const admin = resolve(__dirname, '../../../../apps/admin/src')
const read = (rel: string) => readFileSync(resolve(admin, rel), 'utf8')

function tokens(css: string, marker: string): Map<string, string> {
  const start = css.indexOf(marker)
  if (start < 0) throw new Error(`missing ${marker}`)
  const block = css.slice(start, css.indexOf('\n}', start))
  return new Map([...block.matchAll(/\n\s*--color-([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]))
}

const base = read('styles/base-and-density.css')
const dark = tokens(read('styles/theme-tokens.css'), '@theme {')
const THEMES = {
  dark,
  light: new Map([...dark, ...tokens(base, 'html[data-theme="light"] {')]),
  'high-contrast': new Map([...dark, ...tokens(base, 'html[data-theme="high-contrast"] {')]),
}

function color(theme: Map<string, string>, name: string): Rgba {
  const c = parseCssColor(theme.get(name) ?? '')
  if (!c) throw new Error(`--color-${name}: ${theme.get(name)}`)
  return c
}

/** [solid, ink on it, soft fill, label ink, edge] for each kind with a hue. */
const HUES = {
  save: ['brand', 'brand-fg', 'brand-subtle', 'brand-foreground', 'brand-edge'],
  fix: ['danger', 'danger-fg', 'danger-muted', 'danger-foreground', 'danger-edge'],
  triage: ['warn-fill', 'warn-fill-fg', 'warn-muted', 'warn-foreground', 'warn-edge'],
  run: ['act-run', 'act-run-fg', 'act-run-muted', 'act-run-foreground', 'act-run-edge'],
  send: ['act-send', 'act-send-fg', 'act-send-muted', 'act-send-foreground', 'act-send-edge'],
  bring: ['act-bring', 'act-bring-fg', 'act-bring-muted', 'act-bring-foreground', 'act-bring-edge'],
} as const
const SURFACES = ['surface', 'surface-raised', 'surface-overlay']

/** OKLab of the token itself (every compared token is written as oklch). */
function lab(theme: Map<string, string>, name: string): [number, number, number] {
  const m = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(theme.get(name) ?? '')
  if (!m) throw new Error(`--color-${name} is not oklch`)
  const h = (Number(m[3]) * Math.PI) / 180
  return [Number(m[1]), Number(m[2]) * Math.cos(h), Number(m[2]) * Math.sin(h)]
}
const distance = (t: Map<string, string>, a: string, b: string) => Math.hypot(...lab(t, a).map((v, i) => v - lab(t, b)[i]!))

// Code blocks are near-black in every theme, so a copy button on one takes the block's ink. The
// `bring` ink is dark in the light theme: 5 copy buttons were unreadable there (2026-12-07).
// A disabled button keeps its label readable (lead review 2026-12-07: "Post" looked like it was not there).
describe('a disabled button', () => {
  for (const [name, theme] of Object.entries(THEMES)) {
    it(`reads in ${name}`, () => {
      expect(contrastRatio(color(theme, 'fg-muted'), color(theme, 'surface-raised'))).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(color(theme, 'fg-muted'), color(theme, 'surface-overlay'))).toBeGreaterThanOrEqual(4.5)
    })
  }
  it('Btn draws it so', () => {
    expect(read('components/ui/forms.tsx')).toMatch(/DISABLED_BOX = 'disabled:opacity-100 bg-surface-raised text-fg-muted'/)
  })
})

describe('a copy button on a code block', () => {
  // The code block's own tokens: a static block in the dark sheet, overridden by the light theme.
  const code = tokens(read('styles/theme-tokens.css'), '@theme static {')
  const CODE = { dark: code, light: new Map([...code, ...tokens(base, 'html[data-theme="light"] {')]), 'high-contrast': new Map([...code, ...tokens(base, 'html[data-theme="high-contrast"] {')]) }
  for (const [name, theme] of Object.entries(CODE)) {
    it(`reads on the block in ${name}`, () => {
      expect(contrastRatio(color(theme, 'viz-terminal-fg'), color(theme, 'viz-terminal-bg'))).toBeGreaterThanOrEqual(4.5)
    })
  }

  it('is told it sits on code wherever it lies over one', () => {
    for (const file of ['components/ui/fields.tsx', 'components/CodePanel.tsx', 'components/integrations/DeploymentReadinessCard.tsx', 'pages/SetupGatePage.tsx']) {
      expect(read(file), file).toMatch(/<CopyButton\s+onCode/)
      expect(read(file), file).not.toMatch(/<CopyButton (?!onCode)[^>]*absolute/)
    }
    expect(contrastRatio(color(THEMES.light, 'act-bring-foreground'), color(CODE.light, 'viz-terminal-bg'))).toBeLessThan(3)
  })
})

describe('button kinds', () => {
  const src = read('lib/buttonKind.ts')

  const block = (k: string) => src.slice(src.indexOf(`\n  ${k}: {`), src.indexOf('\n  },', src.indexOf(`\n  ${k}: {`)))
  const icon = (k: string) => /icon: '(?:text-([\w-]+))?'/.exec(block(k))![1] ?? null

  it('the filled button is ink whatever its kind, and only destructive has a fill of its own', () => {
    for (const k of ['save', 'fix', 'triage', 'run', 'send', 'bring', 'open']) expect(block(k), k).toMatch(/main: FIRST,\s+second: OPEN_SECOND/)
    expect(src).toMatch(/FIRST = 'bg-brand text-brand-fg /)
  })

  it('open and quiet never take a hue, and only destructive is dashed', () => {
    for (const k of ['open', 'quiet']) {
      expect(icon(k), k).toBeNull()
      expect(block(k)).not.toMatch(/(bg|text)-(brand|danger|warn|act)/)
    }
    for (const k of ['save', 'fix', 'triage', 'run', 'send', 'bring', 'open', 'quiet']) expect(block(k)).not.toContain('dashed')
    expect(block('destructive').match(/dashed/g)).toHaveLength(3)
  })

  for (const [name, theme] of Object.entries(THEMES)) {
    for (const [kind, [solid, on, soft, ink, edge]] of Object.entries(HUES)) {
      it(`${name} ${kind}: ink ≥ 4.5:1, edge ≥ 3:1`, () => {
        expect(contrastRatio(color(theme, on), color(theme, solid))).toBeGreaterThanOrEqual(4.5)
        for (const s of [soft, ...SURFACES]) {
          expect(contrastRatio(color(theme, ink), color(theme, s)), `ink on ${s}`).toBeGreaterThanOrEqual(4.5)
          expect(contrastRatio(color(theme, edge), color(theme, s)), `edge on ${s}`).toBeGreaterThanOrEqual(3)
        }
      })
    }
    it(`${name}: the kind's icon ≥ 3:1 on the outlined button`, () => {
      for (const k of [...Object.keys(HUES), 'destructive']) {
        expect(contrastRatio(color(theme, icon(k)!), color(theme, 'surface-raised')), k).toBeGreaterThanOrEqual(3)
      }
    })
    it(`${name}: the open and quiet outline ≥ 3:1`, () => {
      for (const s of SURFACES) expect(contrastRatio(color(theme, 'neutral-edge'), color(theme, s))).toBeGreaterThanOrEqual(3)
    })
    it(`${name}: plum, teal and cyan are ≥ 0.12 from each other, the other kinds and the status hues`, () => {
      for (const a of ['act-run', 'act-send', 'act-bring']) {
        for (const b of ['act-run', 'act-send', 'act-bring', 'brand', 'danger', 'warn-fill', 'ok', 'info', 'accent', 'sev-medium']) {
          if (a !== b) expect(distance(theme, a, b), `${a} / ${b}`).toBeGreaterThanOrEqual(0.12)
        }
      }
    })
  }
})
