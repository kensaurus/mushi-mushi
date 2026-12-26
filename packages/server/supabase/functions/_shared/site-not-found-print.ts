/** The fingerprint of a site's own not-found page, and whether a page matches it. Pure, no imports. */

// ── The site's own not-found page, by fingerprint ───────────────────────────

/**
 * What the site shows for an address it does not have: one random address is
 * opened per check (Mushi's own traffic, like every capture), and every page
 * is compared with it. A custom not-found page ("You wandered off the path",
 * glot.it 5 Dec 2026) is caught with no wording rule; siteNotFound stays the
 * fallback when the probe found nothing to compare.
 */
export interface NotFoundPrint {
  title: string
  heading: string
  /** visibleTextHash of its text, the probed path taken out. */
  textHash: string | null
  /** shotHashOfBytes of its picture (exact bytes; a perceptual hash needs a PNG decoder the edge has no CPU for). */
  shotHash: string | null
}

/** Pure: the random address a check opens to see the site's not-found page. */
export function notFoundProbeUrl(base: string, random: string): string {
  const u = new URL(base)
  u.pathname = `${u.pathname.replace(/\/+$/, '')}/__mushi_nf_${random.replace(/[^a-z0-9]/gi, '').slice(0, 16)}`
  u.search = ''
  u.hash = ''
  return u.toString()
}

/** FNV-1a, 32 bit, as 8 hex digits. */
function fnv(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

/**
 * Pure: a hash of a page's visible text that is the same for two showings of
 * one not-found page: lower case, the page's own address taken out (many
 * echo it: "No page at /x"), digits and spacing folded. Null for a page with
 * almost no text, which says nothing.
 */
export function visibleTextHash(text: string, path?: string | null): string | null {
  let t = text.toLowerCase()
  if (path) {
    for (const p of new Set([path, path.replace(/\/+$/, ''), safeDecode(path)].filter((x) => x.length > 1))) t = t.split(p.toLowerCase()).join(' ')
  }
  t = t.replace(/\d+/g, '0').replace(/\s+/g, ' ').trim().slice(0, 4000)
  return t.length >= 24 ? fnv(t) : null
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** Pure: the probe's fingerprint from its facts and picture hash. */
export function notFoundFingerprint(input: { title?: string | null; headings?: readonly string[] | null; text: string; path: string; shotHash?: string | null }): NotFoundPrint {
  return {
    title: (input.title ?? '').trim().slice(0, 200),
    heading: (input.headings?.[0] ?? '').trim().slice(0, 200),
    textHash: visibleTextHash(input.text, input.path),
    shotHash: input.shotHash ?? null,
  }
}

/**
 * Pure: the page is the site's not-found page: the same picture, or the same
 * text, or the same title and first heading as the probe's. A heading that
 * only repeats the title (a logo, the site's name) is not enough on its own.
 */
export function matchesNotFound(print: NotFoundPrint | null | undefined, page: { title?: string | null; headings?: readonly string[] | null; text: string; path: string; shotHash?: string | null }): boolean {
  if (!print) return false
  if (print.shotHash && page.shotHash && print.shotHash === page.shotHash) return true
  const textHash = visibleTextHash(page.text, page.path)
  if (print.textHash && textHash && print.textHash === textHash) return true
  const title = (page.title ?? '').trim()
  const heading = (page.headings?.[0] ?? '').trim()
  return !!print.heading && print.heading !== print.title && heading === print.heading && title === print.title
}

/**
 * Pure: the probe's fingerprint less whatever the app's own address shares
 * with it. A single-page app with one static title and the same first heading
 * on every page ("Shop" / "Shop menu") would otherwise mark every page not
 * found. The address is captured first, alone, so later pages meet only what
 * is truly the not-found page's own. Null when nothing is left to compare.
 */
export function trimNotFoundPrint(print: NotFoundPrint, address: NotFoundPrint): NotFoundPrint | null {
  const out: NotFoundPrint = {
    title: print.title,
    heading: print.heading && print.heading === address.heading && print.title === address.title ? '' : print.heading,
    textHash: print.textHash && print.textHash === address.textHash ? null : print.textHash,
    shotHash: print.shotHash && print.shotHash === address.shotHash ? null : print.shotHash,
  }
  return out.heading || out.textHash || out.shotHash ? out : null
}
