/**
 * FILE: site-address.test.ts
 * PURPOSE: An app's own web address for Screens' "Check my site" (live walk
 *          2026-12-01: 6 of 8 apps were refused, with no field to set one).
 *          A check may go only to a host that is provably the app's own:
 *          an address it set up, where its SDK reported from, or where at
 *          least two of its bug reports came from. Never another site.
 */

import { describe, expect, it } from 'vitest'
import {
  isOwnSiteUrl,
  knownSiteHosts,
  parseSiteAddressSetting,
  reportBaseUrl,
  suggestSiteUrl,
  type SiteAddressSources,
} from '../../supabase/functions/_shared/site-address.ts'
import { sitePages } from '../../supabase/functions/_shared/ux-site-check.ts'

const none: SiteAddressSources = { stored: null, configured: [], sdkOrigins: [], reportUrls: [] }

describe('the app’s own hosts', () => {
  it('counts what the app set up, its SDK origins, and a host two of its reports came from', () => {
    const hosts = knownSiteHosts({
      stored: null,
      configured: ['https://www.watch.example/app'],
      sdkOrigins: ['https://sdk.example', 'http://localhost:5173', 'https://127.0.0.1'],
      reportUrls: ['https://kensaur.us/yen-yen/home', 'https://kensaur.us/yen-yen/receipts', 'https://once.example/x'],
    })
    expect([...hosts].sort()).toEqual(['kensaur.us', 'sdk.example', 'watch.example'])
  })

  it('accepts an address on those hosts and refuses every other site', () => {
    const hosts = knownSiteHosts({ ...none, reportUrls: ['https://kensaur.us/yen-yen/a', 'https://kensaur.us/yen-yen/b'] })
    expect(isOwnSiteUrl('https://kensaur.us/yen-yen', hosts)).toBe(true)
    expect(isOwnSiteUrl('https://www.kensaur.us/yen-yen', hosts)).toBe(true)
    expect(isOwnSiteUrl('https://example.com', hosts)).toBe(false)
    expect(isOwnSiteUrl('https://kensaur.us.evil.example', hosts)).toBe(false)
    expect(isOwnSiteUrl('ftp://kensaur.us', hosts)).toBe(false)
    expect(isOwnSiteUrl('not a url', hosts)).toBe(false)
  })

  it('one report alone, a local page or plain http never makes a host the app’s own', () => {
    expect(knownSiteHosts({ ...none, reportUrls: ['https://victim.example/a'] }).size).toBe(0)
    expect(knownSiteHosts({ ...none, reportUrls: ['http://shop.example/a', 'http://shop.example/b'] }).size).toBe(0)
    expect(knownSiteHosts({ ...none, reportUrls: ['https://localhost/a', 'https://localhost/b'] }).size).toBe(0)
  })
})

describe('the address to offer', () => {
  it('prefers the stored address, then what the app set up, then its reports, then its SDK', () => {
    expect(suggestSiteUrl({ ...none, stored: 'https://a.example' })).toBe('https://a.example')
    expect(suggestSiteUrl({ ...none, configured: ['https://kensaur.us/yen-yen'], reportUrls: ['https://b.example/x', 'https://b.example/y'] })).toBe('https://kensaur.us/yen-yen')
    expect(suggestSiteUrl({ ...none, reportUrls: ['https://kensaur.us/yen-yen/home', 'https://kensaur.us/yen-yen/receipts?id=1'], sdkOrigins: ['https://kensaur.us'] })).toBe('https://kensaur.us/yen-yen')
    expect(suggestSiteUrl({ ...none, sdkOrigins: ['http://localhost:3000', 'https://app.example'] })).toBe('https://app.example')
    expect(suggestSiteUrl(none)).toBeNull()
  })

  it('keeps the shared first path segment only when most reports have it', () => {
    expect(reportBaseUrl(['https://kensaur.us/yen-yen/a', 'https://kensaur.us/glot-it/b'])).toBe('https://kensaur.us')
    expect(reportBaseUrl(['https://app.example/', 'https://app.example/index.html'])).toBe('https://app.example')
    expect(reportBaseUrl(['https://app.example/'])).toBeNull()
  })
})

describe('Settings → General, your app’s web address', () => {
  const safe = () => true
  it('stores a public https address, or clears it', () => {
    expect(parseSiteAddressSetting(' https://your.app/home#top ', safe)).toEqual({ ok: true, value: 'https://your.app/home' })
    expect(parseSiteAddressSetting('', safe)).toEqual({ ok: true, value: null })
    expect(parseSiteAddressSetting(null, safe)).toEqual({ ok: true, value: null })
  })
  it('refuses plain http, a non-address, a private host and a non-string', () => {
    expect(parseSiteAddressSetting('http://your.app', safe).ok).toBe(false)
    expect(parseSiteAddressSetting('your.app', safe).ok).toBe(false)
    expect(parseSiteAddressSetting('https://10.0.0.1', () => false).ok).toBe(false)
    expect(parseSiteAddressSetting(42, safe).ok).toBe(false)
  })
})

describe('the pages a check takes under an address with a path', () => {
  // Several apps live on one host: yen-yen's check must not take glot-it's pages.
  it('keeps to the address’s own path', () => {
    const pages = sitePages('https://kensaur.us/yen-yen', [
      'https://kensaur.us/yen-yen/receipts',
      'https://kensaur.us/glot-it/learn',
      'https://kensaur.us/',
      'https://kensaur.us/yen-yen-old',
    ])
    expect(pages).toEqual(['https://kensaur.us/yen-yen', 'https://kensaur.us/yen-yen/receipts'])
  })
})
