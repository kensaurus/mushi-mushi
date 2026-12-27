/**
 * FILE: apps/admin/src/lib/routeTitleFallbacks.test.ts
 * PURPOSE: Lock-step tests for navRegistry-derived document title fallbacks.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildRouteTitleMatchers, MISSING_PAGE_TITLE, routeChromeLabel, routeFallbackTitle } from './navRegistry'

describe('routeFallbackTitle', () => {
  it('uses IA nav labels from the registry', () => {
    expect(routeFallbackTitle('/fixes')).toBe('Fixes')
    expect(routeFallbackTitle('/queue')).toBe('Processing jobs')
    expect(routeFallbackTitle('/notifications')).toBe('Answers to reporters')
    expect(routeFallbackTitle('/setup-copilot')).toBe('Setup copilot')
  })

  it('resolves dynamic App.tsx segments via extra matchers', () => {
    expect(routeFallbackTitle('/reports/abc-123')).toBe('Bug report')
    expect(routeFallbackTitle('/content/asset-1')).toBe('Wrong or weak texts')
    expect(routeFallbackTitle('/integrations')).toBe('Integrations')
    expect(routeFallbackTitle('/integrations/config')).toBe('Integrations')
  })

  it('returns null for unknown paths', () => {
    expect(routeFallbackTitle('/totally-unknown-route')).toBeNull()
  })

  it('names a missing page in the tab and breadcrumb, and leaves real addresses unnamed', () => {
    expect(routeChromeLabel('/this-page-does-not-exist')).toBe('Page not found')
    expect(routeChromeLabel('/users')).toBe('Page not found')
    expect(routeChromeLabel('/mcp-auth')).toBe('Editor sign-in')
    expect(routeChromeLabel('/billing')).toBeNull()
    expect(routeChromeLabel('/billing/success')).toBeNull()
    expect(routeChromeLabel('/reports')).toBe('Bugs')
  })

  it('does not name super-admin pages, which answer everyone else with a 404', () => {
    expect(routeFallbackTitle('/users')).toBeNull()
  })

  it('buildRouteTitleMatchers covers every registry base path', () => {
    const matchers = buildRouteTitleMatchers()
    expect(matchers.length).toBeGreaterThan(40)
    for (const [re] of matchers) {
      expect(re).toBeInstanceOf(RegExp)
    }
  })
})

// The tab title and breadcrumb name a URL with no matcher "Page not found". Every page
// inside <Layout> must have a name, or a real page reads as missing (/slack/link did).
describe('every page inside the console layout has a name', () => {
  it('routeChromeLabel names each <Layout> route in App.tsx', () => {
    const app = readFileSync(resolve(__dirname, '../App.tsx'), 'utf8')
    const layout = app.slice(app.indexOf('<Layout>'), app.indexOf('</Layout>'))
    const paths = [...layout.matchAll(/<Route\s+path="(\/[^"]*)"/g)].map((m) => m[1])
    expect(paths.length).toBeGreaterThan(40)
    // /users answers everyone but a super-admin with a 404, so it is unnamed on purpose.
    const unnamed = paths
      .filter((p) => p !== '/users')
      .map((p) => p.replace(/:[^/]+/g, 'x1').replace(/\/\*$/, ''))
      .filter((p) => routeChromeLabel(p) === MISSING_PAGE_TITLE)
    expect(unnamed).toEqual([])
  })
})
