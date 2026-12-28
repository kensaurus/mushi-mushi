/**
 * FILE: apps/admin/src/components/reports/bugStory.ts
 * PURPOSE: "What is going on" in the bug panel, without saying a thing twice. The diagnosis writes a
 *          summary as "what — the same with more detail", and the description often repeats both, so
 *          each part is kept only when at least half of its words are new to the title and what is
 *          already shown.
 */

import { trackerIdLast } from '../../lib/format'
import type { ReportRow } from './types'

/** Two parts are a paragraph; the full report has the rest. */
const MAX_PARTS = 2
const NEW_ENOUGH = 0.5

/** A text's words of four letters or more, by their first five, so "segfaults" matches "segfaulted". */
function keyWords(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).map((w) => w.slice(0, 5)))
}

/** A sentence cut from the middle of one starts with a capital; a name such as useEffect or iPhone stays as written. */
export function sentenceStart(text: string): string {
  return /^\p{Ll}+[\s,]/u.test(text) ? text.charAt(0).toUpperCase() + text.slice(1) : text
}

/** A finding often opens with a line that is its title. */
function withoutTitleLine(text: string, title: string): string {
  const [first, ...rest] = text.split('\n')
  return rest.length > 0 && first!.trim().toLowerCase() === title.trim().toLowerCase() ? rest.join('\n').trim() : text
}

/** Null when the title already says it all. */
export function bugStory(row: Pick<ReportRow, 'title' | 'summary' | 'description'>, shownTitle: string): string | null {
  const said = keyWords(shownTitle)
  const out: string[] = []
  for (const part of [row.summary, row.description].flatMap((t) => trackerIdLast(withoutTitleLine(t?.trim() ?? '', shownTitle)).split(/\s+—\s+/))) {
    const words = keyWords(part)
    const fresh = [...words].filter((w) => !said.has(w))
    if (out.length === MAX_PARTS || words.size === 0 || fresh.length / words.size < NEW_ENOUGH) continue
    for (const w of fresh) said.add(w)
    out.push(/(?:[.!?…。]|```)$/.test(part) ? part : /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}/u.test(part) ? `${part}。` : `${part}.`)
  }
  return sentenceStart(out.join(' ')) || null
}

export type StoryPart = { text: string; code?: undefined; language?: undefined } | { code: string; language: string; text?: undefined }

/** The story as it was written: its paragraphs, and the code between them. */
export function storyParts(story: string): StoryPart[] {
  return story.split('```').flatMap((piece, i, all): StoryPart[] => {
    // Every second piece is code; one that was never closed stays text.
    if (i % 2 === 1 && i < all.length - 1) {
      const cut = piece.indexOf('\n')
      return [{ code: piece.slice(cut + 1).trimEnd(), language: (cut > 0 && piece.slice(0, cut).trim()) || 'text' }]
    }
    return piece.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((text) => ({ text }))
  })
}
