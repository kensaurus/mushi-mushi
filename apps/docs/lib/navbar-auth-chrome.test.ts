/**
 * The docs navbar as the static export ships it (server render, before
 * hydration). A first-time visitor must get a no-account path — the free
 * Production Check — instead of a lone "Console" link that lands on the
 * console's login wall (MUSHI-f2ccc05f).
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { NavbarAuthChrome } from '../components/NavbarAuthChrome'
import { ADMIN_CONSOLE_URL } from './migrationProgress'

describe('NavbarAuthChrome static markup', () => {
  const html = renderToStaticMarkup(createElement(NavbarAuthChrome))
  const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1])

  it('offers the free check, which needs no account', () => {
    expect(hrefs).toContain('/check')
    expect(html).toContain('Free check')
  })

  it('offers sign-up and sign-in', () => {
    expect(hrefs).toContain(`${ADMIN_CONSOLE_URL}/signup?src=docs-nav`)
    expect(hrefs).toContain(`${ADMIN_CONSOLE_URL}/login`)
  })

  it('keeps the tablet row short: "Start free" waits for xl, "Sign in" shows from sm (2026-11-14)', () => {
    const anchor = (href: string) => html.match(new RegExp(`<a href="${href.replace(/[?]/g, '\\?')}"[^>]*>`))?.[0] ?? ''
    expect(anchor(`${ADMIN_CONSOLE_URL}/signup?src=docs-nav`)).toContain('xl:inline-block')
    expect(anchor(`${ADMIN_CONSOLE_URL}/login`)).toContain('sm:inline-block')
  })

  // Both groups ship in the static HTML; globals.css shows one from the
  // `data-mushi-signed-in` attribute the <head> script sets from the console's
  // hint cookie (site-session-hint.ts).
  const group = (cls: string) =>
    html.match(new RegExp(`<div class="${cls} [^"]*">(.*?)</div>`, 's'))?.[1] ?? ''
  const signedOut = group('mushi-auth-signed-out')
  const signedIn = group('mushi-auth-signed-in')

  it('keeps the console link out of the signed-out group', () => {
    expect(signedOut).not.toContain(`${ADMIN_CONSOLE_URL}/"`)
    expect(signedOut).not.toContain(`${ADMIN_CONSOLE_URL}/dashboard`)
    expect(signedOut).not.toContain('Console<')
    expect(signedOut).toContain('Sign in')
    expect(signedOut).toContain('Start free')
  })

  it('gives a signed-in visitor "Open console" and no sign-in or sign-up', () => {
    expect(signedIn).toContain(`href="${ADMIN_CONSOLE_URL}/dashboard"`)
    expect(signedIn).toContain('>Open console<')
    // "Open console" pushed the logo off the left edge at 360px; phones read "Console".
    expect(signedIn).toContain('<span class="sm:hidden">Console</span>')
    expect(signedIn).toContain('<span class="hidden sm:inline">Open console</span>')
    expect(signedIn).not.toMatch(/Sign in|Start free|\/login|\/signup/)
  })

  it('never links to the auth-gated console root', () => {
    expect(hrefs).not.toContain(`${ADMIN_CONSOLE_URL}/`)
  })
})
