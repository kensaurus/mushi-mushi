/**
 * FILE: apps/admin/src/lib/securityViews.ts
 * PURPOSE: Security's views, one job each (console IA r13, "one job per view"): Findings (the
 *          Supabase findings to fix or decide), AI and agents, Endpoint probes, History (what the
 *          scans read and checked, what closed), Encryption (post-quantum readiness by layer, ADR
 *          0136; not a "Ready to ship?" row). "Ready to ship?" links every row to the view or
 *          page where that part lives. Setup (probe endpoint, live-test logins) is in
 *          Settings › Security.
 */

import type { ShipRowId } from './readyToShip'

export const SECURITY_VIEWS = [
  { id: 'findings', label: 'Findings' },
  { id: 'ai', label: 'AI and agents' },
  { id: 'probes', label: 'Endpoint probes' },
  // ADR 0136: post-quantum readiness by layer; shown only while release flag pq_readiness is on.
  { id: 'encryption', label: 'Encryption' },
  { id: 'history', label: 'History' },
] as const

export type SecurityView = (typeof SECURITY_VIEWS)[number]['id']

/** The views to show: Encryption only when the app has the check (GET …/pq-readiness says available). */
export function visibleSecurityViews(encryptionAvailable: boolean): ReadonlyArray<(typeof SECURITY_VIEWS)[number]> {
  return SECURITY_VIEWS.filter((v) => v.id !== 'encryption' || encryptionAvailable)
}

/** ?view=encryption for an app without the check opens Findings; while it loads, it stays. */
export function effectiveSecurityView(view: SecurityView, encryption: { available: boolean; loading: boolean }): SecurityView {
  return view === 'encryption' && !encryption.available && !encryption.loading ? 'findings' : view
}

/** Where Security's setup lives. */
export const SECURITY_SETTINGS_HREF = '/settings?tab=security'

/** The view from `?view=`; old `#endpoint-probes` links open Probes; anything else is Findings. */
export function resolveSecurityView(view: string | null, hash = ''): SecurityView {
  if (SECURITY_VIEWS.some((v) => v.id === view)) return view as SecurityView
  if (hash === '#endpoint-probes') return 'probes'
  return 'findings'
}

/** A view's link, keeping the page's other params (the app). */
export function securityViewHref(view: SecurityView, search: string): string {
  const p = new URLSearchParams(search)
  p.set('view', view)
  return `/security?${p.toString()}`
}

/** Where a "Ready to ship?" row goes, and the link's words. Every row links (IA rule 2). */
export function shipRowTarget(id: ShipRowId, href: string, search: string): { to: string; linkText: string } {
  switch (id) {
    case 'supabase':
      return { to: securityViewHref('findings', search), linkText: 'Findings' }
    case 'ai_scan':
      return { to: securityViewHref('ai', search), linkText: 'AI and agents' }
    case 'probes':
      return { to: securityViewHref('probes', search), linkText: 'Endpoint probes' }
    case 'proof':
      return { to: href, linkText: href === '/connect' ? 'Connect GitHub' : 'Set it up' }
    case 'quality':
      return { to: href, linkText: 'Open Fixes' }
  }
}
