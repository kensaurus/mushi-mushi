/**
 * The site's own typefaces, served from public/fonts so every visitor sees the
 * same page (the old stacks gave Iowan on a Mac, Palatino on Windows and a
 * third face on Android). Piazzolla for headings, Alegreya Sans for the
 * landing's text, Kaisei Tokumin for Japanese headings; all SIL OFL 1.1, the
 * licences are in public/fonts/licenses. Built by tools/fonts/build.py.
 *
 * The rules are written into <head> (app/layout.tsx) and not in globals.css:
 * only here is the base path known. No page preloads a font: on a slow phone
 * that held back the first words by about a tenth of a second (measured
 * 2026-12-25). A file loads when a letter of it is drawn, with a system face
 * of the same size in its place until then.
 */
import fonts from '../data/fonts.generated.json'
import { publicAssetPath } from './public-asset-path'

type FontKey = keyof typeof fonts

const fontUrl = (key: FontKey) => publicAssetPath(`/${fonts[key].file}`)

/** `U+3042,U+3044-3049`: which characters a file has, so the browser fetches it only for those. */
function unicodeRange(chars: string): string {
  const codes = [...chars].map((c) => c.codePointAt(0)!).sort((a, b) => a - b)
  const ranges: string[] = []
  for (let i = 0; i < codes.length; i++) {
    const start = codes[i]!
    while (codes[i + 1] === codes[i]! + 1) i++
    const end = codes[i]!
    ranges.push(start === end ? `U+${start.toString(16)}` : `U+${start.toString(16)}-${end.toString(16)}`)
  }
  return ranges.join(',')
}

/** Alegreya Sans draws small; a little larger, `1rem` looks as it does in a system face. */
const TEXT_SCALE = 1.12

const face = (key: FontKey) => {
  const f = fonts[key]
  const scale = f.family === 'Mushi Text' ? `;size-adjust:${Math.round(TEXT_SCALE * 100)}%` : ''
  const range = 'chars' in f ? `;unicode-range:${unicodeRange(f.chars)}` : ''
  return `@font-face{font-family:'${f.family}';src:url('${fontUrl(key)}') format('woff2');font-weight:${f.weight};font-style:normal;font-display:swap${scale}${range}}`
}

/**
 * System faces stretched to the width and height of ours, so the lines do not
 * jump when the file arrives. Measured with fontTools on the hero's own words:
 * Piazzolla 700 against Georgia Bold, Alegreya Sans against Arial.
 */
const FALLBACKS =
  "@font-face{font-family:'Mushi Display Fallback';src:local('Georgia Bold'),local('Georgia-Bold');size-adjust:81.5%;ascent-override:136%;descent-override:38%;line-gap-override:0%}" +
  `@font-face{font-family:'Mushi Text Fallback';src:local('Arial'),local('ArialMT'),local('Roboto');size-adjust:${(87 * TEXT_SCALE).toFixed(1)}%;ascent-override:103.5%;descent-override:34.5%;line-gap-override:0%}`

export const FONT_FACE_CSS = (Object.keys(fonts) as FontKey[]).map(face).join('') + FALLBACKS
