/**
 * The site offers the free check only after the server says it is on (ADR 0150,
 * note of 2027-01-01). On 2027-01-01 the check had no working key, and the
 * first button a new visitor pressed answered "switched off right now".
 */
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement, type FunctionComponent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LANDING_CHECK, LANDING_HERO_SETUP, LANDING_INSTALL_LEAD } from './landing-copy'
import { landingCopy, type LandingLang } from './landing-copy-ja'
import { checkAvailable } from './production-check'

const DOCS = join(dirname(fileURLToPath(import.meta.url)), '..')

const answer = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }))
const YES = { ok: true, data: { available: true } }
const NO = { ok: true, data: { available: false } }

describe('checkAvailable: only a clear yes counts', () => {
  it('asks the route of the check itself', async () => {
    const f = answer(YES)
    expect(await checkAvailable(f as never)).toBe(true)
    expect(String((f.mock.calls as unknown[][])[0]![0])).toMatch(/\/v1\/public\/production-check$/)
  })

  it.each([
    ['a no', answer(NO)],
    ['a server too old to know the question', answer({ ok: false, error: { code: 'NOT_FOUND' } }, 404)],
    ['an error', answer({ ok: false }, 500)],
    ['a page that is not JSON', vi.fn(async () => new Response('<html>'))],
    ['a yes that is not a boolean', answer({ ok: true, data: { available: 'true' } })],
    ['no network', vi.fn(async () => { throw new TypeError('fetch failed') })],
  ])('%s is a no', async (_what, f) => {
    expect(await checkAvailable(f as never)).toBe(false)
  })
})

describe('the one answer of a page load', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('starts without one, asks once for the whole page, and tells everyone a yes', async () => {
    const f = answer(YES)
    vi.stubGlobal('fetch', f)
    const { checkStore } = await import('./check-offer')
    const heard = vi.fn()
    checkStore.subscribe(heard)
    expect(checkStore.now()).toBe('asking')
    checkStore.ask()
    checkStore.ask()
    await vi.advanceTimersByTimeAsync(10)
    expect(checkStore.now()).toBe('on')
    expect(f).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(checkStore.now()).toBe('on')
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('without an answer in three seconds it is off, and a late yes does not change the page', async () => {
    let arrive: (r: Response) => void = () => {}
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((res) => { arrive = res })))
    const { checkStore } = await import('./check-offer')
    checkStore.ask()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(checkStore.now()).toBe('off')
    arrive(new Response(JSON.stringify(YES)))
    await vi.advanceTimersByTimeAsync(10)
    expect(checkStore.now()).toBe('off')
  })

  it('a check the server refuses after its yes turns it off', async () => {
    vi.stubGlobal('fetch', answer(YES))
    const { checkStore, checkWentOff } = await import('./check-offer')
    checkStore.ask()
    await vi.advanceTimersByTimeAsync(10)
    checkWentOff()
    expect(checkStore.now()).toBe('off')
  })
})

describe('what a visitor sees', () => {
  const html = async (state: 'asking' | 'on' | 'off', file: string, name: string, props: object = {}) => {
    vi.resetModules()
    vi.doMock('./check-offer', async (original) => ({
      ...(await original<object>()),
      useCheckState: () => state,
    }))
    const mod = (await import(/* @vite-ignore */ file)) as Record<string, FunctionComponent<object>>
    return renderToStaticMarkup(createElement(mod[name]!, props))
  }
  const hero = (state: 'asking' | 'on' | 'off', lang: LandingLang) =>
    html(state, '../components/landing/CinematicEditorialHero', 'CinematicEditorialHero', { title: 't', lang })
  afterEach(() => {
    vi.doUnmock('./check-offer')
  })

  it.each(['en', 'ja'] as const)('hero (%s): the setup button until a yes, then the check, never both', async (lang) => {
    const copy = landingCopy(lang)
    for (const state of ['asking', 'off'] as const) {
      const off = await hero(state, lang)
      expect(off).toMatch(new RegExp(`<a href="#install"[^>]*>${copy.LANDING_INSTALL_LEAD}</a>`))
      expect(off).toContain(copy.LANDING_HERO_SETUP.note)
      expect(off).not.toContain('<form')
      expect(off).not.toContain(copy.LANDING_CHECK.button)
    }
    const on = await hero('on', lang)
    expect(on).toContain(copy.LANDING_CHECK.button)
    expect(on).not.toContain('href="#install"')
  })

  it('the hero button leads to a box that is on the page', () => {
    expect(readFileSync(join(DOCS, 'components/landing/LandingInstall.tsx'), 'utf8')).toContain('<div id="install"')
    expect(LANDING_INSTALL_LEAD).toBe('Add the report button to your app')
    expect(LANDING_HERO_SETUP.id).not.toBe(LANDING_CHECK.id)
  })

  it('the menu button changes with the answer', async () => {
    const on = await html('on', '../components/NavbarAuthChrome', 'NavbarAuthChrome')
    expect(on).toContain('href="/check"')
    expect(on).toContain('>Free check</a>')
    expect(on).not.toContain('Setup guide')
  })

  it('/check opened while the check is off says it is paused and leads to the setup, in both languages', async () => {
    const page = await html('off', '../app/check/CheckClient', 'Paused')
    expect(page).toContain('The free check is paused right now')
    expect(page).toContain('無料チェックは、いま休止中です')
    // What the check does, for somebody who came by a friend's link.
    expect(page).toContain('opens your live site like a first visitor')
    expect(page).toContain('開けないページや切れたリンクを見つける')
    expect(page).toContain('href="/#install"')
    expect(page).toContain('href="/ja#install"')
    expect(page).not.toContain('<form')
  })

  it('every page that links the check does it inside <CheckOffer>', () => {
    const pages = readdirSync(join(DOCS, 'content'), { recursive: true }).map(String).filter((p) => p.endsWith('.mdx'))
    // About a report that already exists: its link works while the check is off.
    const aboutOldReports = ['admin/onboarding.mdx']
    const loose = pages.filter((p) => {
      const src = readFileSync(join(DOCS, 'content', p), 'utf8').replace(/<CheckOffer>[\s\S]*?<\/CheckOffer>/g, '')
      return /\]\(\/check[?)]/.test(src)
    })
    expect(loose.map((p) => p.replace(/\\/g, '/'))).toEqual(aboutOldReports)
  })
})
