/**
 * FILE: packages/server/supabase/functions/_shared/site-audit-locale.ts
 * PURPOSE: Detect locale-link audit findings while retaining only the HTML
 *          needed by locale and image rules.
 *
 * OVERVIEW:
 * - Parses anchor and image start tags without treating quoted `>` as markup.
 * - Distinguishes language switches from ordinary locale-dropping links.
 * - Builds page-level metadata, locale, and image findings.
 *
 * DEPENDENCIES:
 * - site-audit.ts supplies shared page types and deterministic rule helpers.
 * - URL provides standards-based relative-link resolution.
 *
 * USAGE:
 * - The site-audit worker stores pageHtmlForRules output and passes it to
 *   pageFindings after a Firecrawl batch completes.
 * - Unit tests import the pure helpers directly.
 *
 * TECHNICAL DETAILS:
 * - Attribute values use HTML character-reference decoding before href resolution.
 * - Valid hreflang values describe destinations and take precedence over lang.
 *
 * NOTES:
 * - This module stays separate from site-audit.ts to keep api-ext within its
 *   deployment upload budget.
 * - It has no Deno globals or npm: specifiers.
 */

import {
  imagesWithoutAlt,
  isDocumentUrl,
  isUnreadableRender,
  leakedStrings,
  pathLocale,
  wrongScript,
  type AuditPage,
  type PageFinding,
} from './site-audit.ts'

export function pageFindings(page: AuditPage, siblings: ReadonlySet<string>): PageFinding[] {
  if (!isDocumentUrl(page.url) || (page.statusCode != null && page.statusCode >= 400) || isUnreadableRender(page)) return []
  const out: PageFinding[] = []
  const missing = [!page.title?.trim() && 'title', !page.description?.trim() && 'meta description', !page.language?.trim() && 'html lang'].filter(Boolean)
  if (missing.length) out.push({ rule: 'page_metadata_missing', page: page.url, evidence: `no ${missing.join(', ')}` })

  const locale = pathLocale(page.url)
  if (locale) {
    for (const [field, text] of [['title', page.title], ['description', page.description]] as const) {
      const wrong = text ? wrongScript(text, locale) : null
      if (wrong) out.push({ rule: 'locale_metadata_mismatch', page: page.url, evidence: `${field} reads as ${wrong}: "${text!.slice(0, 70)}"` })
    }
    const leaked = leakedStrings(page.markdown ?? '', locale)
    if (leaked.length) out.push({ rule: 'locale_text_leak', page: page.url, evidence: leaked.join(' | ') })
    const dropped = droppedLocaleLinks(page, locale, siblings)
    if (dropped.length) out.push({ rule: 'locale_link_drop', page: page.url, evidence: dropped.slice(0, 3).join(', ') })
  }
  const noAlt = imagesWithoutAlt(page.html ?? '')
  if (noAlt.length) out.push({ rule: 'image_alt_missing', page: page.url, evidence: `${noAlt.length} image(s): ${noAlt.slice(0, 3).join(', ')}` })
  return out
}

/** Primary language subtag, lowercased: `ja` from `ja-JP`, `ast` from `ast-ES`. `x-default` names none. */
function languageSubtag(value: string): string | null {
  return value.trim().toLowerCase().match(/^([a-z]{2,3})(?:-[a-z0-9]{2,8})*$/)?.[1] ?? null
}

/** origin + path + search, so `/why` and `https://host/why` are one target. */
function linkKey(u: URL): string {
  const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : u.pathname
  return `${u.origin}${path}${u.search}`
}

interface ParsedAnchor {
  raw: string
  attrs: Map<string, string>
}

interface ParsedRuleMarkup {
  anchors: ParsedAnchor[]
  images: string[]
}

/** script, style and textarea hold text, not markup a visitor can click. */
const RAWTEXT_TAGS = new Set(['script', 'style', 'textarea'])

function isWs(c: string | undefined): boolean {
  return c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '\f'
}

function isTagAt(html: string, i: number): boolean {
  const c = html[i + 1]
  return c !== undefined && /[A-Za-z/!]/.test(c)
}

