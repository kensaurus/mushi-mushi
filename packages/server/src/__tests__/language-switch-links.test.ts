/**
 * FILE: language-switch-links.test.ts
 * PURPOSE: Which anchors count as a page's language switch (report 8aa02534):
 *          what the site audit must not report as a link that lost its locale.
 */
import { describe, expect, it } from 'vitest'
import { languageSwitchLinks } from '../../supabase/functions/_shared/language-switch-links.ts'

const PAGE = 'https://saw.dev/en/why'
const found = (html: string) => languageSwitchLinks(html, PAGE, 'en')
const WHY = ['https://saw.dev/why']

describe('languageSwitchLinks', () => {
  it('reads a toggle with a relative or an absolute address', () => {
    expect(found('<a href="/why" hreflang="ja" lang="ja">日本語</a>')).toEqual(WHY)
    expect(found("<A HREFLANG='ja-JP' class=x HREF='https://saw.dev/why'>日本語</A>")).toEqual(WHY)
    expect(found('<a hreflang=ja href=../why>日本語</a>')).toEqual(WHY)
  })

  it('does not take an ordinary link, or one that stays in the page language, for a toggle', () => {
    expect(found('<a href="/pricing">Pricing</a>')).toEqual([])
    expect(found('<a href="/why" hreflang="en-GB">English</a>')).toEqual([])
    expect(found('<a href="/why" data-hreflang="ja" hreflang="x-default">Why</a>')).toEqual([])
  })

  it('counts lang only on rel=alternate, and hreflang before lang', () => {
    expect(found('<a href="/why" lang="ja">なぜ</a>')).toEqual([])
    expect(found('<a href="/why" rel="nofollow alternate" lang="ja">日本語</a>')).toEqual(WHY)
    expect(found('<a href="/why" rel="alternate" hreflang="en" lang="ja">Why</a>')).toEqual([])
  })

  it('leaves out an address that a plain link uses too', () => {
    expect(found('<a href="/why" hreflang="ja">日本語</a><p><a href="/why">Why we built it</a></p>')).toEqual([])
  })

  it('reads encoded addresses', () => {
    for (const href of ['&#47;why', '&#x2F;why', '&sol;why', '&#47why']) expect(found(`<a href="${href}" hreflang="ja">日本語</a>`)).toEqual(WHY)
    expect(found('<a href="/why?a=1&amp;b=2" hreflang="ja">日本語</a>')).toEqual(['https://saw.dev/why?a=1&b=2'])
  })

  it('is not misled by ">" in a value, by comments or by scripts', () => {
    expect(found('<img alt="A > B <a href=\'/why\'>"><a title="a > b" href="/why" hreflang="ja">日本語</a>')).toEqual(WHY)
    expect(found('<!-- <a href="/why">old</a> --><script>x = \'<a href="/why">\'</script><a href="/why" hreflang="ja">日本語</a>')).toEqual(WHY)
    expect(found('<!-- <a href="/why" hreflang="ja">old</a> -->')).toEqual([])
    // A letter whose lower case is longer must not shift where the script ends.
    expect(found('<SCRIPT>İİİİ<a href="/x" hreflang="ja"></Script><a href="/why" hreflang="ja">日本語</a>')).toEqual(WHY)
  })

  it('stays fast on a broken page', () => {
    const started = Date.now()
    expect(found('<a href="'.repeat(20_000))).toEqual([])
    expect(found(`<a ${'x '.repeat(200_000)}`)).toEqual([])
    expect(Date.now() - started).toBeLessThan(2_000)
  })
})
