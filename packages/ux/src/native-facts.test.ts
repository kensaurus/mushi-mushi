import { describe, expect, it } from 'vitest'
import { NOT_UPLOADED, nativeFacts, nodesToContent, parseMaestroHierarchy, parseUiautomator, pngSize, screenPath } from './native-facts.js'
import type { UxPageFacts } from './scorecard-rubric.js'

const DUMP = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" class="android.widget.FrameLayout" content-desc="" clickable="false" bounds="[0,0][1080,2400]">
  <node index="1" text="Welcome to Shop &amp; Go" class="android.widget.TextView" heading="true" clickable="false" bounds="[48,200][1032,320]" />
  <node index="2" text="Get started" class="android.widget.Button" clickable="true" bounds="[48,2000][1032,2140]" />
  <node index="3" text="" content-desc="Close" class="android.widget.ImageButton" clickable="true" bounds="[960,80][1040,160]" />
  <node index="4" text="Hidden" class="android.widget.TextView" clickable="false" bounds="[0,0][0,0]" />
</node></hierarchy>`

describe('parseUiautomator', () => {
  it('reads the text, labels, headings and tappable controls of a dump, decoding entities', () => {
    const nodes = parseUiautomator(DUMP)
    expect(nodes).toHaveLength(5)
    const c = nodesToContent(nodes)
    expect(c.text).toBe('Welcome to Shop & Go\nGet started\nClose')
    expect(c.controls).toEqual(['Get started', 'Close'])
    expect(c.headings).toEqual(['Welcome to Shop & Go'])
  })

  it('reads nothing from something that is not a dump', () => {
    expect(parseUiautomator('not xml at all')).toEqual([])
  })
})

describe('parseMaestroHierarchy', () => {
  it('walks the tree depth-first and reads text and accessibility labels', () => {
    const json = JSON.stringify({
      attributes: {},
      children: [
        { attributes: { text: 'Sign in', clickable: 'true' }, children: [] },
        { attributes: { accessibilityText: 'Email', class: 'android.widget.EditText' }, children: [{ attributes: { text: 'Forgot password?', clickable: true } }] },
      ],
    })
    const c = nodesToContent(parseMaestroHierarchy(json))
    expect(c.text).toBe('Sign in\nEmail\nForgot password?')
    expect(c.controls).toEqual(['Sign in', 'Forgot password?'])
    expect(parseMaestroHierarchy('{bad')).toEqual([])
  })
})

describe('pngSize', () => {
  it('reads the header of a PNG and refuses anything else', () => {
    const png = new Uint8Array(32)
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
    new DataView(png.buffer).setUint32(16, 1080)
    new DataView(png.buffer).setUint32(20, 2400)
    expect(pngSize(png)).toEqual({ width: 1080, height: 2400 })
    // A PNG re-encoded by a PowerShell redirect starts with a BOM, not the signature.
    expect(pngSize(new Uint8Array([0xef, 0xbb, 0xbf, ...png.slice(3)]))).toBeNull()
    expect(pngSize(new Uint8Array(4))).toBeNull()
  })
})

describe('nativeFacts', () => {
  it('keeps what the comparison of two captures reads: error words, link fingerprints, the second load, the commit', () => {
    const given = {
      key: '/__head__/x', path: '/x', label: 'x', text: 'Words on the page', controls: ['Save'], consoleErrors: 1,
      errorTexts: ['Failed to load the list'],
      links: [{ label: 'New year', to: 'ab12ab12ab12ab12' }],
      second: { title: 'x', headings: [], text: 'Words', controls: ['Save'], settleMs: 900, axe: null, overflowX: false, consoleErrors: 0, errorTexts: [] },
      commit: 'a'.repeat(40),
    }
    expect(nativeFacts({ folder: 'x', given: given as never })).toMatchObject({ errorTexts: given.errorTexts, links: given.links, second: given.second, commit: given.commit })
    expect(nativeFacts({ folder: 'x', given: { ...given, httpStatus: 404, stillLoading: true } as never })).toMatchObject({ httpStatus: 404, stillLoading: true })
    expect(nativeFacts({ folder: 'x', given: { httpStatus: 200, stillLoading: false } as never })).not.toHaveProperty('httpStatus')
    expect(nativeFacts({ folder: 'x', given: { commit: 'main' } as never })).not.toHaveProperty('commit')
    expect(nativeFacts({ folder: 'x' })).not.toHaveProperty('errorTexts')
  })

  it('keeps every fact a capture writes, but the ones left out by name', () => {
    // Required: a new fact in UxPageFacts does not compile here until somebody decides about it.
    const captured: Required<UxPageFacts> = {
      key: '/list', path: '/list', label: 'List', title: 'My list', breadcrumb: 'Home / List', headings: ['List'], text: 'Words on the page', controls: ['Save'],
      links: [{ label: 'New year', to: 'ab12ab12ab12ab12' }], earlyText: 'Loading', settleMs: 1200, axe: { critical: 0, serious: 1, rules: ['r'], targets: [{ rule: 'r', nodes: ['#a'] }] },
      overflowX: true, consoleErrors: 2, errorTexts: ['Failed to load the list'], cls: 0.1, viewport: { width: 1280, height: 800 },
      look: { textNodes: 9, smallText: 0.1, red: 0 }, noText: 'never_idle', publicPage: true, httpStatus: 404, stillLoading: true,
    }
    const kept = Object.fromEntries(Object.entries(captured).filter(([k]) => !(NOT_UPLOADED as readonly string[]).includes(k)))
    expect(nativeFacts({ folder: 'x', given: captured })).toEqual(kept)
  })

  it('sends no query of an address in an error, no address as a link, and keeps to the limits', () => {
    const f = nativeFacts({ folder: 'x', given: {
      errorTexts: ['GET https://api.example.com/list?token=secret-value failed', 'x'.repeat(900), ...Array.from({ length: 40 }, (_, i) => `error ${i}`)],
      links: [{ label: 'Open', to: 'https://example.com/?token=secret-value' }, ...Array.from({ length: 300 }, () => ({ label: 'w'.repeat(300), to: 'ab12ab12ab12ab12' }))],
    } })
    expect(JSON.stringify(f)).not.toContain('secret-value')
    expect(f.errorTexts).toHaveLength(20)
    expect(f.errorTexts![1]).toHaveLength(200)
    expect(f.links).toHaveLength(200)
    expect(f.links![0]!.label).toHaveLength(120)
    const second = { errorTexts: ['GET https://api.example.com/list?token=secret-value failed'], links: [{ label: 'Open', to: 'https://example.com/?token=secret-value' }] }
    expect(nativeFacts({ folder: 'x', given: { second } as never })).toMatchObject({ second: { errorTexts: ['GET https://api.example.com/list failed'], links: [] } })
    expect(nativeFacts({ folder: 'x', given: { second: { missing: 'time' } } as never })).toMatchObject({ second: { missing: 'time' } })
  })

  it('builds complete facts from a folder name, a dump and the screenshot size, in points', () => {
    const f = nativeFacts({ folder: 'Get_Started', nodes: parseUiautomator(DUMP), png: { width: 1080, height: 2400 }, scale: 2.625 })
    expect(f).toMatchObject({ key: '/get-started', path: '/get-started', label: 'Welcome to Shop & Go', settleMs: null, axe: null, consoleErrors: 0, viewport: { width: 411, height: 914 } })
    expect(f.controls).toEqual(['Get started', 'Close'])
  })

  it('keeps what the driver wrote in facts.json, and never guesses what it cannot measure', () => {
    const f = nativeFacts({ folder: 'x', given: { key: '/checkout?view=card', path: '/checkout?view=card', label: 'Checkout', text: 'Pay now', viewport: { width: 390, height: 844 } } })
    expect(f).toMatchObject({ key: '/checkout?view=card', label: 'Checkout', text: 'Pay now', viewport: { width: 390, height: 844 }, axe: null, settleMs: null })
    expect(nativeFacts({ folder: 'x' }).viewport).toEqual({ width: 390, height: 844 })
  })

  // 2026-12-05 hhtp: the capture says when a screen's words could not be read (the app never idles).
  it('keeps the no-text mark the capture wrote, and nothing else in its place', () => {
    expect(nativeFacts({ folder: 'x', given: { noText: 'never_idle' } }).noText).toBe('never_idle')
    expect(nativeFacts({ folder: 'x', given: { noText: 'other' as never } })).not.toHaveProperty('noText')
    expect(nativeFacts({ folder: 'x' })).not.toHaveProperty('noText')
  })

  it('names a screen by its folder', () => {
    expect(screenPath('Onboarding step 1')).toBe('/onboarding-step-1')
    expect(screenPath('***')).toBe('/screen')
  })
})

describe('a screen key', () => {
  it('is the path facts.json gives, not a bare screen name (ux_surfaces.path must start with /)', () => {
    expect(nativeFacts({ folder: '01-home', given: { key: '01-home', path: '/' } }).key).toBe('/')
    expect(nativeFacts({ folder: '01-home', given: { key: '01-home' } }).key).toBe('01-home')
  })
})

