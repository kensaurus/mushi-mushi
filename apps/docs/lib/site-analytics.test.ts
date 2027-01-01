/**
 * Unit tests for the docs-site funnel helpers (no DOM — storage is injected).
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { MUSHI_EVENTS } from '@mushi-mushi/core'
import {
  buildFirstTouch,
  commitFirstTouch,
  consentBarMayShow,
  consentKey,
  ctaHrefKind,
  decorateSignupHref,
  dntActive,
  firstTouchKey,
  firstTouchReservedProps,
  pageViewBeaconBody,
  pageViewBeaconUrl,
  parseUtm,
  readLandingSrc,
  readFirstTouch,
  readSiteAnalyticsConfig,
  readStoredConsent,
  recordFirstTouchOnce,
  reservedViewProps,
  sanitizeReferrer,
  sanitizeRefSlug,
  planRouteViews,
  planSelectionFromCta,
  writeStoredConsent,
  type KeyValueStore,
} from './site-analytics'

function memoryStore(initial: Record<string, string> = {}): KeyValueStore & { data: Record<string, string> } {
  const data = { ...initial }
  return {
    data,
    getItem: (k) => (k in data ? data[k]! : null),
    setItem: (k, v) => {
      data[k] = v
    },
  }
}

describe('readSiteAnalyticsConfig', () => {
  it('is a no-op unless all three vars are set', () => {
    expect(readSiteAnalyticsConfig({})).toBeNull()
    expect(readSiteAnalyticsConfig({ projectId: 'p', apiKey: 'k' })).toBeNull()
    expect(readSiteAnalyticsConfig({ projectId: ' p ', apiKey: 'k', apiEndpoint: 'https://x/api' })).toEqual({
      projectId: 'p',
      apiKey: 'k',
      apiEndpoint: 'https://x/api',
    })
  })
})

const FRESH = { page: null, specific: null }

/** What a first view of `pathname` emits. */
function viewEventsForRoute(pathname: string) {
  return planRouteViews(pathname, FRESH).events
}

/** The page-specific event for a route, after the always-present docs_page_view. */
function specificViewEvent(pathname: string): string | null {
  return viewEventsForRoute(pathname)[1]?.name ?? null
}

/** Event names emitted across a client-side navigation sequence. */
function navigate(paths: string[]): string[][] {
  let last: { page: string | null; specific: string | null } = FRESH
  return paths.map((p) => {
    const plan = planRouteViews(p, last)
    last = plan.last
    return plan.events.map((e) => e.name)
  })
}

describe('viewEventsForRoute — page-specific events', () => {
  it('maps landing, quickstart subtree and pricing', () => {
    expect(specificViewEvent('/')).toBe('landing_view')
    expect(specificViewEvent('')).toBe('landing_view')
    expect(specificViewEvent('/quickstart')).toBe('quickstart_view')
    expect(specificViewEvent('/quickstart/incident-loop/')).toBe('quickstart_view')
    expect(specificViewEvent('/pricing')).toBe('pricing_view')
  })

  it('has none for every other docs route', () => {
    expect(specificViewEvent('/connect')).toBeNull()
    expect(specificViewEvent('/quickstarts')).toBeNull()
    expect(specificViewEvent('/pricing/faq')).toBeNull()
    expect(specificViewEvent('/sdks/web')).toBeNull()
  })
})

describe('viewEventsForRoute', () => {
  it('emits docs_page_view with its route on every docs route', () => {
    const routes: Array<[string, string]> = [
      ['/', '/'],
      ['', '/'],
      ['/connect', '/connect'],
      ['/sdks/web/', '/sdks/web'],
      ['/pricing/faq', '/pricing/faq'],
      ['/quickstart', '/quickstart'],
    ]
    for (const [path, route] of routes) {
      const [first] = viewEventsForRoute(path)
      expect(first).toEqual({ name: 'docs_page_view', props: { route } })
    }
  })

  it('keeps the page-specific event after it, for continuity', () => {
    expect(viewEventsForRoute('/').map((e) => e.name)).toEqual(['docs_page_view', 'landing_view'])
    expect(viewEventsForRoute('/quickstart/incident-loop').map((e) => e.name)).toEqual([
      'docs_page_view',
      'quickstart_view',
    ])
    expect(viewEventsForRoute('/pricing').map((e) => e.name)).toEqual(['docs_page_view', 'pricing_view'])
    expect(viewEventsForRoute('/sdks/web').map((e) => e.name)).toEqual(['docs_page_view'])
  })

  it('names only taxonomy events and satisfies their required props', () => {
    for (const path of ['/', '/quickstart', '/pricing', '/sdks/web']) {
      for (const ev of viewEventsForRoute(path)) {
        const spec = MUSHI_EVENTS[ev.name]
        expect(spec, ev.name).toBeDefined()
        for (const key of spec.required as readonly string[]) expect(ev.props[key], `${ev.name}.${key}`).toBeTruthy()
      }
    }
    expect(MUSHI_EVENTS.docs_page_view.surface).toBe('docs')
  })
})

