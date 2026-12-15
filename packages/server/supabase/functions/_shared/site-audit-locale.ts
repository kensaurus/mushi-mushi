/**
 * FILE: packages/server/supabase/functions/_shared/site-audit-locale.ts
 * PURPOSE: The locale-link rule and the HTML scan it reads. Kept out of
 *          site-audit.ts because the admin API imports that file, and this
 *          scan would push api-ext over the deploy size budget.
 *
 * Pure: no Deno globals, no npm: specifiers, so vitest imports it directly.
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
        value = html.slice(v0, i)
        i++
      } else if (q !== '>') {
        const v0 = i
        while (i < html.length && !isWs(html[i]) && html[i] !== '>') i++
        value = html.slice(v0, i)
      }
    }
    if (name && !attrs.has(name)) attrs.set(name, value)
    if (html[i] === '>') return { attrs, end: i + 1 }
  }
  return null
}

/** `<a>` opening tags. Comments, and the text of script, style and textarea, are not markup. */
function parseAnchors(html: string): ParsedAnchor[] {
  const out: ParsedAnchor[] = []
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
    if (!closing && isAnchorAt(html, lt)) out.push({ raw: html.slice(lt, scanned.end), attrs: scanned.attrs })
    i = scanned.end
  }
  return out
}

function anchorHref(attrs: Map<string, string>): string | null {
  const href = attrs.get('href')?.replace(/&amp;/gi, '&').trim()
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

/** True when hreflang or lang names a primary language other than the page's. `ast` is not `as`. */
function anchorSwitchesLanguage(attrs: Map<string, string>, locale: string): boolean {
  const pageLang = languageSubtag(locale)
  if (!pageLang) return false
  for (const name of ['hreflang', 'lang']) {
    const lang = languageSubtag(attrs.get(name) ?? '')
    if (lang && lang !== pageLang) return true
  }
  return false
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
 * document, so this is the `<img>` tags plus the `<a>` tags the locale-link
 * rule needs: each language switch, and an ordinary `<a>` to the same URL
 * (a switch must not hide it). `pageUrl` resolves relative hrefs against the
 * page. Without a locale in that URL, only anchors that name a language are kept.
 */
export function pageHtmlForRules(html: string, pageUrl?: string): string {
  const imgs = html.match(/<img\b[^>]*>/gi) ?? []
  const anchors = parseAnchors(html)
  const locale = pageUrl ? pathLocale(pageUrl) : null
  const kept =
    !locale || !pageUrl
      ? anchors.filter((a) => hasLanguageAttr(a.attrs))
      : anchorsToKeep(anchors, pageUrl, locale)
  return `${imgs.join('')}${kept.map((a) => a.raw).join('')}`
}

/**
 * Links on a `/th/…` page that point at the same site's page without the
 * locale when the localized page exists in the crawl (`siblings`).
 * An `<a>` whose hreflang or lang names another language is a language
 * toggle (Japanese at `/why`, English at `/en/why`), not a dropped prefix.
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
