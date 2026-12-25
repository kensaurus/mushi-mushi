/**
 * FILE: apps/admin/src/components/ProjectFavicon.tsx
 * PURPOSE: Project avatar for the switcher + project list — shows the
 *          monitored app's real favicon when we know its origin, otherwise
 *          a deterministic initials chip so two projects are still
 *          distinguishable at a glance.
 */

import { useCallback, useEffect, useState } from 'react'
import {
  isLikelyGenericFavicon,
  isUntrustedFaviconUrl,
  projectFaviconUrlCandidates,
  resolveProjectDomain,
  type ProjectFaviconSource,
} from '@mushi-mushi/core'
import { projectInitials, projectInitialsChipClass } from '../lib/resolveProjectDomain'
import { RESOLVED_PUBLIC_ORIGIN } from '../lib/env'

/** The host of MUSHI_PUBLIC_ORIGIN: img-src allows it and its subdomains. */
const PUBLIC_HOST = (() => {
  try {
    return new URL(RESOLVED_PUBLIC_ORIGIN).hostname.toLowerCase()
  } catch {
    return null
  }
})()

/**
 * The console's CSP (scripts/cloudfront-mushi-spa-response.js, img-src) only
 * allows self + supabase/google/github-avatar hosts. First-party favicon
 * candidates on other origins (e.g. a monitored app's vercel.app domain) can
 * never load here — attempting them just spams the console with CSP
 * violations before the initials fallback kicks in. Filter them up front.
 * Keep this list in sync with the CloudFront function's img-src directive.
 */
/** @internal Exported for tests only. */
export function isCspLoadableImageUrl(url: string): boolean {
  try {
    const u = new URL(url, window.location.href)
    if (u.protocol === 'data:' || u.protocol === 'blob:') return true
    if (u.origin === window.location.origin) return true
    const host = u.hostname.toLowerCase()
    return (
      host.endsWith('.supabase.co') ||
      host === 'www.google.com' ||
      host.endsWith('.googleusercontent.com') ||
      host === 'avatars.githubusercontent.com' ||
      // The public Mushi origin's host (MUSHI_PUBLIC_ORIGIN) and its subdomains:
      // img-src allows both, so their icons load. Missing here, those apps showed
      // initials instead of their favicon (2026-10-29; the host itself 2026-12-20).
      (u.protocol === 'https:' && PUBLIC_HOST !== null && (host === PUBLIC_HOST || host.endsWith(`.${PUBLIC_HOST}`))) ||
      // App Store icons (projects.icon_url from _shared/app-icon.ts).
      host.endsWith('.mzstatic.com')
    )
  } catch {
    return false
  }
}

interface ProjectFaviconProps extends ProjectFaviconSource {
  /** Inner icon size — chip wrapper is size + 8px. Default 16. */
  size?: number
  className?: string
}

export function ProjectFavicon({
  size = 16,
  className = '',
  icon_url,
  ...source
}: ProjectFaviconProps) {
  const domain = resolveProjectDomain({ ...source, icon_url })
  const chipSize = size + 8

  // The app's own icon first, then its site favicons: core returns only
  // icon_url when one is set, so a broken store URL would skip the favicon.
  const iconFirst = icon_url?.trim() ? [icon_url.trim()] : []
  const candidates = [...new Set([...iconFirst, ...projectFaviconUrlCandidates(source, Math.max(32, size * 2))])]
    .filter(isCspLoadableImageUrl)

  const [candidateIndex, setCandidateIndex] = useState(0)
  const [exhausted, setExhausted] = useState(false)

  useEffect(() => {
    setCandidateIndex(0)
    setExhausted(false)
  }, [domain, icon_url, source.project_id, candidates.length])

  const advance = useCallback(() => {
    setCandidateIndex((i) => {
      if (i + 1 < candidates.length) return i + 1
      setExhausted(true)
      return i
    })
  }, [candidates.length])

  const src = candidates[candidateIndex]

  if (!candidates.length || exhausted) {
    const initials = projectInitials(source.project_name)
    const theme = projectInitialsChipClass(source.project_id)
    return (
      <span
        aria-hidden="true"
        title={domain ? `${source.project_name} (favicon unavailable)` : source.project_name}
        className={`shrink-0 inline-flex items-center justify-center rounded-md font-semibold leading-none ${theme} ${className}`}
        style={{ width: chipSize, height: chipSize, fontSize: Math.min(14, Math.max(9, size - 7)) }}
      >
        {initials}
      </span>
    )
  }

  return (
    <span
      aria-hidden="true"
      className={`shrink-0 inline-flex items-center justify-center rounded-md overflow-hidden border border-edge-subtle/70 bg-white ${className}`}
      style={{ width: chipSize, height: chipSize }}
      title={domain ?? source.project_name}
    >
      <img
        key={src}
        src={src}
        // An app icon fills its tile; a favicon sits inside it.
        width={src === iconFirst[0] ? chipSize : size}
        height={src === iconFirst[0] ? chipSize : size}
        // Decorative: the icon always sits beside the app's name, inside an aria-hidden tile. An
        // alt of "<app> icon" read into the app switcher's visible text ("mushi-mushi icon
        // mushi-mushi"), so its name no longer matched (Screens axe check, walk r9).
        alt=""
        draggable={false}
        referrerPolicy="no-referrer"
        onError={advance}
        onLoad={(e) => {
          const img = e.currentTarget;
          if (isUntrustedFaviconUrl(img.src) || isLikelyGenericFavicon(img)) advance();
        }}
      />
    </span>
  )
}