describe('planRouteViews — dedupe', () => {
  it('emits nothing for a repeat of the same route (StrictMode, re-render)', () => {
    expect(navigate(['/sdks/web', '/sdks/web/', '/'])).toEqual([
      ['docs_page_view'],
      [],
      ['docs_page_view', 'landing_view'],
    ])
  })

  it('counts the page-specific views exactly as before docs_page_view existed', () => {
    // Before 2026-09-22 an untracked route did not move the dedupe key, so
    // coming back to `/` through it was one landing_view. docs_page_view
    // counts every page; the legacy series keeps its old rule.
    expect(navigate(['/', '/sdks/web', '/'])).toEqual([
      ['docs_page_view', 'landing_view'],
      ['docs_page_view'],
      ['docs_page_view'],
    ])
    expect(navigate(['/', '/pricing', '/'])).toEqual([
      ['docs_page_view', 'landing_view'],
      ['docs_page_view', 'pricing_view'],
      ['docs_page_view', 'landing_view'],
    ])
  })
})

describe('UTM + referrer → reserved props', () => {
  it('parses only the five utm keys, trimmed and capped', () => {
    const utm = parseUtm('?utm_source= hn &utm_medium=social&utm_campaign=launch&foo=bar&utm_term=&utm_content=' + 'x'.repeat(300))
    expect(utm).toEqual({
      utm_source: 'hn',
      utm_medium: 'social',
      utm_campaign: 'launch',
      utm_content: 'x'.repeat(128),
    })
  })

  it('keeps origin + path of the referrer and drops its query', () => {
    expect(sanitizeReferrer('https://news.ycombinator.com/item?id=1&token=secret')).toBe(
      'https://news.ycombinator.com/item',
    )
    expect(sanitizeReferrer('not a url')).toBe('')
    expect(sanitizeReferrer('')).toBe('')
  })

  it('builds $-prefixed reserved props only', () => {
    const props = reservedViewProps({
      search: '?utm_source=hn&utm_medium=social&ref=glot it!',
      referrer: 'https://news.ycombinator.com/',
      pathname: '/',
      firstTouch: true,
    })
    expect(props).toEqual({
      $route: '/',
      $utm_source: 'hn',
      $utm_medium: 'social',
      $ref: 'glotit',
      $referrer: 'https://news.ycombinator.com/',
      $first_touch: true,
    })
    for (const key of Object.keys(props)) expect(key.startsWith('$')).toBe(true)
  })

  it('omits empty reserved values', () => {
    expect(reservedViewProps({ search: '', referrer: '', pathname: '/pricing/', firstTouch: false })).toEqual({
      $route: '/pricing',
    })
  })
})

describe('consentBarMayShow', () => {
  const phone = { innerHeight: 844, scrollHeight: 9000 }

  it('waits for the first scroll, unless the page is too short to scroll', () => {
    expect(consentBarMayShow({ ...phone, scrollY: 0, waitBottoms: [] })).toBe(false)
    expect(consentBarMayShow({ ...phone, scrollY: 200, waitBottoms: [] })).toBe(true)
    expect(consentBarMayShow({ innerHeight: 844, scrollHeight: 844, scrollY: 0, waitBottoms: [] })).toBe(true)
  })

  it('never covers the part a button sent the person to, and comes once they are past it', () => {
    expect(consentBarMayShow({ ...phone, scrollY: 2000, waitBottoms: [-400, 900] })).toBe(false)
    expect(consentBarMayShow({ ...phone, scrollY: 2000, waitBottoms: [-400, 780] })).toBe(false)
    expect(consentBarMayShow({ ...phone, scrollY: 2400, waitBottoms: [-800, 500] })).toBe(true)
  })
})

