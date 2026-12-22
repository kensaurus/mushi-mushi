/**
 * FILE: site-audit.test.ts
 * PURPOSE: The site audit's deterministic rules (ADR 0040), on the pages the
 *          2026-10-23 sweep verified by hand: Japanese metadata and links on
 *          tsumagoi's /th pages, a Japanese panel on an English page, images
 *          without alt, dead links, and the bot walls that must not count.
 */
import { describe, expect, it } from 'vitest'
import { droppedLocaleLinks, pageFindings, pageHtmlForRules, URL_NAMED_REFS } from '../../supabase/functions/_shared/site-audit-locale.ts'
import {
  imagesWithoutAlt,
  isBrokenStatus,
  isDocumentUrl,
  leakedStrings,
  linkFindings,
  linkTargets,
  nextRunAfterCadenceChange,
  pathLocale,
  reportDrafts,
  wrongScript,
  type AuditPage,
} from '../../supabase/functions/_shared/site-audit.ts'

const page = (over: Partial<AuditPage>): AuditPage => ({
  url: 'https://tsumagoi.kensaur.us/',
  statusCode: 200,
  title: 'Tsumagoi Work&Camp',
  description: 'Camping and coworking in Tsumagoi.',
  language: 'ja',
  ogImage: null,
  html: '<html><body><img src="/a.jpg" alt="Camp"></body></html>',
  markdown: '',
  links: [],
  ...over,
})

describe('locale helpers', () => {
  it('reads the locale from the first path segments', () => {
    expect(pathLocale('https://tsumagoi.kensaur.us/th/events')).toBe('th')
    expect(pathLocale('https://kensaur.us/the-wanting-mind/zh/ch-4')).toBe('zh')
    expect(pathLocale('https://solo-boss.kensaur.us/en')).toBe('en')
    expect(pathLocale('https://tsumagoi.kensaur.us/events/pizza')).toBeNull()
  })

  it('flags text in the wrong script, not short strings or proper nouns', () => {
    expect(wrongScript('イベント｜群馬・嬬恋 標高1,444mの牧場で過ごす夜', 'th')).toBe('Japanese or Chinese, no Thai')
    expect(wrongScript('旅のプランをつくる — 日程と人数から、3つの泊まり方の料金を今すぐ', 'zh')).toBe('Japanese (kana)')
    expect(wrongScript('Nearby attractions & 現代湯治 — Kusatsu, Manza and Shima onsen', 'en')).toBeNull()
    expect(wrongScript('嬬恋', 'th')).toBeNull()
    expect(wrongScript('จองออนไลน์ — แคมป์·นอนในรถ·พาสเวิร์ก', 'th')).toBeNull()
  })

  it('lists kana strings that leaked into a localized body', () => {
    const md = '# ข้อกำหนด\n\n[泊まる](https://x/stay) | [旅のプラン](https://x/plan)\n\nจองที่พัก\n\n料金とキャンセル料は、ご予約時の表示が優先されます。'
    expect(leakedStrings(md, 'th')).toEqual(['泊まる | 旅のプラン', '料金とキャンセル料は、ご予約時の表示が優先されます。'])
    expect(leakedStrings(md, 'ja')).toEqual([])
  })
})

