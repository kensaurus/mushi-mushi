/**
 * FILE: site-address.test.ts
 * PURPOSE: An app's own web address for Screens' "Check my site" (live walk
 *          2026-12-01: 6 of 8 apps were refused, with no field to set one).
 *          A check may go only to a host that is provably the app's own:
 *          an address it set up, where its SDK reported from, or where at
 *          least two of its bug reports came from. Never another site.
 */

import { describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import {
  isOwnSiteUrl,
  loadSiteAddresses,
  isThirdPartyHost,
  knownSiteHosts,
  movedSiteOrigin,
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
  it('prefers the stored address, then what the app set up, then its SDK origin, then its reports', () => {
    expect(suggestSiteUrl({ ...none, stored: 'https://a.example' })).toBe('https://a.example')
    expect(suggestSiteUrl({ ...none, configured: ['https://kensaur.us/yen-yen'], reportUrls: ['https://b.example/x', 'https://b.example/y'] })).toBe('https://kensaur.us/yen-yen')
    expect(suggestSiteUrl({ ...none, reportUrls: ['https://kensaur.us/yen-yen/home', 'https://kensaur.us/yen-yen/receipts?id=1'], sdkOrigins: ['https://kensaur.us'] })).toBe('https://kensaur.us/yen-yen')
    expect(suggestSiteUrl({ ...none, sdkOrigins: ['http://localhost:3000', 'https://app.example'] })).toBe('https://app.example')
    expect(suggestSiteUrl(none)).toBeNull()
  })

  // Live 2026-12-01: an app with SDK origin https://kensaur.us suggested its reports' AWS console page.
  it('never offers a console, a dashboard or a code host, and its SDK origin outranks report hosts', () => {
    const consolePage = 'https://us-east-1.console.aws.amazon.com/cloudwatch/home?region=us-east-1#alarms'
    expect(suggestSiteUrl({ ...none, sdkOrigins: ['https://apps.example'], reportUrls: [consolePage, consolePage] })).toBe('https://apps.example')
    expect(suggestSiteUrl({ ...none, reportUrls: [consolePage, consolePage] })).toBeNull()
    expect(knownSiteHosts({ ...none, reportUrls: [consolePage, consolePage] }).size).toBe(0)
    // Reports from the code host and the error tracker outnumber the app's own pages.
    const reports = [
      ...Array.from({ length: 10 }, (_, i) => `https://github.com/acme/shop/issues/${i}`),
      ...Array.from({ length: 6 }, (_, i) => `https://acme.sentry.io/issues/${i}`),
      'https://apps.example/shop/cart',
      'https://apps.example/shop/home',
      'https://apps.example/shop/pay',
    ]
    expect(suggestSiteUrl({ ...none, sdkOrigins: ['https://apps.example', 'https://apps.example'], reportUrls: reports })).toBe('https://apps.example/shop')
    expect(suggestSiteUrl({ ...none, reportUrls: reports })).toBe('https://apps.example/shop')
    expect([...knownSiteHosts({ ...none, reportUrls: reports })]).toEqual(['apps.example'])
    // Of two SDK origins, the one the reports come from.
    expect(suggestSiteUrl({ ...none, sdkOrigins: ['https://apps.example', 'https://talk.apps.example'], reportUrls: ['https://talk.apps.example/notes', 'https://talk.apps.example/settings'] })).toBe('https://talk.apps.example')
    // A Capacitor origin and an API endpoint are never a site.
    expect(suggestSiteUrl({ ...none, reportUrls: ['https://android.shop-native.invalid/practice', 'https://android.shop-native.invalid/words'] })).toBeNull()
    expect(knownSiteHosts({ ...none, reportUrls: Array(3).fill('https://abc123.lambda-url.ap-northeast-1.on.aws/api/x') }).size).toBe(0)
  })

  it('names third-party hosts by host and subdomain, never by a look-alike', () => {
    for (const h of ['us-east-1.console.aws.amazon.com', 'console.cloud.google.com', 'vercel.com', 'supabase.com', 'abc.supabase.co', 'github.com', 'gitlab.com', 'acme.sentry.io', 'localhost', 'printer.local', 'android.app.invalid']) {
      expect(isThirdPartyHost(h)).toBe(true)
    }
    for (const h of ['shop.vercel.app', 'apps.example', 'notgithub.com', 'github.com.apps.example', 'my-app.netlify.app']) {
      expect(isThirdPartyHost(h)).toBe(false)
    }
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

// Live 2026-12-04: the console moved from kensaur.us/mushi-mushi/admin to mushi.kensaur.us (ADR 0091).
// Its SDK last reported from https://kensaur.us on 22 Oct and from https://mushi.kensaur.us that morning,
// yet Screens offered "Use https://kensaur.us/mushi-mushi as this app's address".
describe('an app that moved to another origin', () => {
  const now = new Date('2026-12-04T06:00:00Z')
  const seen = [
    { origin: 'https://kensaur.us', at: '2026-10-20T12:42:54Z' },
    { origin: 'https://kensaur.us', at: '2026-10-22T00:52:06Z' },
    { origin: 'https://mushi.kensaur.us', at: '2026-12-04T05:16:53Z' },
    { origin: 'http://127.0.0.1:6464', at: '2026-12-04T05:30:00Z' },
  ]

  it('is offered where its SDK reports from now, not where it used to', () => {
    const reports = ['https://kensaur.us/mushi-mushi/admin/fixes', 'https://kensaur.us/mushi-mushi/admin/ci', 'https://kensaur.us/mushi-mushi/admin/ops']
    const src = { ...none, sdkOrigins: seen.map((s) => s.origin), reportUrls: reports }
    expect(suggestSiteUrl(src)).toBe('https://kensaur.us/mushi-mushi')
    expect(suggestSiteUrl({ ...src, sdkSeen: seen })).toBe('https://mushi.kensaur.us')
  })

  it('flags a check or a stored address on the old origin, with where the app runs now', () => {
    expect(movedSiteOrigin('https://kensaur.us/mushi-mushi/admin/', seen, now)).toEqual({
      from: 'https://kensaur.us/mushi-mushi/admin/',
      to: 'https://mushi.kensaur.us',
      lastSeenFrom: '2026-10-22T00:52:06.000Z',
      lastSeenTo: '2026-12-04T05:16:53.000Z',
    })
    expect(movedSiteOrigin('https://mushi.kensaur.us/', seen, now)).toBeNull()
  })

  it('needs evidence: a host the SDK used, quiet for two weeks, and a live origin', () => {
    // The check's host never reported: nothing says the app ran there.
    expect(movedSiteOrigin('https://tsumagoi.kensaur.us', seen, now)).toBeNull()
    // Both hosts live (an app on two origins): not a move.
    expect(movedSiteOrigin('https://kensaur.us/x', [{ origin: 'https://kensaur.us', at: '2026-11-28T00:00:00Z' }, { origin: 'https://mushi.kensaur.us', at: '2026-12-04T00:00:00Z' }], now)).toBeNull()
    // The newest origin itself went quiet: nothing is live to move to.
    expect(movedSiteOrigin('https://kensaur.us/x', seen, new Date('2026-12-20T00:00:00Z'))).toBeNull()
    expect(movedSiteOrigin(null, seen, now)).toBeNull()
    expect(movedSiteOrigin('not a url', seen, now)).toBeNull()
  })
})

describe('loadSiteAddresses', () => {
  // r8 walk #22: the stored address is the one every check runs against (check-address.ts); an
  // empty saved field falls through to the monitor's, as the acceptance check reads it.
  it('stores the saved web address, else the monitor address, never a blank', async () => {
    const P = 'p1'
    const db = makeFakeDb({
      project_settings: [{ project_id: P, crawler_base_url: '', synthetic_monitor_target_url: 'https://monitor.example.com' }],
      site_watches: [{ project_id: P, base_url: 'https://watch.example.com' }],
      site_audits: [],
      story_map_runs: [],
      project_api_keys: [],
      reports: [],
    } as never)
    const src = await loadSiteAddresses(db as never, P)
    expect(src.stored).toBe('https://monitor.example.com')
    expect(src.configured).toContain('https://watch.example.com')
  })
})