describe('consent storage', () => {
  it('uses the SDK key shape mushi_events_consent_<projectId>', () => {
    expect(consentKey('abc')).toBe('mushi_events_consent_abc')
  })

  it('round-trips granted / denied and ignores junk', () => {
    const store = memoryStore({ [consentKey('p')]: 'maybe' })
    expect(readStoredConsent(store, 'p')).toBeNull()
    writeStoredConsent(store, 'p', 'granted')
    expect(readStoredConsent(store, 'p')).toBe('granted')
    writeStoredConsent(store, 'p', 'denied')
    expect(readStoredConsent(store, 'p')).toBe('denied')
    expect(readStoredConsent(null, 'p')).toBeNull()
  })

  it('never throws when storage is unavailable', () => {
    const broken: KeyValueStore = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
    }
    expect(readStoredConsent(broken, 'p')).toBeNull()
    expect(() => writeStoredConsent(broken, 'p', 'granted')).not.toThrow()
  })
})

describe('first touch', () => {
  const now = new Date('2026-09-20T00:00:00.000Z')

  it('records utm + referrer + landing path once and never overwrites', () => {
    const store = memoryStore()
    const first = buildFirstTouch({
      search: '?utm_source=hn&utm_medium=social&utm_campaign=launch&utm_term=ignored',
      referrer: 'https://news.ycombinator.com/item?id=1',
      pathname: '/',
      now,
    })
    expect(first).toEqual({
      utm_source: 'hn',
      utm_medium: 'social',
      utm_campaign: 'launch',
      referrer: 'https://news.ycombinator.com/item',
      landing_path: '/',
      at: '2026-09-20T00:00:00.000Z',
    })

    expect(recordFirstTouchOnce(store, 'p', first)).toEqual({ touch: first, created: true })
    expect(store.data[firstTouchKey('p')]).toBe(JSON.stringify(first))

    const later = buildFirstTouch({ search: '?utm_source=twitter', referrer: '', pathname: '/pricing', now })
    expect(recordFirstTouchOnce(store, 'p', later)).toEqual({ touch: first, created: false })
    expect(readFirstTouch(store, 'p')).toEqual(first)
  })

  it('rejects malformed stored records', () => {
    expect(readFirstTouch(memoryStore({ [firstTouchKey('p')]: '{"nope":1}' }), 'p')).toBeNull()
    expect(readFirstTouch(memoryStore({ [firstTouchKey('p')]: 'not json' }), 'p')).toBeNull()
    expect(readFirstTouch(memoryStore(), 'p')).toBeNull()
  })
})

describe('commitFirstTouch (consent gate)', () => {
  const touch = buildFirstTouch({
    search: '?utm_source=hn',
    referrer: '',
    pathname: '/',
    now: new Date('2026-09-21T00:00:00.000Z'),
  })

  it('writes nothing before the visitor accepts', () => {
    for (const consent of [null, 'pending', 'denied', 'blocked'] as const) {
      const store = memoryStore()
      expect(commitFirstTouch(store, 'p', touch, consent)).toBeNull()
      expect(store.data).toEqual({})
    }
  })

  it('records the in-memory candidate once consent is granted', () => {
    const store = memoryStore()
    expect(commitFirstTouch(store, 'p', touch, 'granted')).toEqual({ touch, created: true })
    expect(readFirstTouch(store, 'p')).toEqual(touch)
  })

  it('keeps an earlier record instead of overwriting it', () => {
    const earlier = buildFirstTouch({ search: '?utm_source=reddit', referrer: '', pathname: '/pricing' })
    const store = memoryStore({ [firstTouchKey('p')]: JSON.stringify(earlier) })
    expect(commitFirstTouch(store, 'p', touch, 'granted')).toEqual({ touch: earlier, created: false })
  })
})

