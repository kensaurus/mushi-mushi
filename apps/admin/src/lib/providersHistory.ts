/** The History tab of /providers: route and account changes as rows, their diffs in plain words, and folded runs. */

import type { ProviderChange, RouteChange } from './kensaurusOpsTypes'

const featureLabel = (feature: string) => (feature === '*' ? 'default' : feature)

// ── history ─────────────────────────────────────────────────────────────────

export interface HistoryRow {
  id: string
  at: string
  actor: string
  op: 'INSERT' | 'UPDATE' | 'DELETE'
  kind: 'route' | 'provider'
  subject: string
  diff: Array<{ field: string; before: string; after: string }>
}

/** Stamps that change on every write; never a diff line. */
const STAMP_FIELDS = new Set(['updated_at', 'updated_by', 'provider_state'])

function show(v: unknown): string {
  if (v === undefined || v === null) return '—'
  return typeof v === 'object' ? JSON.stringify(v) : String(v)
}

/**
 * The fields that differ between before and after, stamps left out.
 * @internal Exported for tests.
 */
export function diffFields(before: Record<string, unknown> | null, after: Record<string, unknown> | null): HistoryRow['diff'] {
  const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])].filter((k) => !STAMP_FIELDS.has(k))
  return keys.flatMap((field) => {
    const b = show(before?.[field])
    const a = show(after?.[field])
    return b === a ? [] : [{ field, before: b, after: a }]
  })
}

/**
 * "console:<uuid>" → "console:1a2b3c4d"; migration and other labels as they are.
 * @internal Exported for tests.
 */
export function actorLabel(actor: string | null): string {
  if (!actor) return 'unknown'
  const m = /^([a-z][a-z0-9-]*):([0-9a-f]{8})[0-9a-f-]{28}$/i.exec(actor)
  return m ? `${m[1]}:${m[2]}` : actor
}

/** Route and account changes merged, newest first. */
export function buildHistory(routes: readonly RouteChange[], providers: readonly ProviderChange[]): HistoryRow[] {
  const rows: HistoryRow[] = [
    ...routes.map((c) => ({
      id: `r${c.id}`,
      at: c.changed_at,
      actor: actorLabel(c.changed_by),
      op: c.op,
      kind: 'route' as const,
      subject: `${c.app} › ${featureLabel(c.feature)} › #${c.priority}`,
      diff: diffFields(c.before as Record<string, unknown> | null, c.after as Record<string, unknown> | null),
    })),
    ...providers.map((c) => ({
      id: `p${c.id}`,
      at: c.changed_at,
      actor: actorLabel(c.changed_by),
      op: c.op,
      kind: 'provider' as const,
      subject: c.account_id,
      diff: diffFields(c.before, c.after),
    })),
  ]
  return rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.id.localeCompare(a.id))
}

export type HistoryItem =
  | { type: 'row'; row: HistoryRow }
  | { type: 'group'; id: string; actor: string; op: HistoryRow['op']; kind: HistoryRow['kind']; rows: HistoryRow[] }
  /** The same change by one actor on several rows ("effort: low added" on four routes). */
  | { type: 'same'; id: string; actor: string; kind: HistoryRow['kind']; changes: string[]; rows: HistoryRow[] }

function parseObject(v: string): Record<string, unknown> | null {
  if (!v.startsWith('{')) return null
  try {
    const o = JSON.parse(v) as unknown
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** `{ thinking: { type: 'disabled' } }` → { 'thinking.type': 'disabled' }. */
function flatten(o: Record<string, unknown>, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(o)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(out, flatten(v as Record<string, unknown>, key))
    else out[key] = show(v)
  }
  return out
}

/**
 * A row's changes in plain words, one per changed value: "effort: low added", "model: gpt-6 →
 * gpt-6-luna", "turned on". Raw JSON struck through (`{"thinking":…}` → `{"effort":"low",…}`) said
 * the same thing in a way nobody reads, and cut off at 390 (2026-11-18).
 */
export function plainChanges(row: Pick<HistoryRow, 'op' | 'diff'>): string[] {
  return row.diff.flatMap((d) => {
    if (row.op === 'INSERT') return [`${d.field}: ${d.after}`]
    if (row.op === 'DELETE') return [`${d.field}: ${d.before}`]
    if (d.field === 'enabled' && (d.after === 'true' || d.after === 'false')) return [d.after === 'true' ? 'turned on' : 'turned off']
    const b = parseObject(d.before)
    const a = parseObject(d.after)
    if (b || a) {
      const fb = b ? flatten(b) : {}
      const fa = a ? flatten(a) : {}
      const keys = [...new Set([...Object.keys(fb), ...Object.keys(fa)])]
      return keys.flatMap((k) => {
        if (!(k in fb)) return [`${k}: ${fa[k]} added`]
        if (!(k in fa)) return [`${k}: ${fb[k]} removed`]
        return fb[k] === fa[k] ? [] : [`${k}: ${fb[k]} → ${fa[k]}`]
      })
    }
    return [`${d.field}: ${d.before} → ${d.after}`]
  })
}

/**
 * Runs of `minRun`+ adds or deletes by the same actor on the same kind (a migration that adds
 * nine routes) fold into one item, so the list shows "migration added 9 routes" instead of nine
 * near-identical rows of raw values. Changes stay one row each: their diffs differ.
 */
export function groupHistory(rows: readonly HistoryRow[], minRun = 3): HistoryItem[] {
  const out: HistoryItem[] = []
  let i = 0
  while (i < rows.length) {
    const r = rows[i]!
    // Two or more changes in a row by one actor that change the same thing the same way fold too.
    if (r.op === 'UPDATE') {
      const changes = plainChanges(r)
      const sig = changes.join('\n')
      let k = i + 1
      while (sig && k < rows.length && rows[k]!.op === 'UPDATE' && rows[k]!.actor === r.actor && rows[k]!.kind === r.kind && plainChanges(rows[k]!).join('\n') === sig) k++
      if (sig && k - i >= 2) {
        out.push({ type: 'same', id: `s-${r.id}`, actor: r.actor, kind: r.kind, changes, rows: rows.slice(i, k) })
        i = k
        continue
      }
    }
    let j = i + 1
    if (r.op !== 'UPDATE') while (j < rows.length && rows[j]!.op === r.op && rows[j]!.actor === r.actor && rows[j]!.kind === r.kind) j++
    if (j - i >= minRun) {
      out.push({ type: 'group', id: `g-${r.id}`, actor: r.actor, op: r.op, kind: r.kind, rows: rows.slice(i, j) })
      i = j
    } else {
      out.push({ type: 'row', row: r })
      i++
    }
  }
  return out
}
