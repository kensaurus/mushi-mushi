/**
 * FILE: apps/admin/src/lib/useDocumentTitle.ts
 * PURPOSE: Keep `document.title` in sync with the active page, using the
 *          existing `pageContext` registry as the authoritative source
 *          and navRegistry-derived route labels as the fallback for pages
 *          that haven't (yet) opted into `usePublishPageContext`.
 *
 *          Title shape (composed):
 *
 *            ${contextTitle} — Mushi Mushi   (contextTitle is "Page · App", clipped at 60)
 *
 *          Route fallbacks come from `routeChromeLabel()` in navRegistry.ts
 *          so sidebar / palette / tab labels never drift. A URL that is not
 *          a page is titled "Page not found" instead of the product sentence.
 *
 *          Call this exactly once, from `<Layout>`.
 */

import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { routeChromeLabel } from './navRegistry'
import { hubViewLabel } from './pageHubs'
import { usePageContext } from './pageContext'
import { APP_NAME, SERVER_NAME } from './serverName'

const DEFAULT_TITLE = SERVER_NAME ? APP_NAME : 'Mushi Mushi — the bug button for apps built with AI'

/** The route's sidebar name, plus the hub view when it is not the first ("Team · Billing"). */
function fallbackTitle(pathname: string, search: string): string | null {
  const page = routeChromeLabel(pathname, search)
  const view = page ? hubViewLabel(pathname, search) : null
  return page && view && view !== page ? `${page} · ${view}` : page
}

/** Longest page part a tab shows before the browser cuts it; a report title is clipped here. */
const MAX_PAGE_PART = 60

/**
 * "Page · App — Mushi Mushi". The page's live summary is never part of the title: it
 * went stale between renders, ran to whole sentences, and disagreed with the page body
 * (scorecard 2026-12-02). The summary still feeds Ask Mushi and the favicon badge.
 */
function composeTitle(primary: string | null): string {
  const page = primary?.replace(/\s+/g, ' ').trim()
  if (!page) return DEFAULT_TITLE
  const clipped = page.length > MAX_PAGE_PART ? `${page.slice(0, MAX_PAGE_PART - 1).trimEnd()}…` : page
  return `${clipped} — ${APP_NAME}`
}

/**
 * Subscribe to pageContext + route and keep `document.title` updated.
 *
 * Writes are coalesced into a single rAF callback per change so rapid
 * summary updates (e.g. typing in a filter) can't thrash the title and
 * trigger the browser's tab-title animation repeatedly. On unmount we
 * restore the document default.
 */
export function useDocumentTitle(): void {
  const ctx = usePageContext()
  const { pathname, search } = useLocation()
  const frameRef = useRef<number | null>(null)

  useEffect(() => {
    // Prefer the publisher's title only when its `route` matches the
    // current pathname — this guards against a brief stale frame right
    // after navigation where the old page's context is still resident.
    const ctxMatches = ctx && (ctx.route === pathname || pathname.startsWith(ctx.route + '/'))
    const primary = ctxMatches ? ctx.title : fallbackTitle(pathname, search)
    const next = composeTitle(primary)

    if (frameRef.current != null) cancelAnimationFrame(frameRef.current)
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null
      if (document.title !== next) document.title = next
    })

    return () => {
      if (frameRef.current != null) {
        cancelAnimationFrame(frameRef.current)
        frameRef.current = null
      }
    }
  }, [ctx, pathname, search])

  // Restore the document default on unmount of whatever component (Layout)
  // calls this hook. Practically this only runs on full sign-out / route
  // away from the authenticated shell.
  useEffect(() => {
    return () => {
      document.title = DEFAULT_TITLE
    }
  }, [])
}
