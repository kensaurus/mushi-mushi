/**
 * FILE: apps/admin/src/components/CopyViewLinkButton.tsx
 * PURPOSE: One-click share for the current filtered admin view.
 *
 * A compact chrome button: link glyph plus the same sentence as its name
 * ("Copy link to this page", or "Copy link to this filtered view" when the
 * URL has a filter). A short "Copy link" left that filtered-view control
 * unexplained (Mushi report 946aacd7; the icon-only form was 3d5c1f99).
 * We flip to a check + "Copied" in green for ~1.5s on success.
 * `whitespace-nowrap` + `shrink-0` keep the label on one line and the target
 * at full size in crowded headers (the old wide pill wrapped there); the
 * header's action row wraps instead, so on a phone help + Copy link move to
 * their own line. CopyViewLinkButton.browser.test.tsx measures this in
 * Chromium at 320–1024px.
 */

import { useState } from 'react'
import { useToast } from '../lib/toast'
import { currentAdminViewUrl } from '../lib/reportUrl'
import { Tooltip } from './ui'

/** Scope params pick the app or team; anything else in the query is a filter or a chosen view. */
const SCOPE_PARAMS = new Set(['project', 'org'])

/**
 * @internal Exported for tests.
 * The label says "filtered view" only when the URL carries one: pages without filters offered to copy
 * "this filtered view" (scorecard 2026-12-03).
 */
export function copyLinkLabel(search: string): string {
  for (const key of new URLSearchParams(search).keys()) if (!SCOPE_PARAMS.has(key)) return 'Copy link to this filtered view'
  return 'Copy link to this page'
}

export function CopyViewLinkButton() {
  const toast = useToast()
  const [copied, setCopied] = useState(false)
  const label = copyLinkLabel(typeof window === 'undefined' ? '' : window.location.search)

  const copy = async () => {
    const url = currentAdminViewUrl()
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
      toast.success('View link copied', 'Filters, project scope, and focus state are encoded in the URL.')
    } catch {
      toast.error('Could not copy link', url)
    }
  }

  return (
    <Tooltip content={copied ? 'View link copied' : label}>
      <button
        type="button"
        onClick={copy}
        aria-label={copied ? 'View link copied' : label}
        className={`inline-flex h-7 shrink-0 max-sm:h-10 items-center justify-center gap-1 whitespace-nowrap rounded-md px-2 text-xs font-medium border border-edge-subtle bg-surface-raised/60 shadow-card motion-safe:transition-opacity hover:border-brand/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 ${
          copied ? 'text-ok hover:text-ok' : 'text-fg-muted hover:text-fg'
        }`}
      >
        <svg
          width="13"
          height="13"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          aria-hidden="true"
        >
          {copied ? (
            <polyline points="3,8.5 6.5,12 13,4.5" strokeLinecap="round" strokeLinejoin="round" />
          ) : (
            <>
              {/* link / share glyph: chain link with an arrow indicating
                  "outbound URL" — communicates "share this view" better
                  than a plain copy rectangle in this context. */}
              <path d="M6.5 9.5L9.5 6.5" strokeLinecap="round" strokeLinejoin="round" />
              <path
                d="M9 4.5l1.2-1.2a2.5 2.5 0 0 1 3.5 3.5L12.5 8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M7 12l-1.2 1.2a2.5 2.5 0 0 1-3.5-3.5L3.5 8.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </>
          )}
        </svg>
        <span>{copied ? 'Copied' : label}</span>
      </button>
    </Tooltip>
  )
}
