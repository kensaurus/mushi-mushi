/**
 * FILE: apps/admin/src/lib/routeTitleFallbacks.test.ts
 * PURPOSE: Lock-step tests for navRegistry-derived document title fallbacks.
 */

import { describe, expect, it } from 'vitest'
import { buildRouteTitleMatchers, routeChromeLabel, routeFallbackTitle } from './navRegistry'

describe('routeFallbackTitle', () => {
  it('uses IA nav labels from the registry', () => {
    expect(routeFallbackTitle('/fixes')).toBe('Fixes')
    expect(routeFallbackTitle('/queue')).toBe('Processing jobs')
    expect(routeFallbackTitle('/notifications')).toBe('Reporter updates')
    expect(routeFallbackTitle('/setup-copilot')).toBe('Setup copilot')
  })

  it('resolves dynamic App.tsx segments via extra matchers', () => {
    expect(routeFallbackTitle('/reports/abc-123')).toBe('Bug report')
    expect(routeFallbackTitle('/content/asset-1')).toBe('Content checks')
    expect(routeFallbackTitle('/integrations')).toBe('Integrations')
    expect(routeFallbackTitle('/integrations/config')).toBe('Integrations')
  })

  it('returns null for unknown paths', () => {
    expect(routeFallbackTitle('/totally-unknown-route')).toBeNull()
  })

  it('names a missing page in the tab and breadcrumb, and leaves real addresses unnamed', () => {
    expect(routeChromeLabel('/this-page-does-not-exist')).toBe('Page not found')
    expect(routeChromeLabel('/users')).toBe('Page not found')
    expect(routeChromeLabel('/mcp-auth')).toBeNull()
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
