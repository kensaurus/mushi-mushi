/**
 * FILE: packages/server/supabase/functions/_shared/clip-text.ts
 * PURPOSE: Shorten text a person reads (an agent's answer) to at most `max` characters at a sentence
 *          end, else at a word, with "…". Never inside a code span: an odd backtick count drops back
 *          to before the open span. Pure, no imports (the api bundle carries it).
 */

/** `text` within `max` characters, "…" included; unchanged when it fits. */
export function clipAtBoundary(text: string, max: number): string {
  if (text.length <= max) return text
  const room = text.slice(0, Math.max(0, max - 1))
  // A sentence end in the last 40% of the room keeps the most whole thought.
  let cut = -1
  for (const m of room.matchAll(/[.!?](?=\s)/g)) if (m.index! >= room.length * 0.6) cut = m.index! + 1
  if (cut < 0) {
    const space = room.lastIndexOf(' ')
    cut = space > room.length * 0.5 ? space : room.length
  }
  let out = room.slice(0, cut).trimEnd()
  // Inside an open code span: end before it.
  if ((out.match(/`/g) ?? []).length % 2 === 1) out = out.slice(0, out.lastIndexOf('`')).trimEnd()
  return `${out}…`
}