describe('pageFindings', () => {
  it('reports the /th/events page the sweep found: Japanese title and description, links without /th', () => {
    const th = page({
      url: 'https://tsumagoi.kensaur.us/th/events',
      language: 'th',
      title: 'イベント｜群馬・嬬恋 標高1,444mの牧場で過ごす夜',
      description: 'Tsumagoi Work&Campの公開イベント。群馬県嬬恋村・標高1,444mの牧場で、チケット1枚から参加できる夜',
      links: ['https://tsumagoi.kensaur.us/events/pizza-night-trial-2026-10-24', 'https://tsumagoi.kensaur.us/th/rules'],
    })
    const siblings = new Set(['https://tsumagoi.kensaur.us/th/events/pizza-night-trial-2026-10-24'])
    const rules = pageFindings(th, siblings).map((f) => f.rule)
    expect(rules).toEqual(['locale_metadata_mismatch', 'locale_metadata_mismatch', 'locale_link_drop'])
    expect(droppedLocaleLinks(th, 'th', siblings)).toEqual(['/events/pizza-night-trial-2026-10-24'])
  })

  const enWhy = (links: string[], html: string | null) => page({ url: 'https://kensaur.us/en/why', links, html })
  const enSiblings = new Set(['https://kensaur.us/en/why', 'https://kensaur.us/en/pricing'])

  // mushi-report: 8aa02534-8250-40c7-9560-48b9cdc1291d
  it('does not flag a language toggle from /en/why to /why', () => {
    // Relative and absolute hrefs, and an alternate lang fallback.
    expect(droppedLocaleLinks(enWhy(['https://kensaur.us/why'], '<a href="/why" hreflang="ja">日本語</a>'), 'en', enSiblings)).toEqual([])
    expect(droppedLocaleLinks(enWhy(['/why'], '<a hreflang="ja-JP" href="https://kensaur.us/why">日本語</a>'), 'en', enSiblings)).toEqual([])
    expect(droppedLocaleLinks(enWhy(['/why'], '<a href="/why" lang="ja" rel="alternate">日本語</a>'), 'en', enSiblings)).toEqual([])
  })

  it('gives a valid hreflang precedence over lang and does not infer a destination from lang alone', () => {
    expect(droppedLocaleLinks(enWhy(['/why'], '<a href="/why" hreflang="en" lang="ja" rel="alternate">日本語</a>'), 'en', enSiblings)).toEqual(['/why'])
    expect(droppedLocaleLinks(enWhy(['/why'], '<a href="/why" lang="ja">日本語</a>'), 'en', enSiblings)).toEqual(['/why'])
  })

  it('matches a character-reference href to the decoded crawl URL', () => {
    expect(droppedLocaleLinks(enWhy(['/why'], '<a href="&#47;why" hreflang="ja">日本語</a>'), 'en', enSiblings)).toEqual([])
    expect(droppedLocaleLinks(enWhy(['/why'], '<a href="&#x2F;why" hreflang="ja">日本語</a>'), 'en', enSiblings)).toEqual([])
    expect(droppedLocaleLinks(enWhy(['/why'], '<a href="&sol;why" hreflang="ja">日本語</a>'), 'en', enSiblings)).toEqual([])
    expect(droppedLocaleLinks(enWhy(['/why'], '<a href="&#47why" hreflang="ja">日本語</a>'), 'en', enSiblings)).toEqual([])
    expect(droppedLocaleLinks(enWhy(['/why'], '<a href="/why" hreflang="&#106;a">日本語</a>'), 'en', enSiblings)).toEqual([])
    const stored = pageHtmlForRules('<img alt="A > B" src="/c.jpg"><a href="&#47;why" hreflang="ja">日本語</a>', 'https://kensaur.us/en/why')
    expect(droppedLocaleLinks(enWhy(['/why'], stored), 'en', enSiblings)).toEqual([])
  })

  it.each(Object.entries(URL_NAMED_REFS))('reads &%s; in an href as the browser does', (name, char) => {
    const link = new URL(`/why${char}x`, 'https://kensaur.us/en/why').href
    const shown = (hreflang: string) => droppedLocaleLinks(enWhy([link], `<a href="/why&${name};x" hreflang="${hreflang}">y</a><a href="/other">z</a>`), 'en', new Set([link.replace('/why', '/en/why'), 'https://kensaur.us/en/why', 'https://kensaur.us/en/whyx']))
    expect(shown('ja')).toEqual([])
    expect(shown('en')).not.toEqual([])
  })

  it('an attribute that holds a comment does not hide the anchors after it', () => {
    const html = pageHtmlForRules('<a href="/a" hreflang="ja" title="<!--mushi-rule-images-->"></a><a href="/why" hreflang="ja"></a>', 'https://kensaur.us/en/why')
    expect(droppedLocaleLinks(enWhy(['/why'], html), 'en', enSiblings)).toEqual([])
  })

  it('still flags a plain link from /en/why to /pricing when /en/pricing exists', () => {
    expect(droppedLocaleLinks(enWhy(['/pricing'], '<a href="/pricing">Pricing</a>'), 'en', enSiblings)).toEqual(['/pricing'])
    expect(droppedLocaleLinks(enWhy(['https://kensaur.us/pricing'], '<a href="https://kensaur.us/pricing">Pricing</a>'), 'en', enSiblings)).toEqual(['/pricing'])
    expect(droppedLocaleLinks(enWhy(['/pricing'], '<a href="/pricing" hreflang="en">Pricing</a>'), 'en', enSiblings)).toEqual(['/pricing'])
    expect(droppedLocaleLinks(enWhy(['/pricing'], '<a href="/pricing" hreflang="en-GB">Pricing</a>'), 'en', enSiblings)).toEqual(['/pricing'])
    expect(droppedLocaleLinks(enWhy(['/why'], null), 'en', enSiblings)).toEqual(['/why'])
  })

  it('flags an ordinary anchor that shares a language toggle URL', () => {
    const html = '<img src="/a.jpg"><a href="/why" hreflang="ja"></a><a href="https://kensaur.us/why">Why</a><a href="/pricing">x</a>'
    const stored = pageHtmlForRules(html, 'https://kensaur.us/en/why')
    expect(stored).toBe('<a href="/why" hreflang="ja"><a href="https://kensaur.us/why"><img src="/a.jpg">')
    expect(droppedLocaleLinks(enWhy(['https://kensaur.us/why'], stored), 'en', enSiblings)).toEqual(['/why'])
  })

  it('reads unquoted attributes and ignores language text inside a quoted value', () => {
    expect(droppedLocaleLinks(enWhy(['/why'], '<a href=/why hreflang=ja>日本語</a>'), 'en', enSiblings)).toEqual([])
    expect(droppedLocaleLinks(enWhy(['/why'], '<a title="a>b" href=/why hreflang=ja>日本語</a>'), 'en', enSiblings)).toEqual([])
    const quoted = `<a href="/why" title="see lang='ja' docs">Why</a>`
    expect(droppedLocaleLinks(enWhy(['/why'], quoted), 'en', enSiblings)).toEqual(['/why'])
    expect(pageHtmlForRules(`<img src="/a.jpg">${quoted}`)).toBe('<img src="/a.jpg">')
    expect(pageHtmlForRules('<a title="a>b" href=/why hreflang=ja></a>')).toBe('<a title="a>b" href=/why hreflang=ja>')
    const inScript = `<script>var h = '<a href="/why" hreflang="ja"></a>'</script>`
    expect(droppedLocaleLinks(enWhy(['/why'], inScript), 'en', enSiblings)).toEqual(['/why'])
    expect(droppedLocaleLinks(enWhy(['/why'], '<!-- <a href="/why" hreflang="ja"></a> -->'), 'en', enSiblings)).toEqual(['/why'])
  })

  it('does not treat primary subtags that share two letters as one language', () => {
    const asSiblings = new Set(['https://example.com/as/why'])
    const astSiblings = new Set(['https://example.com/ast/why'])
    expect(droppedLocaleLinks(page({
      url: 'https://example.com/as/why',
      links: ['https://example.com/why'],
      html: '<a href="/why" hreflang="as">Assamese</a>',
    }), 'as', asSiblings)).toEqual(['/why'])
    // ast (Asturian) is not as (Assamese), in either direction.
    expect(droppedLocaleLinks(page({
      url: 'https://example.com/as/why',
      links: ['https://example.com/why'],
      html: '<a href="/why" hreflang="ast">Asturian</a>',
    }), 'as', asSiblings)).toEqual([])
    expect(droppedLocaleLinks(page({
      url: 'https://example.com/ast/why',
      links: ['/why'],
      html: '<a href="/why" hreflang="as">Assamese</a>',
    }), 'ast', astSiblings)).toEqual([])
  })

  it('keeps images and language anchors, and drops plain anchors, from the stored html', () => {
    expect(pageHtmlForRules('<img src="/a.jpg"><a href="/why" hreflang="ja"></a><a href="/pricing">x</a>')).toBe('<a href="/why" hreflang="ja"><img src="/a.jpg">')
  })

  it('reports missing metadata and images without alt, and skips sitemaps, error pages and unreadable renders', () => {
    const bare = page({ title: '', description: null, html: '<img src="/hero.png"><img src="/d.png" aria-hidden="true"><img src="/c.png" alt="">' })
    expect(pageFindings(bare, new Set())).toEqual([
      { rule: 'page_metadata_missing', page: bare.url, evidence: 'no title, meta description' },
      { rule: 'image_alt_missing', page: bare.url, evidence: '1 image(s): hero.png' },
    ])
    // No title, description or lang at all: Firecrawl did not read the page (2026-10-23, two docs pages).
    expect(pageFindings(page({ title: '', description: null, language: null }), new Set())).toEqual([])
    expect(pageFindings(page({ url: 'https://x.dev/sitemap.xml', title: '' }), new Set())).toEqual([])
    expect(pageFindings(page({ statusCode: 503, title: '' }), new Set())).toEqual([])
    expect(isDocumentUrl('https://talk.kensaur.us/notes/fight-starts.md')).toBe(false)
  })

  it('finds alt-less images only', () => {
    expect(imagesWithoutAlt('<img src="a/b/x.webp"><IMG ALT="y" src="z"><img role="presentation" src="p">')).toEqual(['x.webp'])
  })
})

