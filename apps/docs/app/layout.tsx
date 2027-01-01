import { Layout, Navbar } from 'nextra-theme-docs'
import { Anchor, Banner, Head, Search } from 'nextra/components'
import { GitHubIcon } from 'nextra/icons'
import { getPageMap } from 'nextra/page-map'
import Link from 'next/link'
import { NavbarAuthChrome } from '../components/NavbarAuthChrome'
import { MushiSiteAnalytics } from '../components/MushiSiteAnalytics'
import { SiteFooter } from '../components/SiteFooter'
/* site.css: globals.css imports both `tailwindcss` AND `nextra-theme-docs/style.css`,
 * so we only import the one entry file to keep the cascade ordering stable
 * (Tailwind base layer before Nextra theme styles). */
import './site.css'
import changelog from '../data/changelog.json'
import { MUSHI_TAGLINE_V2 } from '@mushi-mushi/brand'
import { JsonLd } from '../components/JsonLd'
import brandMark from '../assets/brand/mushi-mark.webp'
import { FONT_FACE_CSS } from '../lib/fonts'
import { bannerRelease } from '../lib/release-headline'
import { SIGNED_IN_HINT_SCRIPT } from '../lib/site-session-hint'
import { DOCS_NEXT_THEMES } from '../lib/theme'
import {
  DOCS_SITE,
  OG_CARD_IMAGE,
  ORGANIZATION_JSONLD,
  WEBSITE_JSONLD,
} from '../lib/structured-data'

import type { ReactNode } from 'react'
import type { Metadata } from 'next'

/** The icon set's version, a cache-buster: the old icons were cached for a year. */
const ICON_VERSION = '20261117'

export const metadata: Metadata = {
  metadataBase: new URL('https://kensaur.us/mushi-mushi'),
  title: {
    default: 'Mushi Mushi: the bug button for apps built with AI',
    template: '%s · Mushi Mushi',
  },
  // Fallback for pages without their own `description:` (the admin-console
  // manual). The brand pitch, not a hand-typed second one.
  description: MUSHI_TAGLINE_V2.pitch,
  openGraph: {
    siteName: 'Mushi Mushi',
    type: 'website',
    // OG_CARD_URL is fully absolute — a root-relative URL here gets
    // metadataBase.pathname joined on and double-prefixes /mushi-mushi
    // (GSC-visible 404 on every docs page's social preview).
    images: [OG_CARD_IMAGE],
  },
  robots: { index: true, follow: true },
  // Fully-absolute asset URLs: Next joins metadataBase.pathname onto
  // root-relative metadata URLs, which doubles the /mushi-mushi prefix
  // (e.g. /mushi-mushi/mushi-mushi/docs/…). Absolute URLs bypass the join.
  // ?v= busts the year-long cache the old icon was served with (new mark, 2026-11-17).
  icons: {
    icon: [
      { url: `${DOCS_SITE}/favicon.svg?v=${ICON_VERSION}`, type: 'image/svg+xml' },
      { url: `${DOCS_SITE}/icon-192.png?v=${ICON_VERSION}`, type: 'image/png', sizes: '192x192' },
      { url: `${DOCS_SITE}/icon-512.png?v=${ICON_VERSION}`, type: 'image/png', sizes: '512x512' },
    ],
    apple: `${DOCS_SITE}/apple-touch-icon.png?v=${ICON_VERSION}`,
  },
  // No `site`: the @mushimushi_dev handle was never registered (see the
  // sameAs note in lib/structured-data.ts), and naming an account someone
  // else can claim is worse than naming none.
  twitter: {
    card: 'summary_large_image',
    images: [OG_CARD_IMAGE.url],
  },
}

/* Banner is the *single* release-note channel on the index page; we removed
 * the duplicate "What's new in v0.8.0" callout from index.mdx because the
 * same content rendered twice in one fold flattened hierarchy (NN/g H14
 * information duplication). The mono eyebrow gives the banner the same
 * editorial voice as `<EditorialHero>` so it reads as part of the same
 * publication, not a generic toast.
 *
 * The headline text is sourced from `data/changelog.json` (generated from
 * Changesets on every publish) instead of being hand-typed, so the banner
 * can't drift out of sync with the actual shipped version the way the
 * hardcoded "v0.8.0 · shipped" copy did while the SDKs were already on
 * v1.22.x. `storageKey` is derived from the release so it naturally rotates
 * (and re-shows the banner) on every new majorMinor.
 *
 * `next/link` (NOT a raw `<a>`) is required so Next.js prepends the
 * configured `basePath` (set by MUSHI_BASE_PATH at build time, see
 * apps/docs/next.config.mjs). A plain `<a href="/changelog">` resolves
 * against the origin root and ships as a literal `/changelog` in every
 * page's HTML — on the kensaur.us deploy that path 404s because the docs
 * are mounted at `/mushi-mushi/docs/changelog`. Google Search Console
 * flagged this as one of the "Not found (404)" sources on 2026-05-07
 * (the only true `<a>`-emitted leak; everything else came from the
 * static-export `.txt` route-payload mirrors blocked at the CloudFront
 * edge by `scripts/cloudfront-mushi-docs-response.js`).
 */
