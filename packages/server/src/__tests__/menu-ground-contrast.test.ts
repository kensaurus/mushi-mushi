/**
 * The console's pine menu and the drawn ground over Home, Fixes and All apps (ADR 0168) keep their words
 * readable in every theme: text at least 4.5:1 (WCAG 1.4.3), what is drawn to be counted at least 3:1 against
 * its outline (1.4.11). It reads the tokens from the admin stylesheets, so a token change is measured.
 * In the server suite for the same reason as console-tone-contrast.test.ts (the admin rootDir cannot import
 * design-color.ts).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contrastRatio, parseCssColor, type Rgba } from '../../supabase/functions/_shared/design-color.ts'

const admin = resolve(__dirname, '../../../../apps/admin/src')
const read = (rel: string) => readFileSync(resolve(admin, rel), 'utf8')

function declarations(css: string, marker: string): Map<string, string> {
  const start = css.indexOf(marker)
  if (start < 0) throw new Error(`missing ${marker}`)
  let depth = 0
  let end = start
  for (let i = css.indexOf('{', start); i < css.length; i++) {
    if (css[i] === '{') depth++
    else if (css[i] === '}' && --depth === 0) {
      end = i
      break
    }
  }
  return new Map([...css.slice(start, end).matchAll(/(?:^|\n)\s*(--color-[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]))
}

const DARK = declarations(read('styles/theme-tokens.css'), '@theme {')
const base = read('styles/base-and-density.css')
const THEMES = {
  dark: DARK,
  light: new Map([...DARK, ...declarations(base, 'html[data-theme="light"] {')]),
  'high-contrast': new Map([...DARK, ...declarations(base, 'html[data-theme="high-contrast"] {')]),
} as const

function token(theme: ReadonlyMap<string, string>, name: string): Rgba {
  const raw = theme.get(`--color-${name}`)
  if (!raw) throw new Error(`--color-${name} is not defined`)
  const alias = /^var\(--color-([\w-]+)\)$/.exec(raw)
  if (alias) return token(theme, alias[1])
  const c = parseCssColor(raw)
  if (!c) throw new Error(`--color-${name}: cannot parse ${raw}`)
  return c
}

/** [ground, what is written on it]. */
const WORDS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['pine', ['on-pine', 'on-pine-soft', 'on-pine-warn', 'on-pine-danger']],
  ['pine-raised', ['on-pine', 'on-pine-soft', 'on-pine-warn', 'on-pine-danger']],
  ['pine-here', ['pine-here-fg', 'pine-here-danger']],
  ['ground-deep', ['on-deep', 'on-deep-soft']],
  // The task and its state stand over the sky and both hills.
  ['ground-sky', ['fg', 'fg-secondary', 'danger-foreground', 'warn-foreground', 'info-foreground', 'ok-foreground']],
  ['ground-far', ['fg', 'fg-secondary']],
  ['ground-near', ['fg']],
  ['ground-sage', ['fg', 'fg-secondary', 'fg-muted', 'accent-foreground', 'danger-foreground', 'warn-foreground', 'ok-foreground']],
]

describe.each(Object.entries(THEMES))('the menu and the ground, %s', (_name, theme) => {
  it.each(WORDS.flatMap(([ground, inks]) => inks.map((ink) => [ink, ground] as const)))('%s reads on %s', (ink, ground) => {
    expect(contrastRatio(token(theme, ink), token(theme, ground))).toBeGreaterThanOrEqual(4.5)
  })

  it.each(['critical', 'high', 'medium', 'low', 'unrated'])('a %s bug stands out from the hill behind it or from its own outline', (severity) => {
    const bug = token(theme, `sev-${severity}`)
    expect(Math.max(contrastRatio(bug, token(theme, 'ground-near')), contrastRatio(bug, token(theme, 'ground-ink')))).toBeGreaterThanOrEqual(3)
  })

  // The number stands on its step's fill, and the fill (the line, a page's icon) stands on the menu.
  it.each(['catch', 'fix', 'check', 'ship', 'improve'])('the %s step carries its number and stands out from the menu', (step) => {
    const fill = token(theme, `step-${step}`)
    expect(contrastRatio(token(theme, 'on-step'), fill)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(fill, token(theme, 'pine'))).toBeGreaterThanOrEqual(3)
  })
})
