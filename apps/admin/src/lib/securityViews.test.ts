/**
 * Security's views and where "Ready to ship?" sends each row (console IA r13): every row links,
 * the page's own parts to their view, the rest to their page; the app param stays.
 */
import { describe, expect, it } from 'vitest'
import { effectiveSecurityView, resolveSecurityView, securityViewHref, shipRowTarget, visibleSecurityViews } from './securityViews'

describe('securityViews', () => {
  it('opens Findings by default, a named view by ?view=, and Probes for the old #endpoint-probes link', () => {
    expect(resolveSecurityView(null)).toBe('findings')
    expect(resolveSecurityView('history')).toBe('history')
    expect(resolveSecurityView('nope')).toBe('findings')
    expect(resolveSecurityView(null, '#endpoint-probes')).toBe('probes')
  })

  it('keeps the app when it changes view', () => {
    expect(securityViewHref('ai', '?project=p1&view=findings')).toBe('/security?project=p1&view=ai')
  })

  it('links every row: its own views on this page, the others to their page', () => {
    const s = '?project=p1'
    expect(shipRowTarget('supabase', '/security', s)).toEqual({ to: '/security?project=p1&view=findings', linkText: 'Findings' })
    expect(shipRowTarget('ai_scan', '/security', s).to).toBe('/security?project=p1&view=ai')
    expect(shipRowTarget('probes', '/security#endpoint-probes', s).to).toBe('/security?project=p1&view=probes')
    expect(shipRowTarget('proof', '/releases', s)).toEqual({ to: '/releases', linkText: 'Set it up' })
    expect(shipRowTarget('quality', '/fixes', s)).toEqual({ to: '/fixes', linkText: 'Open Fixes' })
  })

  it('shows Encryption only for an app with the check, and sends its link elsewhere to Findings', () => {
    expect(visibleSecurityViews(false).map((v) => v.id)).toEqual(['findings', 'ai', 'probes', 'history'])
    expect(visibleSecurityViews(true).map((v) => v.id)).toEqual(['findings', 'ai', 'probes', 'encryption', 'history'])
    expect(resolveSecurityView('encryption')).toBe('encryption')
    expect(effectiveSecurityView('encryption', { available: false, loading: false })).toBe('findings')
    expect(effectiveSecurityView('encryption', { available: false, loading: true })).toBe('encryption')
    expect(effectiveSecurityView('encryption', { available: true, loading: false })).toBe('encryption')
  })
})