describe('links and images', () => {
  const docs = page({
    url: 'https://kensaur.us/mushi-mushi/docs/admin/research',
    language: 'en',
    links: ['https://firecrawl.dev/privacy', 'https://www.facebook.com/profile.php?id=1', 'http://localhost:6464/', '#top', 'mailto:a@b.c'],
    ogImage: 'https://kensaur.us/mushi-mushi/testers/og-card.png',
    html: '<img src="data:image/png;base64,xx" alt="">',
  })

  it('tests http(s) targets once, without bot-walled hosts, localhost, data: or mailto:', () => {
    const t = linkTargets([docs])
    expect(t.map((x) => x.url)).toEqual(['https://firecrawl.dev/privacy', 'https://kensaur.us/mushi-mushi/testers/og-card.png'])
    expect(t[1].image).toBe(true)
  })

  it('counts only 404/410/5xx/unreachable as broken, and files internal, external and image findings', () => {
    expect([404, 410, 500, 503, -1].every(isBrokenStatus)).toBe(true)
    expect([200, 301, 401, 403, 405, 429].some(isBrokenStatus)).toBe(false)
    const findings = linkFindings(
      [
        { url: 'https://firecrawl.dev/privacy', pages: [docs.url], image: false, status: 404 },
        { url: 'https://kensaur.us/mushi-mushi/testers/og-card.png', pages: ['https://kensaur.us/mushi-mushi/testers/leaderboard'], image: true, status: 404 },
        { url: 'https://solo-boss.kensaur.us/docs/ai-document-generation', pages: ['https://solo-boss.kensaur.us/docs/document-templates'], image: false, status: 404 },
        { url: 'https://github.com/x/private', pages: [docs.url], image: false, status: 403 },
      ],
      new Set(['https://solo-boss.kensaur.us']),
    )
    expect(findings.map((f) => f.rule)).toEqual(['broken_external_link', 'broken_image', 'broken_internal_link'])
  })
})

