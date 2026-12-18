/**
 * English UI text uses ordinary Latin letters (lead, 2026-12-18). The company's registered name is
 * written with full-width letters, and in an English font those draw spaced out, like a broken page,
 * right where a buyer decides whether to trust the seller. The registered form belongs on the
 * Japanese disclosure page (apps/docs/content/legal/tokushoho.mdx), which is not read here.
 *
 * Reads the source of the console, the testers app, the web SDK and the shared marketing UI. Fails on
 * a full-width Latin letter (U+FF21-FF3A, U+FF41-FF5A), typed or as a \u escape. Comments are ignored,
 * and so is a field named `…Ja`, which holds Japanese text (the mail kit's `legalNameJa`).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

const REPO = join(__dirname, '..', '..', '..', '..')
const UI_ROOTS = ['apps/admin/src', 'apps/testers/app', 'packages/marketing-ui/src', 'packages/web/src']

const FULL_WIDTH_LATIN = /[\uFF21-\uFF3A\uFF41-\uFF5A]|\\u\{?ff(?:2[1-9a-f]|3[0-9a]|4[1-9a-f]|5[0-9a])/i

/** `legalNameJa: '…'`: the field says its text is Japanese. */
const JAPANESE_FIELD = /^\s*\w+Ja\s*:/

/** Source with block and line comments blanked (line numbers kept). */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\w])\/\/[^\n]*/g, (m, lead: string) => lead + ' '.repeat(m.length - lead.length))
}

function fullWidthLines(source: string): number[] {
  return withoutComments(source)
    .split('\n')
    .flatMap((text, i) => (FULL_WIDTH_LATIN.test(text) && !JAPANESE_FIELD.test(text) ? [i + 1] : []))
}

function uiFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return ['node_modules', '__tests__', 'dist', '.next'].includes(e.name) ? [] : uiFiles(join(dir, e.name))
    return /\.tsx?$/.test(e.name) && !/\.(test|spec)\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []
  })
}

describe('English UI text', () => {
  it('has no full-width Latin letters', () => {
    const found = UI_ROOTS.flatMap((root) => {
      const dir = join(REPO, root)
      expect(existsSync(dir), `${root} moved: update UI_ROOTS`).toBe(true)
      return uiFiles(dir).flatMap((file) =>
        fullWidthLines(readFileSync(file, 'utf8')).map((line) => `${relative(REPO, file).split(sep).join('/')}:${line}`),
      )
    })
    expect(found).toEqual([])
  })

  it('catches typed and escaped letters, and leaves Japanese, brackets and comments alone', () => {
    expect(fullWidthLines('<p>Sold by \uFF4B\uFF45\uFF4E</p>')).toEqual([1])
    expect(fullWidthLines("const a = 1\nconst name = '\\uFF2B'")).toEqual([2])
    expect(fullWidthLines('<a lang="ja">特定商取引法に基づく表記（米ドル建て）</a>')).toEqual([])
    expect(fullWidthLines("  legalNameJa: '\uFF4B\uFF45\uFF4E合同会社',")).toEqual([])
    expect(fullWidthLines("  legalNameEn: '\uFF4B\uFF45\uFF4E LLC',")).toEqual([1])
    expect(fullWidthLines('// the registered form is \uFF4B\uFF45\uFF4E')).toEqual([])
  })
})
