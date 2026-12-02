/**
 * FILE: apps/docs/lib/theme.ts
 * PURPOSE: The docs and landing theme: light on a first visit whatever the OS
 *          prefers; an explicit Light / Dark / System choice persists.
 *
 * Same contract as the console (apps/admin/src/lib/useTheme.ts): localStorage
 * key `mushi:theme:v1`, raw values `light` | `dark` | `system`, and
 * `data-theme` on <html>. While the console still runs at
 * kensaur.us/mushi-mushi/admin it shares this origin, so a choice made in one
 * carries to the other. `class` stays as well: Nextra's CSS and the Tailwind
 * `dark:` variant key off `.dark`.
 *
 * Why not Nextra's default key `theme`: kensaur.us serves several apps on one
 * origin, and a bare `theme` may hold another app's choice. It is not migrated
 * for the same reason; nobody can tell whose choice it was.
 *
 * next-themes writes its no-flash script inline in <head>; the docs CSP build
 * step (scripts/docs-csp-hashes.mjs) hashes it into each page's policy.
 */

export const THEME_STORAGE_KEY = 'mushi:theme:v1'

export const DOCS_NEXT_THEMES = {
  defaultTheme: 'light',
  storageKey: THEME_STORAGE_KEY,
  attribute: ['class', 'data-theme'],
} satisfies {
  defaultTheme: 'light' | 'dark' | 'system'
  storageKey: string
  attribute: Array<'class' | `data-${string}`>
}