describe('firstTouchReservedProps', () => {
  it('maps the stored first touch to $ft_* reserved props', () => {
    const touch = buildFirstTouch({
      search: '?utm_source=hn&utm_medium=social&utm_campaign=launch',
      referrer: 'https://news.ycombinator.com/item?id=1',
      pathname: '/pricing/',
    })
    const props = firstTouchReservedProps(touch)
    expect(props).toEqual({
      $ft_landing_path: '/pricing',
      $ft_utm_source: 'hn',
      $ft_utm_medium: 'social',
      $ft_utm_campaign: 'launch',
      $ft_referrer: 'https://news.ycombinator.com/item',
    })
    for (const key of Object.keys(props)) expect(key.startsWith('$')).toBe(true)
  })

  it('omits what the first touch did not have, and is empty without one', () => {
    expect(firstTouchReservedProps(buildFirstTouch({ search: '', referrer: '', pathname: '/' }))).toEqual({
      $ft_landing_path: '/',
    })
    expect(firstTouchReservedProps(null)).toEqual({})
  })
})

describe('CTA links', () => {
  it('classifies signup and connect hrefs', () => {
    expect(ctaHrefKind('https://mushi.kensaur.us/signup?src=landing-hero')).toBe('signup')
    expect(ctaHrefKind('/signup')).toBe('signup')
    expect(ctaHrefKind('/connect')).toBe('connect')
    expect(ctaHrefKind('/quickstart/incident-loop')).toBeNull()
    expect(ctaHrefKind(null)).toBeNull()
  })

  const granted = { consent: 'granted' } as const
  const hnTouch = buildFirstTouch({
    search: '?utm_source=hn&utm_medium=social&utm_campaign=launch',
    referrer: '',
    pathname: '/',
    now: new Date('2026-09-22T00:00:00.000Z'),
  })

  it('appends src when absent and never overwrites an existing src', () => {
    expect(decorateSignupHref('https://x.test/admin/signup', { ...granted, ctaId: 'pricing-start' })).toBe(
      'https://x.test/admin/signup?src=pricing-start',
    )
    expect(decorateSignupHref('https://x.test/admin/signup?src=landing-hero', { ...granted, ctaId: 'other' })).toBe(
      'https://x.test/admin/signup?src=landing-hero',
    )
  })

  it('without consent, keeps the page-level src and loop ref but no first touch', () => {
    const href = 'https://x.test/admin/signup'
    for (const consent of [null, 'pending', 'denied', 'blocked'] as const) {
      // src and ref come from this page, not device storage: a widget visitor
      // who never answers the consent bar still counts as a loop signup.
      expect(
        decorateSignupHref(href, { ctaId: 'landing-hero', consent, firstTouch: hnTouch, landingRef: 'a1b2c3d4e5f6' }),
      ).toBe('https://x.test/admin/signup?src=landing-hero&ref=a1b2c3d4e5f6')
    }
  })

  it('carries first touch in ft_src + utm_*, never in ref', () => {
    const next = decorateSignupHref('https://x.test/admin/signup', {
      ...granted,
      ctaId: 'landing-hero',
      firstTouch: hnTouch,
    })
    const params = new URL(next).searchParams
    expect(params.get('src')).toBe('landing-hero')
    expect(params.get('ft_src')).toBe('hn')
    expect(params.get('utm_source')).toBe('hn')
    expect(params.get('utm_medium')).toBe('social')
    expect(params.get('utm_campaign')).toBe('launch')
    // The collision this pins: ref=<utm_source> made every UTM visitor a
    // growth-loop signup in the console.
    expect(params.has('ref')).toBe(false)
  })

  it('forwards the landing ref unchanged alongside first touch', () => {
    // What the widget mark lands with: utm_source=widget + ref=<project hash>.
    const widgetTouch = buildFirstTouch({
      search: '?utm_source=widget&utm_medium=powered-by&ref=a1b2c3d4e5f6',
      referrer: '',
      pathname: '/',
    })
    const params = new URL(
      decorateSignupHref('https://x.test/admin/signup', {
        ...granted,
        ctaId: 'landing-hero',
        firstTouch: widgetTouch,
        landingRef: 'a1b2c3d4e5f6',
      }),
    ).searchParams
    expect(params.get('ref')).toBe('a1b2c3d4e5f6')
    expect(params.get('ft_src')).toBe('widget')
  })

  it('never overwrites params the link already carries, and slug-cleans values', () => {
    expect(
      decorateSignupHref('https://x.test/admin/signup?ref=kept&utm_source=post', {
        ...granted,
        ctaId: 'a',
        firstTouch: hnTouch,
        landingRef: 'a1b2c3d4e5f6',
      }),
    ).toBe('https://x.test/admin/signup?ref=kept&utm_source=post&src=a&ft_src=hn&utm_medium=social&utm_campaign=launch')
    expect(decorateSignupHref('https://x.test/admin/signup', { ...granted, ctaId: 'a', landingRef: '<script>' })).toBe(
      'https://x.test/admin/signup?src=a&ref=script',
    )
    expect(decorateSignupHref('https://x.test/admin/signup', { ...granted, ctaId: 'a', landingRef: '!!!' })).toBe(
      'https://x.test/admin/signup?src=a',
    )
  })

  it('keeps relative hrefs relative and leaves junk untouched', () => {
    expect(decorateSignupHref('/signup#top', { ...granted, ctaId: 'pricing', landingRef: 'abc123' })).toBe(
      '/signup?src=pricing&ref=abc123#top',
    )
    expect(decorateSignupHref('http://[bad', { ...granted, ctaId: 'a' })).toBe('http://[bad')
  })

  it('sanitizes ref slugs', () => {
    expect(sanitizeRefSlug('  glot.it ')).toBe('glot.it')
    expect(sanitizeRefSlug('')).toBeNull()
    expect(sanitizeRefSlug(undefined)).toBeNull()
    expect(sanitizeRefSlug('x'.repeat(100))).toHaveLength(64)
  })
})

