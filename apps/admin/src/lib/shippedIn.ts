/**
 * FILE: apps/admin/src/lib/shippedIn.ts
 * PURPOSE: A fix whose own PR closed without merging, because its change
 *          shipped inside another merged PR (a batch folded by hand), F1
 *          2026-12-04. "Shipped in PR #N" (POST /v1/admin/fixes/:id/refresh-ci
 *          { shippedIn }) links it; the server checks #N is merged and names
 *          the fix, then records merged_via_pr_number.
 *
 * The form is offered on the report page and the fix row whatever the
 * report's status is: a report marked fixed by hand (or still "fixing") had
 * no way to say which PR shipped its fix.
 */

import { isGithubUrl } from './githubUrl'

export interface ShippedInFields {
  pr_url?: string | null
  pr_state?: string | null
  merged_at?: string | null
  merged_via_pr_number?: number | null
  merged_via_pr_url?: string | null
  created_at?: string | null
  started_at?: string | null
}

/** The merged PR this fix shipped in, once recorded; null before. */
export function shippedInPr(fix: ShippedInFields): { number: number; url: string | null } | null {
  const n = fix.merged_via_pr_number
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n <= 0) return null
  return { number: n, url: isGithubUrl(fix.merged_via_pr_url) ? (fix.merged_via_pr_url as string) : null }
}

/** The fix's own PR closed without merging and no PR is recorded as shipping it. */
export function canLinkShippedIn(fix: ShippedInFields): boolean {
  return Boolean(fix.pr_url) && fix.pr_state === 'closed' && !fix.merged_at && shippedInPr(fix) == null
}

function startedMs(a: ShippedInFields): number {
  const t = Date.parse(a.created_at ?? a.started_at ?? '')
  return Number.isFinite(t) ? t : 0
}

/**
 * What the report page says about a fix shipped elsewhere: the attempt that
 * shipped in another PR, or else the attempt to link. Only the report's
 * newest PR can be linked, and only while none of its fixes is merged (the
 * server refuses a second merged fix for one report).
 */
export function reportShippedIn<T extends ShippedInFields>(attempts: ReadonlyArray<T> | null | undefined): { shipped: T | null; linkable: T | null } {
  const list = [...(attempts ?? [])]
  const shipped = list.find((a) => shippedInPr(a) != null) ?? null
  if (shipped) return { shipped, linkable: null }
  if (list.some((a) => Boolean(a.merged_at) || a.pr_state === 'merged')) return { shipped: null, linkable: null }
  const newestPr = list.filter((a) => Boolean(a.pr_url)).sort((a, b) => startedMs(b) - startedMs(a))[0]
  return { shipped: null, linkable: newestPr && canLinkShippedIn(newestPr) ? newestPr : null }
}