// The newest SHIPPED release: the generator's pending "next" entry comes
// first and the bar read "vnext · upcoming Unreleased" (2026-10-10).
const latestRelease = bannerRelease(changelog)

const banner = latestRelease ? (
  <Banner storageKey={`v${latestRelease.majorMinor.replace(/\./g, '-')}-release`}>
    <span className="docs-banner-eyebrow">v{latestRelease.version} · shipped</span>{' '}
    {/* The headline is Markdown; the bar shows plain text. */}
    {latestRelease.headline.replaceAll('`', '')}{' '}
    <Link href="/changelog" className="underline underline-offset-2">
      Read the changelog →
    </Link>
  </Banner>
) : undefined

const navbar = (
  <Navbar
    logo={
      <span className="relative whitespace-nowrap font-semibold tracking-tight">
        {/* The mark: a magnifier over a ladybug, a small Mushi-chan face peeking in (2026-11-17). Nextra wraps the
            logo in a link to "/", which is the landing under any basePath. */}
        <img
          src={brandMark.src}
          alt=""
          aria-hidden="true"
          width={24}
          height={24}
          className="docs-logo-face"
          draggable={false}
        />
        {/* "— docs" drops on phones so the logo, GitHub, Console and Sign in fit one row at 390px,
            and on the landing (globals.css), which is the product page, not the docs. */}
        Mushi Mushi <span className="docs-logo-suffix hidden opacity-60 sm:inline">— docs</span>
        <span className="docs-logo-beta" title="Mushi Mushi is in beta">Beta</span>
      </span>
    }
  >
    {/* Plain site links for a first-time visitor (audit 2026-11-11). Hidden
        below lg: at 390px the row is already full, and the menu carries the pages. */}
    <span className="docs-nav-links hidden items-center gap-4 whitespace-nowrap text-sm lg:inline-flex">
      <Link href="/how-it-works" className="hover:underline">How it works</Link>
      <Link href="/pricing" className="hover:underline">Pricing</Link>
      <Link href="/what-is-mushi-mushi" className="hover:underline">Docs</Link>
    </span>
    {/* Accessible name is on the anchor; the icon is decorative. */}
    <Anchor href="https://github.com/kensaurus/mushi-mushi" aria-label="GitHub repository">
      <GitHubIcon height="24" aria-hidden="true" />
    </Anchor>
    {/* Auth-aware chrome: "Open console" when the console's signed-in hint
        cookie is set (or the docs bridge session, with the avatar pill),
        otherwise Sign in / Sign up free / Setup guide. See NavbarAuthChrome. */}
    <NavbarAuthChrome />
  </Navbar>
)

/* Footer lives in components/SiteFooter.tsx (client) so it can read the
 * pathname: legal/security/status/contact links on every page, the
 * kensaurus portfolio table only off the conversion surfaces. */
const footer = <SiteFooter />

export default async function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" dir="ltr" suppressHydrationWarning>
      <Head>
        {/* Before first paint: mark <html> when the console's "signed in" hint
            cookie is set, so the header shows "Open console" with no flash of
            the sign-in buttons (lib/site-session-hint.ts). Hashed into the page
            CSP by scripts/docs-csp-hashes.mjs. */}
        <script dangerouslySetInnerHTML={{ __html: SIGNED_IN_HINT_SCRIPT }} />
        {/* Our own typefaces (lib/fonts.ts). Nothing is preloaded: the first
            words come sooner in a system face of the same size. */}
        <style dangerouslySetInnerHTML={{ __html: FONT_FACE_CSS }} />
      </Head>
      <body>
        <JsonLd data={ORGANIZATION_JSONLD} />
        <JsonLd data={WEBSITE_JSONLD} />
        <Layout
          banner={banner}
          navbar={navbar}
          // Light on a first visit whatever the OS prefers; a choice persists
          // under the console's key (lib/theme.ts).
          nextThemes={DOCS_NEXT_THEMES}
          pageMap={await getPageMap()}
          docsRepositoryBase="https://github.com/kensaurus/mushi-mushi/tree/master/apps/docs"
          footer={footer}
          editLink="Edit this page on GitHub"
          feedback={{ content: 'Question? Give us feedback', labels: 'docs-feedback' }}
          sidebar={{ defaultMenuCollapseLevel: 1, toggleButton: true }}
          // Desktop navbar and mobile sidebar both render this one field.
          search={<Search aria-label="Search docs" />}
        >
          {children}
        </Layout>
        {/* Mushi Mushi measuring its own funnel with its own SDK — client-only,
            consent-gated, no-op unless NEXT_PUBLIC_MUSHI_SELF_* are set. */}
        <MushiSiteAnalytics />
      </body>
    </html>
  )
}