const HERE = dirname(fileURLToPath(import.meta.url))

describe('plan_selected (60-day price test)', () => {
  it('maps public tier ids to the console plan ids', () => {
    expect(planSelectionFromCta({ mushiPlan: 'free' })).toEqual({ plan_id: 'free_cloud', interval: 'monthly' })
    expect(planSelectionFromCta({ mushiPlan: 'indie', mushiInterval: 'annual' })).toEqual({ plan_id: 'indie', interval: 'annual' })
    expect(planSelectionFromCta({ mushiPlan: 'enterprise' })?.plan_id).toBe('enterprise')
  })

  it('ignores CTAs without a plan, and self-host', () => {
    expect(planSelectionFromCta({})).toBeNull()
    expect(planSelectionFromCta({ mushiPlan: 'self-host' })).toBeNull()
  })

  it('is wired to the pricing table and the click handler', () => {
    const table = readFileSync(join(HERE, '..', 'components', 'PricingTiersTable.tsx'), 'utf8')
    const handler = readFileSync(join(HERE, '..', 'components', 'MushiSiteAnalytics.tsx'), 'utf8')
    expect(table).toContain("'data-mushi-plan': tierId")
    expect(handler).toContain("emit('plan_selected'")
  })
})

describe('dntActive', () => {
  it('honours DNT and GPC the way the SDK does', () => {
    expect(dntActive(undefined)).toBe(false)
    expect(dntActive({ doNotTrack: '0' })).toBe(false)
    expect(dntActive({ doNotTrack: '1' })).toBe(true)
    expect(dntActive({ msDoNotTrack: 'yes' })).toBe(true)
    expect(dntActive({ globalPrivacyControl: true })).toBe(true)
    expect(dntActive({}, { doNotTrack: '1' })).toBe(true)
  })
})