describe('reportDrafts', () => {
  it('files one report per rule, with evidence rows, expected and done-when', () => {
    const drafts = reportDrafts(
      [
        { rule: 'locale_text_leak', page: 'https://t/th/a', evidence: '泊まる | 旅のプラン' },
        { rule: 'locale_text_leak', page: 'https://t/th/b', evidence: 'おんせん' },
        { rule: 'image_alt_missing', page: 'https://t/', evidence: '1 image(s): hero.png' },
      ],
      { appName: 'tsumagoi', baseUrl: 'https://t', checkedAt: '2026-10-23T03:00:00Z' },
    )
    expect(drafts.map((d) => [d.rule, d.pages, d.severity])).toEqual([
      ['locale_text_leak', 2, 'medium'],
      ['image_alt_missing', 1, 'low'],
    ])
    expect(drafts[0].title).toBe("Site audit: 2 pages with localized pages that show another locale's UI text")
    expect(drafts[0].description).toContain('- https://t/th/a — 泊まる | 旅のプラン')
    expect(drafts[0].description).toContain('Done when:')
  })
})

describe('a new cadence', () => {
  const now = new Date('2026-10-24T00:00:00Z')
  it('moves the next run to cadence days after the last one, never into the past', () => {
    const base = { lastRunAt: '2026-10-23T05:29:00Z', nextRunAt: '2026-10-26T05:29:00Z', now }
    expect(nextRunAfterCadenceChange({ ...base, cadenceDays: 1 })).toBe('2026-10-24T05:29:00.000Z')
    expect(nextRunAfterCadenceChange({ ...base, cadenceDays: 7 })).toBe('2026-10-30T05:29:00.000Z')
    expect(nextRunAfterCadenceChange({ ...base, lastRunAt: '2026-10-20T00:00:00Z', cadenceDays: 1 })).toBe(now.toISOString())
  })
  it('keeps the schedule of an audit that never ran', () => {
    expect(nextRunAfterCadenceChange({ lastRunAt: null, nextRunAt: '2026-10-25T00:00:00Z', cadenceDays: 1, now })).toBe('2026-10-25T00:00:00Z')
  })
})