function isAnchorAt(html: string, i: number): boolean {
  const c = html[i + 1]
  if (c !== 'a' && c !== 'A') return false
  const n = html[i + 2]
  return n === undefined || n === '>' || n === '/' || isWs(n)
}

function elementName(html: string, i: number): string {
  let j = i + 1
  if (html[j] === '/') j++
  const start = j
  while (j < html.length && /[A-Za-z0-9:-]/.test(html[j])) j++
  return html.slice(start, j).toLowerCase()
}

/** Index just after the end tag, or -1 when it is absent. */
function rawTextEnd(lower: string, html: string, from: number, name: string): number {
  const needle = `</${name}`
  let j = from
  while (j < html.length) {
    const at = lower.indexOf(needle, j)
    if (at < 0) return -1
    const after = html[at + needle.length]
    if (after === '>' || after === '/' || isWs(after)) {
      const gt = html.indexOf('>', at)
      return gt < 0 ? -1 : gt + 1
    }
    j = at + needle.length
  }
  return -1
}

/**
 * One start tag. Quoted values are opaque, so `>` and `lang=` inside them
 * are text. Unquoted values (`href=/why`, `hreflang=ja`) end at whitespace.
 * Null when the tag never closes.
 */
function scanStartTag(html: string, start: number): { attrs: Map<string, string>; end: number } | null {
  let i = start + 1
  if (html[i] === '/') i++
  while (i < html.length && /[A-Za-z0-9:-]/.test(html[i])) i++
  const attrs = new Map<string, string>()
  while (i < html.length) {
    while (i < html.length && isWs(html[i])) i++
    if (i >= html.length) return null
    if (html[i] === '>') return { attrs, end: i + 1 }
    if (html[i] === '/') {
      i++
      while (i < html.length && isWs(html[i])) i++
      if (i >= html.length) return null
      if (html[i] === '>') return { attrs, end: i + 1 }
      continue
    }
    const nameStart = i
    while (i < html.length && !isWs(html[i]) && html[i] !== '=' && html[i] !== '>' && html[i] !== '/') i++
    const name = html.slice(nameStart, i).toLowerCase()
    while (i < html.length && isWs(html[i])) i++
    if (i >= html.length) return null
    let value = ''
    if (html[i] === '=') {
      i++
      while (i < html.length && isWs(html[i])) i++
      if (i >= html.length) return null
      const q = html[i]
      if (q === '"' || q === "'") {
        i++
        const v0 = i
        while (i < html.length && html[i] !== q) i++
        if (i >= html.length) return null
        value = decodeHtmlAttribute(html.slice(v0, i))
        i++
      } else if (q !== '>') {
        const v0 = i
        while (i < html.length && !isWs(html[i]) && html[i] !== '>') i++
        value = decodeHtmlAttribute(html.slice(v0, i))
      }
    }
    if (name && !attrs.has(name)) attrs.set(name, value)
    if (html[i] === '>') return { attrs, end: i + 1 }
  }
  return null
}

/** Rule-relevant opening tags. Comments and raw-text element contents are not markup. */
function parseRuleMarkup(html: string): ParsedRuleMarkup {
  const anchors: ParsedAnchor[] = []
  const images: string[] = []
  const lower = html.toLowerCase()
  let i = 0
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt < 0) break
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4)
      i = end < 0 ? html.length : end + 3
      continue
    }
    if (!isTagAt(html, lt)) {
      i = lt + 1
      continue
    }
    const scanned = scanStartTag(html, lt)
    if (!scanned) break
    const name = elementName(html, lt)
    const closing = html[lt + 1] === '/'
    if (!closing && RAWTEXT_TAGS.has(name)) {
      const end = rawTextEnd(lower, html, scanned.end, name)
      i = end < 0 ? scanned.end : end
      continue
    }
    if (!closing && isAnchorAt(html, lt)) anchors.push({ raw: html.slice(lt, scanned.end), attrs: scanned.attrs })
    if (!closing && name === 'img') images.push(html.slice(lt, scanned.end))
    i = scanned.end
  }
  return { anchors, images }
}

