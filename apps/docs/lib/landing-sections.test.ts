/**
 * The landing redesign of 2026-12-09 (owner: "the landing page looks really
 * badly designed"): one loop diagram for the promise, HTML graphics in place
 * of the two English-only rasters, product pictures on the extra checks,
 * proportional pricing bars, a typographic audience list, no WebGL ink in the
 * hero, and deliberate Japanese typography. Each section renders in English
 * and Japanese from the copy files.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement, type FunctionComponent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LandingPromise, PROMISE_STATION } from '../components/landing/LandingPromise'
import { LandingBeforeAfter, WITH_EVENTS, WITHOUT_EVENTS } from '../components/landing/LandingBeforeAfter'
import { LandingPlugIn } from '../components/landing/LandingPlugIn'
import { LandingStory } from '../components/landing/LandingStory'
import { LandingFeatures } from '../components/landing/LandingFeatures'
import { LandingAudience } from '../components/landing/LandingAudience'
import { PricingStrip } from '../components/landing/PricingStrip'
import {
  LANDING_BEFORE_AFTER,
  LANDING_FEATURE_MOCKS,
  LANDING_PLUG_IN,
  LANDING_PRICING_STRIP,
  LANDING_PROMISE,
} from './landing-copy'
import {
  LANDING_BEFORE_AFTER_JA,
  LANDING_FEATURE_MOCKS_JA,
  LANDING_PLUG_IN_JA,
  LANDING_PROMISE_JA,
  landingCopy,
  type LandingLang,
} from './landing-copy-ja'
import { leadingNumber, priceAmount, tierBars } from './landing-pricing'
import { PRICING_TIERS } from './public-copy'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DOCS = join(__dirname, '..')
const read = (...rel: string[]) => readFileSync(join(DOCS, ...rel), 'utf8')

const render = (C: FunctionComponent<{ lang?: LandingLang }>, lang: LandingLang) =>
  renderToStaticMarkup(createElement(C, { lang }))
/** Text content, entities decoded enough for the copy we use. */
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')

const LANGS: LandingLang[] = ['en', 'ja']

