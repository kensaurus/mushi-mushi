// SPDX-License-Identifier: MIT
/**
 * The address behind each link's words (ADR 0152), so a new label on the same address reads as
 * "renamed" and not as "gone". Read in the page by FACTS_SCRIPT, kept as fingerprints.
 */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { parseCaptureRequest } from './capture-request.js'
import { linkTargets } from './link-targets.js'
import { FACTS_SCRIPT } from './scorecard.js'

/** As much of a page as FACTS_SCRIPT reads for its controls. */
function readInPage(els: Array<{ text: string; href?: string; url?: string }>): { controls: string[]; linkAddresses: Array<[string, string]> } {
  const nodes = els.map((e) => ({
    innerText: e.text,
    href: e.url,
    getBoundingClientRect: () => ({ width: 10, height: 10 }),
    getAttribute: (n: string) => (n === 'href' ? (e.href ?? null) : null),
  }))
  const main = { innerText: '', querySelectorAll: (q: string) => (q.startsWith('button') ? nodes : []), contains: () => true }
  const g = globalThis as Record<string, unknown>
  const saved = { document: g.document, getComputedStyle: g.getComputedStyle, NodeFilter: g.NodeFilter, location: g.location }
  Object.assign(g, {
    NodeFilter: { SHOW_TEXT: 4 },
    location: { origin: 'http://127.0.0.1:4100' },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
    document: {
      title: 't',
      querySelector: (q: string) => (q.startsWith('main') ? main : null),
      querySelectorAll: () => [],
      documentElement: { scrollWidth: 100, clientWidth: 100 },
      createTreeWalker: () => ({ currentNode: null, nextNode: () => false }),
    },
  })
  try {
    return (0, eval)(FACTS_SCRIPT) as { controls: string[]; linkAddresses: Array<[string, string]> }
  } finally {
    Object.assign(g, saved)
  }
}

describe('the links a page shows', () => {
  it('come with their address: the same one on two ports, and none for a button or a placeholder', () => {
    const { controls, linkAddresses, ...rest } = readInPage([
      { text: 'Guide', href: '/guide?tab=a#top', url: 'http://127.0.0.1:4100/guide?tab=a#top' },
      { text: 'Docs', href: 'https://docs.example.com/x', url: 'https://docs.example.com/x' },
      { text: 'Save' },
      { text: 'Menu', href: '#', url: 'http://127.0.0.1:4100/#' },
      { text: 'Write to us', href: 'mailto:a@example.com', url: 'mailto:a@example.com' },
    ])
    expect(controls).toEqual(['Guide', 'Docs', 'Save', 'Menu', 'Write to us'])
    // `links` is the stored name and holds fingerprints only: what the page returns never uses it.
    expect(rest).not.toHaveProperty('links')
    expect(linkAddresses).toEqual([
      ['Guide', '/guide?tab=a#top'],
      ['Docs', 'https://docs.example.com/x'],
      ['Save', ''],
      ['Menu', ''],
      ['Write to us', ''],
    ])
  })
})

describe('linkTargets', () => {
  const KEY = 'k'.repeat(32)

  it('keeps a keyed fingerprint, never the address: it can carry a token', () => {
    const [link] = linkTargets([['Join', '/invite/secret-token-123']], KEY)
    expect(link).toEqual({ label: 'Join', to: expect.stringMatching(/^[0-9a-f]{16}$/) })
    expect(linkTargets([['Join now', '/invite/secret-token-123']], KEY)[0]!.to).toBe(link!.to)
    expect(linkTargets([['Join', '/invite/other']], KEY)[0]!.to).not.toBe(link!.to)
  })

  it('cannot be looked up from a guessed address: another key gives another fingerprint', () => {
    const [mine] = linkTargets([['Prices', '/pricing']], KEY)
    expect(linkTargets([['Prices', '/pricing']], 'x'.repeat(32))[0]!.to).not.toBe(mine!.to)
    expect(createHash('sha256').update('/pricing').digest('hex').slice(0, 16)).not.toBe(mine!.to)
  })

  it('leaves out words a button shows too, and says each link once', () => {
    expect(linkTargets([['Open', '/a'], ['Open', '/b'], ['Open', '/a'], ['Edit', '/c'], ['Edit', '']], KEY).map((l) => l.label)).toEqual(['Open', 'Open'])
    expect(linkTargets(undefined, KEY)).toEqual([])
  })
})

describe('the key of a capture', () => {
  const base = { url: 'http://127.0.0.1:4100/', viewport: { width: 1440, height: 900 }, pages: [{ path: '/' }] }

  it('comes with the request, or the capture has none', () => {
    expect(parseCaptureRequest({ ...base, linkKey: 'a'.repeat(64) }).linkKey).toBe('a'.repeat(64))
    expect(parseCaptureRequest(base).linkKey).toBeNull()
    expect(() => parseCaptureRequest({ ...base, linkKey: 'short' })).toThrow(/linkKey/)
  })
})