function parseAnchors(html: string): ParsedAnchor[] {
  return parseRuleMarkup(html).anchors
}

/**
 * The named references a URL or a language tag can be written with. Any other
 * name stays as text: such a link then matches nothing and is still reported.
 */
export const URL_NAMED_REFS: Readonly<Record<string, string>> = {
  amp: '&', sol: '/', colon: ':', period: '.', quest: '?', equals: '=', num: '#', percnt: '%', lowbar: '_', plus: '+', comma: ',', semi: ';', commat: '@', Tab: '\t', NewLine: '\n',
}

function isAsciiAlnum(c: string | undefined): boolean {
  return c !== undefined && /[A-Za-z0-9]/.test(c)
}

function codePointOrNull(code: number): string | null {
  if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return null
  if (code >= 0xd800 && code <= 0xdfff) return null
  return String.fromCodePoint(code)
}

function readNumericReference(value: string, amp: number): { value: string; end: number } | null {
  let i = amp + 2
  const hex = value[i] === 'x' || value[i] === 'X'
  if (hex) i++
  const start = i
  const digit = hex ? /[0-9A-Fa-f]/ : /[0-9]/
  while (i < value.length && digit.test(value[i])) i++
  if (i === start) return null
  const decoded = codePointOrNull(parseInt(value.slice(start, i), hex ? 16 : 10))
  if (!decoded) return null
  if (value[i] === ';') i++
  return { value: decoded, end: i }
}

function readNamedReference(value: string, amp: number): { value: string; end: number } | null {
  const name = /^[A-Za-z]+/.exec(value.slice(amp + 1, amp + 12))?.[0] ?? ''
  const decoded = Object.hasOwn(URL_NAMED_REFS, name) ? URL_NAMED_REFS[name] : undefined
  if (decoded === undefined) return null
  const after = amp + 1 + name.length
  if (value[after] === ';') return { value: decoded, end: after + 1 }
  // Only `&amp` may drop its semicolon, and never before `=` or a letter or digit (`?a=1&amp=2`).
  return name === 'amp' && value[after] !== '=' && !isAsciiAlnum(value[after]) ? { value: decoded, end: after } : null
}

function readCharacterReference(value: string, amp: number): { value: string; end: number } | null {
  const next = value[amp + 1]
  if (next === '#') return readNumericReference(value, amp)
  if (next && /[A-Za-z]/.test(next)) return readNamedReference(value, amp)
  return null
}

/** Decode HTML character references in an attribute value, including named refs and omitted semicolons. */
function decodeHtmlAttribute(value: string): string {
  let out = ''
  let i = 0
  while (i < value.length) {
    const amp = value.indexOf('&', i)
    if (amp < 0) {
      out += value.slice(i)
      break
    }
    out += value.slice(i, amp)
    const decoded = readCharacterReference(value, amp)
    if (!decoded) {
      out += '&'
      i = amp + 1
      continue
    }
    out += decoded.value
    i = decoded.end
  }
  return out
}

function anchorHref(attrs: Map<string, string>): string | null {
  const href = (attrs.get('href') ?? '').trim()
  return href ? href : null
}

function anchorLinkKey(attrs: Map<string, string>, pageUrl: string): string | null {
  const href = anchorHref(attrs)
  if (!href) return null
  try {
    return linkKey(new URL(href, pageUrl))
  } catch {
    return null
  }
}

/**
 * True when an anchor identifies a destination in another language.
 * A valid hreflang is authoritative. `lang` describes the anchor text, so it
 * is only a destination fallback when `rel=alternate` supplies that signal.
 */
function anchorSwitchesLanguage(attrs: Map<string, string>, locale: string): boolean {
  const pageLang = languageSubtag(locale)
  if (!pageLang) return false
  const hrefLang = languageSubtag(attrs.get('hreflang') ?? '')
  if (hrefLang) return hrefLang !== pageLang
  const textLang = languageSubtag(attrs.get('lang') ?? '')
  const rel = (attrs.get('rel') ?? '').toLowerCase().split(/\s+/)
  return textLang != null && textLang !== pageLang && rel.includes('alternate')
}

