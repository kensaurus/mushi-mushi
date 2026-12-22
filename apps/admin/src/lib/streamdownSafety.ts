/**
 * FILE: apps/admin/src/lib/streamdownSafety.ts
 * PURPOSE: Which addresses Markdown the console did not write may use:
 *          web and mail links, and no picture at all (SafeMarkdown.tsx).
 */

import type { LinkSafetyConfig, UrlTransform } from 'streamdown'

const LINK_PREFIXES = ['https://', 'http://', 'mailto:'] as const

function startsWithAllowed(url: string, prefixes: readonly string[]): boolean {
  const trimmed = url.trim()
  if (!trimmed || trimmed.startsWith('#') || /^\/(?![/\\])/.test(trimmed)) return true // our own paths; "//host" is another site
  return prefixes.some((p) => trimmed.toLowerCase().startsWith(p))
}

/** Confirm external navigations before opening (Streamdown linkSafety modal). */
export const STREAMDOWN_LINK_SAFETY: LinkSafetyConfig = {
  enabled: true,
  onLinkCheck: (url) => startsWithAllowed(url, LINK_PREFIXES),
}

/**
 * Drop every picture address, and javascript:, data: and odd schemes from links.
 * Streamdown passes the raw URL through this hook before writing attributes.
 */
export const streamdownUrlTransform: UrlTransform = (url, key, _node) => {
  const value = String(url ?? '')
  return key !== 'src' && key !== 'poster' && key !== 'srcSet' && startsWithAllowed(value, LINK_PREFIXES) ? value : ''
}
