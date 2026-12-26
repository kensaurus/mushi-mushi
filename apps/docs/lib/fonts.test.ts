/**
 * The self-hosted typefaces (lib/fonts.ts, tools/fonts/build.py): the files
 * match the list they were built with, every Japanese heading character is in
 * one of them, the first screen stays light, and the licences ship with them.
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import fonts from '../data/fonts.generated.json'
import { FONT_FACE_CSS } from './fonts'
import { landingCopy } from './landing-copy-ja'

const DOCS = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (...rel: string[]) => readFileSync(join(DOCS, ...rel), 'utf8')
const cjk = (text: string) => [...text].filter((c) => c.codePointAt(0)! > 0x2fff)

describe('self-hosted typefaces', () => {
  it('ships the files the list was built with, and no other', () => {
    for (const f of Object.values(fonts)) {
      const body = readFileSync(join(DOCS, 'public', f.file))
      expect(createHash('sha256').update(body).digest('hex'), f.file).toBe(f.sha256)
      // The CDN keeps these for a year: the name has to change with the bytes.
      expect(f.file).toContain(f.sha256.slice(0, 8))
      expect(FONT_FACE_CSS).toContain(f.file)
    }
    const shipped = readdirSync(join(DOCS, 'public', 'fonts')).filter((n) => n.endsWith('.woff2'))
    expect(shipped.map((n) => `fonts/${n}`).sort()).toEqual(Object.values(fonts).map((f) => f.file).sort())
  })

  it('ships the Open Font License beside them', () => {
    for (const name of ['Piazzolla', 'AlegreyaSans', 'KaiseiTokumin']) {
      const file = join(DOCS, 'public', 'fonts', 'licenses', `OFL-${name}.txt`)
      expect(existsSync(file), name).toBe(true)
      expect(readFileSync(file, 'utf8')).toContain('SIL OPEN FONT LICENSE Version 1.1')
    }
  })

  it('keeps the first screen\'s fonts small (16 KB English, 12 KB Japanese) and preloads none', () => {
    expect(fonts.hero.bytes + fonts.text.bytes).toBeLessThan(16 * 1024)
    expect(fonts.hero.bytes + fonts.heroJapanese.bytes).toBeLessThan(12 * 1024)
    // A preloaded font held back the first words on a slow phone.
    for (const f of [['app', 'layout.tsx'], ['components', 'landing', 'CinematicEditorialHero.tsx']]) {
      expect(read(...f)).not.toMatch(/rel="preload"[^>]*as="font"/)
    }
  })

  it('has every letter of the first heading and the check box heading; if not, run tools/fonts/build.py', () => {
    for (const [file, lang] of [['index.mdx', 'en'], ['ja.mdx', 'ja']] as const) {
      const title = read('content', file).match(/title=\{<>(.*?)<\/>\}/)?.[1]?.replace(/<[^>]+>/g, '') ?? ''
      expect(title.length).toBeGreaterThan(0)
      const have = new Set(fonts.hero.chars + fonts.heroJapanese.chars)
      expect([...title, ...landingCopy(lang).LANDING_CHECK.heading].filter((c) => !have.has(c))).toEqual([])
    }
  })

  it('has every character of the Japanese headings; if not, run tools/fonts/build.py', () => {
    const page = read('content', 'ja.mdx')
    const ja = landingCopy('ja')
    const title = page.match(/title=\{<>(.*?)<\/>\}/)?.[1] ?? ''
    expect(title.length).toBeGreaterThan(0)
    const first = new Set(fonts.japaneseFirst.chars)
    const firstScreen = cjk(title + ja.LANDING_CHECK.heading + ja.LANDING_HERO_STORY.said)
    expect(firstScreen.filter((c) => !first.has(c))).toEqual([])

    const all = new Set(fonts.japaneseFirst.chars + fonts.japaneseRest.chars)
    const headings = [...page.matchAll(/^#+ (.*)$/gm)].map((m) => m[1])
    const copy = read('lib', 'landing-copy-ja.ts')
    const keyed = [...copy.matchAll(/^\s*(?:heading|title|name|who|step|question|promise|label|badge):\s*'([^']*)'/gm)].map((m) => m[1])
    expect(keyed.length).toBeGreaterThan(20)
    expect(cjk([...headings, ...keyed].join('')).filter((c) => !all.has(c))).toEqual([])
  })
})