describe('?src= attribution (November GTM plan §6.1)', () => {
  it('reads the inbound campaign tag from ?src=, else utm_source, as a lowercase slug', () => {
    expect(readLandingSrc('?src=HN')).toBe('hn')
    expect(readLandingSrc('?utm_source=reddit&src=x-thread')).toBe('x-thread')
    expect(readLandingSrc('?utm_source=Reddit')).toBe('reddit')
    expect(readLandingSrc('?src=jane@example.com')).toBeNull()
    expect(readLandingSrc('')).toBeNull()
  })

  it('attributes the widget mark link and a bare ref= (2026-11-30: "source unknown" on Growth)', () => {
    // The exact href the widget's "Powered by" mark carries (packages/web/src/widget-helpers.ts).
    expect(readLandingSrc('?utm_source=widget&utm_medium=powered-by&ref=3fa9c1d2')).toBe('widget')
    // ref= alone: the widget mark's project hash is the widget; a slug counts as itself.
    expect(readLandingSrc('?ref=3fa9c1d2e4b5')).toBe('widget')
    expect(readLandingSrc('?ref=ProductHunt')).toBe('producthunt')
    // src and utm_source still win over ref.
    expect(readLandingSrc('?ref=producthunt&src=github-readme')).toBe('github-readme')
    expect(readLandingSrc('?ref=producthunt&utm_source=x')).toBe('x')
    expect(readLandingSrc('?ref=a%20b')).toBeNull()
  })

  it('records ?src= as the first touch source when there is no utm_source', () => {
    expect(buildFirstTouch({ search: '?src=hn', referrer: '', pathname: '/' }).utm_source).toBe('hn')
    expect(buildFirstTouch({ search: '?src=hn&utm_source=x', referrer: '', pathname: '/' }).utm_source).toBe('x')
  })

  it("forwards this visit's ?src= as ft_src on signup links, with or without consent", () => {
    for (const consent of [null, 'pending', 'denied', 'blocked', 'granted'] as const) {
      const params = new URL(
        decorateSignupHref('https://x.test/admin/signup', { ctaId: 'landing-hero', consent, landingSrc: 'hn' }),
      ).searchParams
      // src stays the clicked CTA; the campaign rides in ft_src, which the
      // console stores as signup_first_touch (the funnel's source).
      expect(params.get('src')).toBe('landing-hero')
      expect(params.get('ft_src')).toBe('hn')
    }
  })

  it('a consented stored first touch wins over this visit, because it came first', () => {
    const touch = buildFirstTouch({ search: '?utm_source=reddit', referrer: '', pathname: '/' })
    const params = new URL(
      decorateSignupHref('https://x.test/admin/signup', {
        ctaId: 'landing-hero',
        consent: 'granted',
        firstTouch: touch,
        landingSrc: 'hn',
      }),
    ).searchParams
    expect(params.get('ft_src')).toBe('reddit')
  })
})

describe('cookieless page-view beacon', () => {
  it('posts to the public page-view route of the configured API', () => {
    expect(pageViewBeaconUrl('https://api.example/functions/v1/api/')).toBe(
      'https://api.example/functions/v1/api/v1/public/page-view',
    )
    expect(pageViewBeaconUrl(undefined)).toBeNull()
    expect(pageViewBeaconUrl('  ')).toBeNull()
  })

  it('sends only the path, the src tag and the referrer host', () => {
    const body = JSON.parse(
      pageViewBeaconBody({
        pathname: '/quickstart/web/',
        src: 'hn',
        referrer: 'https://news.ycombinator.com/item?id=1',
        siteHost: 'kensaur.us',
      }) ?? 'null',
    )
    expect(body).toEqual({ path: '/quickstart/web', src: 'hn', ref: 'news.ycombinator.com' })
  })

  it('drops a same-site referrer and an absent src', () => {
    const body = JSON.parse(
      pageViewBeaconBody({ pathname: '/', src: null, referrer: 'https://kensaur.us/mushi-mushi/pricing', siteHost: 'kensaur.us' }) ??
        'null',
    )
    expect(body).toEqual({ path: '/' })
  })

  it('sends nothing for a file the 404 page rendered for, but keeps pages with a dot in them', () => {
    // 19 "source unknown" views on 2026-11-28 were this one file.
    expect(
      pageViewBeaconBody({ pathname: '/mushi-mushi/admin/version.txt', src: null, referrer: '', siteHost: 'kensaur.us' }),
    ).toBeNull()
    expect(pageViewBeaconBody({ pathname: '/manifest.webmanifest', src: null, referrer: '', siteHost: 'kensaur.us' })).toBeNull()
    expect(
      JSON.parse(
        pageViewBeaconBody({ pathname: '/mushi-mushi/r/kensaurus/glot.it', src: null, referrer: '', siteHost: 'kensaur.us' }) ??
          'null',
      ),
    ).toEqual({ path: '/mushi-mushi/r/kensaurus/glot.it' })
  })
})
