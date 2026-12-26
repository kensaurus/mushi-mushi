/**
 * FILE: apps/admin/src/lib/signalWords.ts
 * PURPOSE: A click signal in words. Sentry titles one "Rage click: 7x on button[Add to basket] at /basket";
 *          a person reads '7 rage clicks on "Add to basket"' and the page.
 */

const CLICKS_RE = /^(rage|dead) (click|tap)s?:\s*(\d+)x\s+on\s+(.+?)(?:\s+at\s+(\S+))?(?:\s+in\s|\s*\(|$)/i

/** An element with no name of its own. */
const TAG_WORDS: Readonly<Record<string, string>> = { a: 'a link', button: 'a button', img: 'an image', input: 'a field', select: 'a field', textarea: 'a field' }

/** `button[Play].inline-flex` is "Play"; `button.inline-flex` is a button. */
function elementWords(selector: string): string {
  const [, tag, inside] = /^([\w-]*)(?:\[([^\]]+)\])?/.exec(selector) ?? []
  const attribute = /^([\w-]+)=["']?(.*?)["']?$/.exec(inside ?? '')
  const name = !attribute ? inside : /^(aria-label|title|alt)$/i.test(attribute[1]!) ? attribute[2] : null
  return name?.trim() ? `"${name.trim()}"` : (TAG_WORDS[tag?.toLowerCase() ?? ''] ?? 'a part of the page')
}

export interface ClickSignal {
  clicks: number
  page: string | null
  /** '7 rage clicks on "Add to basket"', for this many clicks. */
  words: (clicks: number) => string
}

/** What a click signal's title says; null for any other text. */
export function clickSignal(text: string | null | undefined): ClickSignal | null {
  const m = CLICKS_RE.exec((text ?? '').trim())
  if (!m) return null
  const what = elementWords(m[4]!.trim())
  return {
    clicks: Number(m[3]),
    page: m[5] ?? null,
    words: (n) => `${n} ${m[1]!.toLowerCase()} ${m[2]!.toLowerCase()}${n === 1 ? '' : 's'} on ${what}`,
  }
}
