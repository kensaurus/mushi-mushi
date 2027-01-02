/**
 * Shared docs chrome (apps/docs/app/layout.tsx).
 *
 * The navbar GitHub control is an icon, so its accessible name has to sit on
 * the anchor (axe link-name). Search is one <Search> mounted in the desktop
 * navbar and again in the mobile sidebar; both inputs need a label (axe label).
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Anchor, Search } from 'nextra/components'
import { GitHubIcon } from 'nextra/icons'
import { describe, expect, it, vi } from 'vitest'

import { DocsTable } from '../components/DocsTable'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {} }),
  usePathname: () => '/',
}))

const layout = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../app/layout.tsx'), 'utf8')

describe('docs layout accessible names', () => {
  it('names the navbar GitHub link on the anchor', () => {
    expect(layout).not.toMatch(/projectLink\s*=/)
    const anchorAt = layout.indexOf('<Anchor')
    const iconAt = layout.indexOf('<GitHubIcon')
    const chromeAt = layout.indexOf('<NavbarAuthChrome')
    expect(anchorAt).toBeGreaterThan(-1)
    expect(iconAt).toBeGreaterThan(anchorAt)
    expect(chromeAt).toBeGreaterThan(iconAt)
    const link = layout.slice(anchorAt, iconAt)
    expect(link).toContain('href="https://github.com/kensaurus/mushi-mushi"')
    expect(link).toContain('aria-label="GitHub repository"')
    expect(layout.slice(iconAt, chromeAt)).toContain('aria-hidden="true"')
  })

  it("puts the mark (a magnifier over a ladybug) in the navbar logo, decorative, inside Nextra's home link (owner, 2026-11-14)", () => {
    const logoAt = layout.indexOf('logo={')
    const logo = layout.slice(logoAt, layout.indexOf('</span>\n    }', logoAt))
    expect(layout).toContain("import brandMark from '../assets/brand/mushi-mark.webp'")
    expect(logo).toContain('src={brandMark.src}')
    expect(logo).toContain('alt=""')
    expect(logo).toContain('aria-hidden="true"')
    // A space before the "— docs" suffix (it once rendered "Mushi Mushi— docs").
    expect(logo).toContain('Mushi Mushi <span className="docs-logo-suffix')
    // Nextra links the logo to "/" (the landing under any basePath) unless
    // logoLink overrides it; an absolute URL here would send local dev to prod.
    expect(layout).not.toMatch(/logoLink\s*=/)
  })

  it('collapses the navbar search to an icon on tablets so the logo stays on screen (2026-11-14)', () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../app/globals.css'), 'utf8')
    const block = css.slice(css.indexOf('@media (min-width: 768px) and (max-width: 1279px) {'))
    expect(block).toMatch(/^@media \(min-width: 768px\) and \(max-width: 1279px\) \{\s*\.nextra-navbar \.nextra-search \{\s*width: 2\.25rem;/)
    // Typing opens the full field over the row; the mobile menu's search is untouched.
    expect(block).toContain('.nextra-navbar .nextra-search input:focus,')
    expect(block).toContain('width: 16rem !important;')
    // The mark only drops on phones.
    expect(css).toMatch(/@media \(max-width: 480px\) \{\s*\.docs-logo-face \{\s*display: none;/)
    expect(layout).toContain('whitespace-nowrap text-sm lg:inline-flex')
  })

  it('gives the shared search field a programmatic label', () => {
    expect(layout).toContain('search={<Search aria-label="Search docs" />}')
  })

  it('renders the GitHub name on the anchor and the search label on the input', () => {
    const linkHtml = renderToStaticMarkup(
      createElement(
        Anchor,
        { href: 'https://github.com/kensaurus/mushi-mushi', 'aria-label': 'GitHub repository' },
        createElement(GitHubIcon, { height: '24', 'aria-hidden': 'true' }),
      ),
    )
    expect(linkHtml.startsWith('<a ')).toBe(true)
    expect(linkHtml.slice(0, linkHtml.indexOf('>'))).toContain('aria-label="GitHub repository"')
    expect(linkHtml).toContain('aria-hidden="true"')

    const searchHtml = renderToStaticMarkup(createElement(Search, { 'aria-label': 'Search docs' }))
    const input = searchHtml.match(/<input\b[^>]*>/)?.[0] ?? ''
    expect(input).toContain('type="search"')
    expect(input).toContain('aria-label="Search docs"')
    expect(input).toContain('placeholder="Search documentation…"')
  })

  it('has a style for every card class the price and feature pages use (2027-01-02)', () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const css = readFileSync(join(here, '../app/globals.css'), 'utf8')
    for (const file of ['PricingTiersTable.tsx', 'FeatureTour.tsx']) {
      const src = readFileSync(join(here, '../components', file), 'utf8')
      const used = [...new Set([...src.matchAll(/className="(landing-[\w-]+)"/g)].map((m) => m[1]))]
      expect(used, file).toContain('landing-diagnosis-card')
      // The bare class is styled, not only its dark or nested form.
      for (const name of used) expect(css, `${file}: ${name}`).toMatch(new RegExp(`\\n(\\.landing-diagnosis-card )?\\.${name} \\{`))
    }
  })

  it('keeps a wide table in its own frame, off "On this page" (2027-01-02)', () => {
    const read = (f: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', f), 'utf8')
    const html = renderToStaticMarkup(createElement(DocsTable, { className: 'x' }, createElement('tbody')))
    expect(html).toBe('<div class="docs-table"><table class="x"><tbody></tbody></table></div>')
    expect(read('app/globals.css')).toMatch(/\.docs-table \{[^}]*overflow-x: auto;/)
    expect(read('mdx-components.tsx')).toMatch(/table: \(props[^\n]*<DocsTable/)
    expect(read('components/PricingTiersTable.tsx')).not.toContain('<table')
  })
})
