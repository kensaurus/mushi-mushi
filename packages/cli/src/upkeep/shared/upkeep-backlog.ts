/**
 * FILE: packages/server/supabase/functions/_shared/upkeep-backlog.ts
 * PURPOSE: The open rows of a project's backlog file, and whether a change closes one of them and nothing
 *          else (ADR 0161). Whether the row is really done is shown by a commit (already-fixed-proof.ts).
 *
 *          packages/cli/src/upkeep/shared/ holds this file byte for byte (upkeep.test.ts compares them).
 *
 * A row is text somebody wrote: only its id, its line and a fingerprint leave this file, never its words,
 * except to the caller that looks up the files it names.
 *
 * Pure: no packages, no network, no files.
 */

export interface BacklogRow {
  /** The id in its first columns; null for a row that has none, such as a checkbox. */
  id: string | null
  /** Tells rows without an id apart. */
  print: string
  /** From 1. */
  line: number
  text: string
}

const ID_COLUMN = /^(?:id|#|key|ticket id|no\.?)$/
const STATUS_COLUMN = /^(?:status|state)$/
/** A table with such a column lists what was done. */
const DONE_COLUMN = /^(?:closed|done|resolved|completed|evidence|closed on|done on)$/
const DONE_STATUS = /^\W*(?:done|closed|fixed|resolved|completed?|shipped|cancell?ed|dropped|won'?t|obsolete|duplicate|✅|☑)/iu
const ROW_ID = /^[\p{L}\p{N}_.#-]{1,60}$/u

const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim())
/** `[BL-1](x)`, `**BL-1**` and `` `BL-1` `` are all BL-1. */
const bare = (cell: string) => cell.replace(/^\[([^\]]*)\]\([^)]*\)$/, '$1').replace(/^[`*_]+|[`*_]+$/g, '').trim()

/** A short fingerprint (FNV-1a, twice): it tells rows apart, it protects nothing. */
function fingerprint(text: string): string {
  const s = text.replace(/\s+/g, ' ').trim()
  return [0x811c9dc5, 0x01000193]
    .map((seed) => {
      let h = seed
      for (const c of s) h = Math.imul(h ^ c.codePointAt(0)!, 0x01000193) >>> 0
      return h.toString(16).padStart(8, '0')
    })
    .join('')
}

/** Open checkboxes, and rows of tables that have an id column, unless their status or their table says they are done. */
export function openRows(markdown: string): BacklogRow[] {
  const lines = markdown.split(/\r?\n/)
  const out: BacklogRow[] = []
  let fence = false
  let table: { id: number; status: number; done: boolean } | null = null
  lines.forEach((l, i) => {
    if (/^\s*(?:```|~~~)/.test(l)) fence = !fence
    if (fence) return
    const add = (id: string | null, text: string) => out.push({ id, print: fingerprint(text), line: i + 1, text })
    const box = /^\s*(?:[-*+]|\d+[.)])\s+\[ \]\s+(\S.*)$/.exec(l)
    if (box) add(null, box[1]!)
    if (!l.trim().startsWith('|')) {
      table = null
      return
    }
    const c = cells(l)
    if (/^[|\s:-]+$/.test(l) && l.includes('-')) {
      const head = cells(lines[i - 1] ?? '').map((h) => bare(h).toLowerCase())
      table = { id: head.findIndex((h) => ID_COLUMN.test(h)), status: head.findIndex((h) => STATUS_COLUMN.test(h)), done: head.some((h) => DONE_COLUMN.test(h)) }
      return
    }
    if (!table || table.id < 0 || table.done) return
    const id = bare(c[table.id] ?? '')
    if (!ROW_ID.test(id)) return
    if (table.status >= 0 && DONE_STATUS.test(bare(c[table.status] ?? ''))) return
    add(id, l)
  })
  return out
}

/** The item's row: by its id, or by its fingerprint when it has none. */
export function rowOf(rows: readonly BacklogRow[], item: { names: readonly string[]; hash?: string | null }): BacklogRow | null {
  return rows.find((r) => (item.names.length > 0 ? r.id === item.names[0] : r.id === null && r.print === item.hash)) ?? null
}

/** At most: the row in its new place, with a line or two around it. */
const MAX_ADDED = 3

/**
 * Whether the file after the change is the file before it with this one row closed. `added` holds the new
 * lines, where the commit that did the work has to be named.
 */
export function closesOnly(row: BacklogRow, before: string, after: string): { ok: true; added: string[] } | { ok: false; reason: string } {
  const rest = before.split(/\r?\n/).filter((_, i) => i !== row.line - 1)
  const added: string[] = []
  let at = 0
  for (const l of after.split(/\r?\n/)) {
    if (at < rest.length && l === rest[at]) at++
    else if (l.trim()) added.push(l)
  }
  if (at < rest.length) return { ok: false, reason: 'It changes other lines of the backlog too.' }
  if (added.length > MAX_ADDED) return { ok: false, reason: `It adds ${added.length} lines to the backlog. Closing one row takes at most ${MAX_ADDED}.` }
  // Compared one by one: a line put into a table ends it, and the rows below would no longer count.
  const had = openRows(before).filter((r) => r.line !== row.line).map((r) => r.print)
  const now = openRows(after).map((r) => r.print)
  if (had.length !== now.length || had.some((r, i) => r !== now[i])) return { ok: false, reason: 'The row is still open, or the change opens or hides another one.' }
  return { ok: true, added }
}
