/**
 * FILE: packages/server/supabase/functions/_shared/language-switch-links.ts
 * PURPOSE: Which links of a page are its language switch (report 8aa02534).
 *          On a site whose default language has no prefix, the toggle on
 *          /en/why leads to /why on purpose and says so with hreflang="ja".
 *          The audit rule `locale_link_drop` must not report it.
 *
 * The site audit worker calls this once per page while it still has the full
 * HTML, and keeps only the URLs. Its own file, so api and api-ext, which
 * import site-audit.ts, do not upload it.
 *
 * Pure: no Deno globals, no npm: specifiers, so vitest imports it directly.
 */

const TAG_NAME = /[a-z][a-z0-9-]*/iy
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/g
/** What these hold is not on the page: a link inside is no link. */
const NOT_RENDERED: ReadonlySet<string> = new Set(['script', 'style', 'template', 'noscript', 'textarea', 'title'])
const LANGUAGE_TAG = /^([a-z]{2,3})(?:-[a-z0-9]{1,8})*$/i

/** The named characters that occur in a URL or a language tag. Any other name stays as written. */
const NAMED: Readonly<Record<string, string>> = { amp: '&', sol: '/', quest: '?', equals: '=', num: '#', colon: ':', period: '.', percnt: '%', lowbar: '_', hyphen: '-', dash: '-' }

function decodeAttribute(value: string): string {
  return value
    .replace(/&(?:#x([0-9a-f]{1,6});?|#(\d{1,7});?|([a-z]{2,8});)/gi, (raw, hex?: string, dec?: string, name?: string) => {
      if (name) return NAMED[name] ?? raw
      const cp = hex ? parseInt(hex, 16) : Number(dec)
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : raw
    })
    .trim()
}

/** Where the tag whose attributes start at `from` ends. A quoted value may hold ">". -1: it never ends. */
function tagEnd(html: string, from: number): number {
  for (let i = from; i < html.length; i++) {
    const c = html[i]
    if (c === '>') return i
    if (c === '"' || c === "'") {
      i = html.indexOf(c, i + 1)
      if (i < 0) return -1
    }
  }
  return -1
}

/** The attribute text of every `<a>` on the page, in one pass: a broken page costs no more than a good one. */
function* anchorSources(html: string): Generator<string> {
  let at = 0
  while ((at = html.indexOf('<', at)) >= 0) {
    if (html.startsWith('<!--', at)) {
      at = html.indexOf('-->', at + 4)
      if (at < 0) return
      continue
    }
    TAG_NAME.lastIndex = at + 1
    const name = TAG_NAME.exec(html)?.[0].toLowerCase()
    if (!name) {
      at++
      continue
    }
    const from = at + 1 + name.length
    const end = tagEnd(html, from)
    if (end < 0) return
    if (name === 'a') yield html.slice(from, end)
    at = end + 1
    if (NOT_RENDERED.has(name)) {
      const close = new RegExp(`</${name}`, 'gi')
      close.lastIndex = at
      if (!close.test(html)) return
      at = close.lastIndex
    }
  }
}

/** Attribute names in lower case; the first of a repeated one counts, as in a browser. */
function attributesOf(source: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const m of source.matchAll(ATTRIBUTE)) {
    const name = m[1]!.toLowerCase()
    if (!out.has(name)) out.set(name, decodeAttribute(m[2] ?? m[3] ?? m[4] ?? ''))
  }
  return out
}

/**
 * The language a link says it leads to. `hreflang` states it. `lang` is the language of the link's own
 * text, so it counts only on a link marked rel="alternate".
 */
function targetLanguage(attributes: ReadonlyMap<string, string>): string | null {
  const stated = LANGUAGE_TAG.exec(attributes.get('hreflang') ?? '')?.[1]
  if (stated) return stated.toLowerCase()
  if (!(attributes.get('rel') ?? '').toLowerCase().split(/\s+/).includes('alternate')) return null
  return LANGUAGE_TAG.exec(attributes.get('lang') ?? '')?.[1]?.toLowerCase() ?? null
}

/**
 * Absolute URLs that `html` links to only as a switch to a language other than `locale`. A URL that a
 * plain link on the page uses too is left out: that link still loses the visitor's language.
 */
export function languageSwitchLinks(html: string, pageUrl: string, locale: string): string[] {
  const switches = new Set<string>()
  const plain = new Set<string>()
  for (const source of anchorSources(html)) {
    const attributes = attributesOf(source)
    const href = attributes.get('href')
    if (!href) continue
    let url: string
    try {
      url = new URL(href, pageUrl).href
    } catch {
      continue
    }
    const language = targetLanguage(attributes)
    ;(language && language !== locale ? switches : plain).add(url)
  }
  return [...switches].filter((url) => !plain.has(url))
}
