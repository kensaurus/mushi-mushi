/**
 * FILE: apps/admin/src/lib/proposedFix.ts
 * PURPOSE: "Proposed fix" in at most three plain sentences (ADR 0075 §4),
 *          written from what a fix attempt already stores: its PR title
 *          (`summary`), the files it changed, the lines it changed and the
 *          first sentence of the agent's explanation (`rationale`).
 *          Deterministic: no model call. The raw explanation stays behind
 *          "Show agent log".
 */

export interface ProposedFixSource {
  summary?: string | null
  rationale?: string | null
  files_changed?: string[] | null
  lines_changed?: number | null
}

/** "fix(button): prevent double submit" → "prevent double submit" */
function stripConventionalPrefix(title: string): string {
  return title.replace(/^[a-z]+(?:\([^)]*\))?!?:\s*/i, '')
}

function sentence(text: string): string {
  const t = text.trim().replace(/\s+/g, ' ')
  if (!t) return ''
  const capped = t.charAt(0).toUpperCase() + t.slice(1)
  return /[.!?]$/.test(capped) ? capped : `${capped}.`
}

function baseName(path: string): string {
  const parts = path.split('/')
  return parts[parts.length - 1] || path
}

function listFiles(files: string[]): string {
  const names = files.map(baseName)
  if (names.length === 1) return names[0]!
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`
}

/** The first sentence of the agent's explanation, without markdown marks, at most 200 characters. */
function firstSentence(text: string): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#*_`>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!plain) return ''
  const m = plain.match(/^(.{20,}?[.!?])(?:\s|$)/)
  const first = m ? m[1]! : plain
  return first.length > 200 ? `${first.slice(0, 197).trimEnd()}…` : first
}

export function proposedFixSentences(a: ProposedFixSource | null | undefined): string[] {
  if (!a) return []
  const out: string[] = []
  const title = a.summary?.trim() ? sentence(stripConventionalPrefix(a.summary)) : ''
  if (title) out.push(title)

  const files = (a.files_changed ?? []).filter((f) => typeof f === 'string' && f.trim())
  const lines = typeof a.lines_changed === 'number' && a.lines_changed > 0 ? a.lines_changed : null
  if (files.length > 0) {
    const n = `${files.length} file${files.length === 1 ? '' : 's'}`
    out.push(`Changes ${n} (${listFiles(files)})${lines ? `, ${lines} line${lines === 1 ? '' : 's'}` : ''}.`)
  }

  const why = a.rationale ? firstSentence(a.rationale) : ''
  if (why && out.length < 3) out.push(sentence(why))
  return out.slice(0, 3)
}
