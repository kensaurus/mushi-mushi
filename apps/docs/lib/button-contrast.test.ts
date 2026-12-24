/**
 * White text on the accent buttons clears WCAG AA (4.5 to 1), light and dark.
 * Plain vermillion is 4.33 in light and 3.09 in dark, so these buttons use
 * `--mushi-accent-fill`, the accent mixed with a little black.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (path: string) => readFileSync(join(here, path), 'utf8').replace(/\r\n/g, '\n')
const css = read('../app/globals.css')
const brand = read('../../../packages/brand/src/editorial.css')

type Triple = [number, number, number]

function linearRgb(hex: string): Triple {
  return [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }) as Triple
}

/** `color-mix(in oklab, <hex> <share>, black)` as linear RGB: OKLab scaled by the share. */
function mixWithBlack(hex: string, share: number): Triple {
  // Scaling L, a and b by the share scales each cone response by share cubed,
  // and that scales every linear channel by the same amount.
  return linearRgb(hex).map((v) => v * share ** 3) as Triple
}

function whiteOn([r, g, b]: Triple): number {
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05)
}

const accent = (name: string) => new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(brand)![1]!
const share = (selector: string) =>
  Number(
    new RegExp(`\\n${selector} \\{\\n  --mushi-accent-fill: color-mix\\(in oklab, var\\(--mushi-vermillion\\) (\\d+)%, black\\);`).exec(css)![1],
  ) / 100

describe('white text on the accent buttons', () => {
  it.each([
    ['light', 'mushi-vermillion', ':root'],
    ['dark', 'mushi-dark-vermillion', '\\.dark'],
  ])('is at least 4.5 to 1 in %s mode', (_mode, name, selector) => {
    expect(whiteOn(linearRgb(accent(name)))).toBeLessThan(4.5)
    expect(whiteOn(mixWithBlack(accent(name), share(selector)))).toBeGreaterThanOrEqual(4.5)
  })

  it('is what the buttons use', () => {
    for (const selector of ['.landing-hero-cta--primary', '.landing-check-box__button', '.sample-dx__phone-pay']) {
      const start = css.indexOf(`\n${selector} {`)
      const body = css.slice(start, css.indexOf('}', start))
      expect(body, selector).toContain('background: var(--mushi-accent-fill)')
      expect(body, selector).toContain('color: #fff')
    }
    expect(read('../app/check/CheckClient.tsx')).not.toMatch(/bg-mushi-vermillion [^'"]*text-white/)
  })
})