function hasLanguageAttr(attrs: Map<string, string>): boolean {
  return attrs.has('hreflang') || attrs.has('lang')
}

/**
 * Resolved hrefs split by whether the anchor switches language. One marked
 * switch does not cover an ordinary anchor to the same URL.
 */
function anchorTargets(html: string, pageUrl: string, locale: string): { switches: Set<string>; ordinary: Set<string> } {
  const switches = new Set<string>()
  const ordinary = new Set<string>()
  for (const a of parseAnchors(html)) {
    const key = anchorLinkKey(a.attrs, pageUrl)
    if (!key) continue
    if (anchorSwitchesLanguage(a.attrs, locale)) switches.add(key)
    else ordinary.add(key)
  }
  return { switches, ordinary }
}

function anchorsToKeep(anchors: ParsedAnchor[], pageUrl: string, locale: string): ParsedAnchor[] {
  const switchKeys = new Set<string>()
  for (const a of anchors) {
    if (!anchorSwitchesLanguage(a.attrs, locale)) continue
    const key = anchorLinkKey(a.attrs, pageUrl)
    if (key) switchKeys.add(key)
  }
  return anchors.filter((a) => {
    if (anchorSwitchesLanguage(a.attrs, locale)) return true
    const key = anchorLinkKey(a.attrs, pageUrl)
    return key != null && switchKeys.has(key)
  })
}

/**
 * The slice of a render the rules read. A 200-page batch cannot keep every
 * document, so this stores the `<a>` tags the locale-link rule needs, then the
 * `<img>` tags the alt rule needs. `pageUrl` resolves relative
 * hrefs against the page. Without a locale in that URL, only anchors that
 * name a language are kept.
 */
export function pageHtmlForRules(html: string, pageUrl?: string): string {
  const parsed = parseRuleMarkup(html)
  const locale = pageUrl ? pathLocale(pageUrl) : null
  const kept = !locale || !pageUrl ? parsed.anchors.filter((a) => hasLanguageAttr(a.attrs)) : anchorsToKeep(parsed.anchors, pageUrl, locale)
  const anchorHtml = kept.map((a) => a.raw).join('')
  return `${anchorHtml}${parsed.images.join('')}`
}

/**
 * Links on a `/th/…` page that point at the same site's page without the
 * locale when the localized page exists in the crawl (`siblings`).
 * An `<a>` whose hreflang names another language, or whose lang is paired
 * with rel=alternate, is a language toggle rather than a dropped prefix.
 * The toggle hides that URL only when no ordinary `<a>` points at it too.
 * With no html, every such link is still flagged.
 */
export function droppedLocaleLinks(page: AuditPage, locale: string, siblings: ReadonlySet<string>): string[] {
  let origin: string
  let localePrefix: string
  try {
    const u = new URL(page.url)
    origin = u.origin
    const segs = u.pathname.split('/')
    const i = segs.findIndex((s) => s.toLowerCase().startsWith(locale))
    localePrefix = segs.slice(0, i).join('/')
  } catch {
    return []
  }
  const targets = page.html ? anchorTargets(page.html, page.url, locale) : null
  const out = new Set<string>()
  for (const link of page.links) {
    let u: URL
    try {
      u = new URL(link, page.url)
    } catch {
      continue
    }
    if (u.origin !== origin || pathLocale(u.href)) continue
    const key = linkKey(u)
    if (targets && targets.switches.has(key) && !targets.ordinary.has(key)) continue
    const rest = u.pathname.startsWith(localePrefix) ? u.pathname.slice(localePrefix.length) : null
    if (rest == null || rest === '' || rest === '/') continue
    const localized = `${origin}${localePrefix}/${locale}${rest}`.replace(/\/$/, '')
    if (siblings.has(localized)) out.add(u.pathname)
  }
  return [...out]
}