describe('promise loop (LandingPromise)', () => {
  it('keeps the experience promise word for word, as the concept page has it', () => {
    expect(LANDING_PROMISE.promise).toBe(
      'Never take the user’s flow away from their intent. When it happens, make it visible and recoverable.',
    )
    // The concept page wraps the line and uses a straight apostrophe; the landing typesets it.
    const plain = (t: string) => t.replace(/[’']/g, "'").replace(/\s+/g, ' ')
    expect(plain(read('content', 'concepts', 'experience-promise.mdx'))).toContain(plain(LANDING_PROMISE.promise))
    expect(text(render(LandingPromise, 'en'))).toContain(LANDING_PROMISE.promise)
    expect(LANDING_PROMISE_JA.promise).toBe(
      'ユーザーが「やろうとしていたこと」を途中で止めさせない。止まってしまったときは、何が起きたかを見せて、元に戻せるようにする。',
    )
    expect(text(render(LandingPromise, 'ja'))).toContain(LANDING_PROMISE_JA.promise)
  })

  it('pins all seven promises to the station each protects', () => {
    expect(PROMISE_STATION).toEqual({ N1: 0, N5: 0, N2: 1, N3: 2, N7: 2, N4: 3, N6: 3 })
    expect(Object.keys(PROMISE_STATION).sort()).toEqual(LANDING_PROMISE.promises.map((p) => p.id).sort())
    for (const lang of LANGS) {
      const html = render(LandingPromise, lang)
      const stations = html.split('class="landing-promise__station"').slice(1)
      expect(stations).toHaveLength(4)
      const idsAt = stations.map((s) => [...s.matchAll(/landing-promise__id">(N\d)</g)].map((m) => m[1]))
      expect(idsAt).toEqual([['N1', 'N5'], ['N2'], ['N3', 'N7'], ['N4', 'N6']])
    }
  })

  it('is one diagram, not a wall of cards, and keeps both links', () => {
    for (const lang of LANGS) {
      const html = render(LandingPromise, lang)
      expect(html).not.toContain('landing-diagnosis-card')
      expect(html).toContain('href="/concepts/experience-promise"')
      expect(html).toContain('href="/concepts/how-it-broke"')
      expect(html.match(/<ol /g)).toHaveLength(1)
    }
  })
})

describe('with and without, on one clock (LandingBeforeAfter)', () => {
  it('renders every step in both languages, with the cause file', () => {
    for (const [lang, c] of [
      ['en', LANDING_BEFORE_AFTER],
      ['ja', LANDING_BEFORE_AFTER_JA],
    ] as const) {
      const t = text(render(LandingBeforeAfter, lang))
      for (const step of Object.values(c.without.steps)) expect(t).toContain(step)
      for (const step of Object.values(c.with.steps)) expect(t).toContain(step)
      expect(t).toContain('cart.tsx:16')
      expect(t).toContain(c.with.title)
      expect(t).toContain(c.without.title)
    }
  })

  it('finishes the Mushi Mushi lane in the first half of the axis; the other one runs the whole way', () => {
    const withEnd = Math.max(...WITH_EVENTS.map((e) => e.at))
    const withoutEnd = Math.max(...WITHOUT_EVENTS.map((e) => e.to ?? e.at))
    expect(withEnd).toBeLessThanOrEqual(50)
    expect(withoutEnd).toBe(100)
    // The second step without it comes after the last step with it.
    expect(WITHOUT_EVENTS[1].at).toBeGreaterThan(withEnd)
  })

  it('no longer ships the English-only rasters on either landing', () => {
    for (const page of ['index.mdx', 'ja.mdx']) {
      const mdx = read('content', page)
      expect(mdx).not.toContain('readme-before-after.png')
      expect(mdx).not.toContain('readme-plug-in.png')
      expect(mdx).toMatch(/<LandingBeforeAfter( lang="ja")? \/>/)
      expect(mdx).toMatch(/<LandingPlugIn( lang="ja")? \/>/)
    }
  })
})

describe('one real bug (LandingStory)', () => {
  it('tells the same days, sizes and honest end in both languages, and says the screens are drawn', () => {
    for (const lang of LANGS) {
      const S = landingCopy(lang).LANDING_STORY
      const t = text(render(LandingStory, lang))
      expect(S.fixes.map((f) => f.lines)).toEqual([543, 147, 24])
      for (const f of S.fixes) expect(f.what).toContain(String(f.lines))
      expect(S.days.map((d) => d.day.match(/\d+/)?.[0])).toEqual(['1', '10', '18', '19'])
      for (const line of [S.quote, S.quoteBy, S.screensCaption, S.end, ...S.days.map((d) => d.text)]) expect(t).toContain(text(line))
      // No report id, pull request or app internals on the page.
      expect(t).not.toMatch(/#\d|\b[0-9a-f]{8}\b|safe-keyboard/)
    }
    expect(landingCopy('en').LANDING_STORY.end).toMatch(/Nobody has pressed/)
    expect(landingCopy('en').LANDING_STORY.quoteBy).toMatch(/My own test wrote it/)
  })
})

describe('what it takes (LandingPlugIn)', () => {
  it('marks Sentry and Slack as optional in words, in both languages', () => {
    for (const [lang, c] of [
      ['en', LANDING_PLUG_IN],
      ['ja', LANDING_PLUG_IN_JA],
    ] as const) {
      const html = render(LandingPlugIn, lang)
      expect(html.match(/data-optional="true"/g)).toHaveLength(2)
      expect(html.match(new RegExp(`landing-plug__optional">${c.optional}<`, 'g'))).toHaveLength(2)
      for (const node of [...c.inputs, ...c.outputs]) expect(text(html)).toContain(node.label)
      expect(text(html)).toContain(c.core.line)
    }
  })
})

describe('extra checks (LandingFeatures)', () => {
  it('shows a labelled example picture for each check, no cards', () => {
    for (const [lang, m] of [
      ['en', LANDING_FEATURE_MOCKS],
      ['ja', LANDING_FEATURE_MOCKS_JA],
    ] as const) {
      const html = render(LandingFeatures, lang)
      expect(html).not.toContain('landing-diagnosis-card')
      expect(html.match(/role="img"/g)).toHaveLength(3)
      for (const id of ['vulnerabilities', 'site-watch', 'first-user-test'] as const) {
        expect(html).toContain(`aria-label="${m[id].aria.replace(/"/g, '&quot;')}"`)
      }
      expect(html).toContain(`>${m.example}<`)
    }
  })
})

describe('who it is for (LandingAudience)', () => {
  it('is a typographic list with the three links, not cards', () => {
    for (const lang of LANGS) {
      const html = render(LandingAudience, lang)
      expect(html).not.toContain('landing-diagnosis-card')
      expect(html.match(/class="landing-audience__row"/g)).toHaveLength(3)
      expect(html.match(/href="\/who-its-for#/g)).toHaveLength(3)
    }
  })
})

describe('pricing bars (PricingStrip)', () => {
  const shown = LANDING_PRICING_STRIP.tierIds.map((id) => PRICING_TIERS.find((t) => t.id === id)!)

  it('reads its numbers from PRICING_TIERS', () => {
    expect(leadingNumber('1,000 / mo')).toBe(1000)
    expect(leadingNumber('3')).toBe(3)
    expect(leadingNumber('Unlimited')).toBeNull()
    expect(priceAmount('$29 / mo')).toBe('$29')
    expect(priceAmount('$0')).toBe('$0')
    expect(priceAmount('Free forever')).toBeNull()
    const bars = tierBars(shown)
    const maxD = Math.max(...shown.map((t) => leadingNumber(t.diagnoses) ?? 0))
    const maxA = Math.max(...shown.map((t) => leadingNumber(t.apps) ?? 0))
    shown.forEach((t, i) => {
      expect(bars[i].diagnoses).toBe(leadingNumber(t.diagnoses))
      expect(bars[i].diagnosesShare).toBeCloseTo((leadingNumber(t.diagnoses) ?? 0) / maxD)
      expect(bars[i].appsShare).toBeCloseTo((leadingNumber(t.apps) ?? 0) / maxA)
    })
    // The component carries no number of its own.
    const src = read('components', 'landing', 'PricingStrip.tsx').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(src).not.toMatch(/\b(300|1,?000|3,?000)\b/)
  })

  it('draws each bar at its share and marks Free as the place to start, in both languages', () => {
    const bars = tierBars(shown)
    for (const lang of LANGS) {
      // The plans themselves: the lead above them names Builder and Studio too.
      const page = render(PricingStrip, lang)
      const html = page.slice(page.indexOf('<ul'))
      for (const b of bars) {
        expect(html).toContain(`--share:${Math.max((b.diagnosesShare ?? 0) * 100, 2)}%`)
        expect(html).toContain(`--share:${Math.max((b.appsShare ?? 0) * 100, 2)}%`)
      }
      expect(html.match(/data-start="true"/g)).toHaveLength(1)
      expect(html.indexOf('data-start="true"')).toBeLessThan(html.indexOf(shown[1].name))
      for (const t of shown) expect(html).toContain(priceAmount(t.monthly) ?? t.monthly)
    }
  })
})

describe('hero and page chrome', () => {
  it('has no WebGL ink canvas or blob poster left', () => {
    expect(existsSync(join(DOCS, 'components', 'landing', 'InkMothCanvas.tsx'))).toBe(false)
    expect(read('components', 'landing', 'CinematicEditorialHero.tsx').replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/InkMothCanvas|landing-ink/)
    expect(read('app', 'globals.css')).not.toMatch(/landing-ink-(canvas|poster)/)
  })

  it('gives the install box its own full-width row, with one step open at a time at every width', () => {
    expect(read('components', 'landing', 'LandingInstall.tsx')).toMatch(/<div id="install" className="landing-install-row not-prose"[^>]*>\s*<p className="landing-install-lead">/)
    const box = read('components', 'landing', 'LandingInstallStrip.tsx')
    expect(box).toContain('useState(0)')
    expect(box).toContain('open={step === i}')
    expect(box).toContain('onClick={() => next(i + 1)}')
    expect(read('app', 'globals.css') + read('app', 'landing.css')).not.toMatch(/landing-install-box__steps[^{]*\{[^}]*grid-template-columns/)
  })

  it('shows the /ja note in the page palette, not a blue Nextra callout', () => {
    const ja = read('content', 'ja.mdx')
    expect(ja).not.toContain('<Callout')
    expect(ja).toContain('<aside className="landing-note">')
  })

  it('sets Japanese type on purpose: system stacks, no negative tracking, palt on headings', () => {
    const css = read('app', 'globals.css')
    const ja = css.slice(css.indexOf("[lang='ja'] {\n  --mushi-font-display"))
    expect(ja).toMatch(/--mushi-font-display: [^;]*'Yu Mincho'[^;]*'Noto Serif JP'/)
    expect(ja).toMatch(/--mushi-font-body: 'Hiragino Sans'[^;]*'Yu Gothic'[^;]*Meiryo[^;]*'Noto Sans JP'/)
    expect(ja).toContain("font-feature-settings: 'palt';")
    const jaRules = [...css.matchAll(/\[lang='ja'\][^{]*\{([^}]*)\}/g)].map((m) => m[1])
    expect(jaRules.length).toBeGreaterThan(3)
    for (const body of jaRules) expect(body).not.toMatch(/letter-spacing:\s*-/)
  })

  it('writes the product name in full in the new copy', () => {
    const all = JSON.stringify([
      LANDING_PROMISE,
      LANDING_BEFORE_AFTER,
      LANDING_PLUG_IN,
      LANDING_FEATURE_MOCKS,
      LANDING_PROMISE_JA,
      LANDING_BEFORE_AFTER_JA,
      LANDING_PLUG_IN_JA,
      LANDING_FEATURE_MOCKS_JA,
    ])
    expect(all.replace(/Mushi Mushi/g, '')).not.toMatch(/Mushi/)
  })
})
