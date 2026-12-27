/**
 * Maps each admin docs slug to its showcase asset under /screenshots/.
 * Synced from docs/screenshots/ via scripts/sync-docs-screenshots.mjs.
 */

export interface AdminScreenshotEntry {
  /** Filename inside public/screenshots/. */
  image: string
  /** Optional light-mode pair, when `image` is a dark one. */
  light?: string
  /** Demo clip file stem, when the page has one: DocVideo loads `{video}.webm` / `.mp4` / `-poster.webp`. */
  video?: string
  alt: string
  caption: string
  /** Console address the clip links to, joined with ADMIN_DEMO_BASE. */
  route: string
}

export const ADMIN_DEMO_BASE = 'https://mushi.kensaur.us'

/** Shared SDK dogfood tour — recorded on glot.it (kensaur.us/glot-it). */
export const GLOTIT_DEMO_URL = 'https://kensaur.us/glot-it'

/** Only pages with a picture of today's console. A page without an entry shows none. */
export const ADMIN_SCREENSHOTS: Record<string, AdminScreenshotEntry> = {
  index: {
    image: 'console-bug-light.png',
    alt: 'One bug in the Mushi Mushi console: the five steps on top, how far the bug got, why it broke and what fixes it',
    caption: 'One bug: why it broke, what fixes it, and the merged pull request',
    route: '/reports',
  },
  explore: {
    image: 'code-map-light.png',
    alt: 'Code map, the Layers view: the files of the app in columns for UI, library, backend, tests, config and other',
    caption: 'Your files by layer, with the most linked file of each layer on top',
    route: '/explore',
  },
}

/** Demo clip stem for an admin docs page, or null when it shows its picture. */
export function adminDemoVideo(entry: AdminScreenshotEntry): string | null {
  return entry.video ?? null
}
