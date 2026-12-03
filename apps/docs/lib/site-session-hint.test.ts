/**
 * The header's signed-in state comes from the console's non-secret hint
 * cookie (`mushi_signed_in=1`, apps/admin/src/lib/signedInHint.ts). The <head>
 * script marks <html> before paint; globals.css then shows one header group.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  SIGNED_IN_ATTR,
  SIGNED_IN_HINT_SCRIPT,
  hasSignedInHint,
  syncSignedInAttr,
} from './site-session-hint'

const here = dirname(fileURLToPath(import.meta.url))

function fakeDoc(cookie: string) {
  const attrs = new Set<string>()
  const documentElement = {
    setAttribute: (k: string) => void attrs.add(k),
    toggleAttribute: (k: string, on: boolean) => {
      if (on) attrs.add(k)
      else attrs.delete(k)
      return on
    },
  }
  return { doc: { cookie, documentElement }, attrs }
}

/** Run the inline head script against a page with this cookie string. */
function headScript(cookie: string): boolean {
  const { doc, attrs } = fakeDoc(cookie)
  new Function('document', SIGNED_IN_HINT_SCRIPT)(doc)
  return attrs.has(SIGNED_IN_ATTR)
}

describe('signed-in hint', () => {
  it('reads only an exact mushi_signed_in=1', () => {
    expect(hasSignedInHint('mushi_signed_in=1')).toBe(true)
    expect(hasSignedInHint('_ga=GA1.1; mushi_signed_in=1; theme=dark')).toBe(true)
    expect(hasSignedInHint('')).toBe(false)
    expect(hasSignedInHint('mushi_signed_in=')).toBe(false)
    expect(hasSignedInHint('mushi_signed_in=0')).toBe(false)
    expect(hasSignedInHint('mushi_signed_in=10')).toBe(false)
    expect(hasSignedInHint('xmushi_signed_in=1')).toBe(false)
  })

  it('the head script marks <html> only when the hint is set', () => {
    expect(headScript('a=b; mushi_signed_in=1')).toBe(true)
    expect(headScript('a=b')).toBe(false)
    expect(headScript('mushi_signed_in=0')).toBe(false)
  })

  it('the head script never throws, even when cookies are blocked', () => {
    const doc = {
      get cookie(): string {
        throw new Error('SecurityError')
      },
      documentElement: { setAttribute: () => {} },
    }
    expect(() => new Function('document', SIGNED_IN_HINT_SCRIPT)(doc)).not.toThrow()
  })

  it('re-syncs both ways when the tab comes back', () => {
    const on = fakeDoc('mushi_signed_in=1')
    expect(syncSignedInAttr(on.doc as unknown as Document)).toBe(true)
    expect(on.attrs.has(SIGNED_IN_ATTR)).toBe(true)
    on.doc.cookie = ''
    expect(syncSignedInAttr(on.doc as unknown as Document)).toBe(false)
    expect(on.attrs.has(SIGNED_IN_ATTR)).toBe(false)
  })

  it('the layout runs the script in <head>, and the CSS toggles the groups from its attribute', () => {
    const layout = readFileSync(join(here, '..', 'app', 'layout.tsx'), 'utf8')
    expect(layout).toMatch(/<Head>[\s\S]*__html: SIGNED_IN_HINT_SCRIPT[\s\S]*<\/Head>/)
    const css = readFileSync(join(here, '..', 'app', 'globals.css'), 'utf8')
    expect(css).toContain(`html:not([${SIGNED_IN_ATTR}]) .mushi-auth-signed-in`)
    expect(css).toContain(`html[${SIGNED_IN_ATTR}] .mushi-auth-signed-out`)
  })
})
