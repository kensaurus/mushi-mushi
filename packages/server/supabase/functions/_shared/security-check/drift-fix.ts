/**
 * FILE: packages/server/supabase/functions/_shared/security-check/drift-fix.ts
 * PURPOSE: "Fix it" on a "made outside your migrations" finding (ADR 0095 amendment
 *          2026-12-05). The fix is Mushi's own migration draft: SQL read from the live
 *          catalog, with the keep / remove choice a person made on the Security page
 *          (decide.ts). A model has nothing to add, and asked to write it, it answered
 *          "needs a person" because its code view had no migrations folder. So the fix
 *          worker writes the draft unchanged as one new migration file, plus the same
 *          file in any folder that mirrors the migrations folder, and opens the PR.
 *
 *          A second try with the same draft after its PR was closed stops with a plain
 *          reason instead of opening the same PR again.
 */

import type { FixOutput } from '../fix-schema.ts'
import { compactDriftDraft } from './check.ts'
import { driftChoices } from './drift.ts'

interface DriftDraft {
  /** The file's text: each object's chosen lines only, as the report shows it. */
  sql: string
  removed: string[]
  kept: string[]
  /** Short stable id of this draft, in the PR title: the same draft reads as the same fix. */
  id: string
}

/** FNV-1a, 32 bits: a stable short id for a draft (not a security hash). */
function shortId(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/** The draft of a drift finding's report, or null for any other report. */
export function driftDraftOf(report: { source?: unknown; environment?: unknown }): DriftDraft | null {
  if (report.source !== 'security_check') return null
  const sc = (report.environment as { securityCheck?: { ruleId?: unknown; migration?: unknown } } | null | undefined)?.securityCheck
  if (!sc || sc.ruleId !== 'live_only' || typeof sc.migration !== 'string' || !sc.migration.trim()) return null
  const choices = driftChoices(sc.migration)
  if (choices.length === 0) return null
  const sql = `${compactDriftDraft(sc.migration).trimEnd()}\n`
  return {
    sql,
    removed: choices.filter((c) => c.choice === 'remove').map((c) => c.target),
    kept: choices.filter((c) => c.choice === 'keep').map((c) => c.target),
    id: shortId(sql),
  }
}

const VERSIONED = /^(\d{4,})_[^/]+\.sql$/

const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
const baseOf = (p: string) => p.slice(p.lastIndexOf('/') + 1)

/**
 * Where the new migration goes, from the repo's file list: the folder holding the most
 * versioned files (`<digits>_name.sql`), a `supabase/migrations` folder first on a tie;
 * every other folder holding at least 90% of the same file names is a mirror and gets
 * the same file. The version is the next free one: now (UTC) in the folder's digit
 * width, or one past the newest when that is not later. Null when the repo has no
 * versioned migrations folder.
 */
export function driftMigrationTargets(paths: readonly string[], now: Date, slug = 'record_live_objects'): { primary: string; mirrors: string[]; version: string } | null {
  const byDir = new Map<string, string[]>()
  for (const p of paths) {
    const m = VERSIONED.exec(baseOf(p))
    if (!m || /(^|\/)(node_modules|vendor|dist|build)\//.test(p)) continue
    const list = byDir.get(dirOf(p)) ?? []
    list.push(baseOf(p))
    byDir.set(dirOf(p), list)
  }
  if (byDir.size === 0) return null
  const dirs = [...byDir.entries()].sort((a, b) => b[1].length - a[1].length || Number(/supabase\/migrations$/.test(b[0])) - Number(/supabase\/migrations$/.test(a[0])) || a[0].localeCompare(b[0]))
  const [primaryDir, primaryFiles] = dirs[0]!
  const names = new Set(primaryFiles)
  const mirrors = names.size >= 5
    ? dirs.slice(1).filter(([, files]) => files.filter((f) => names.has(f)).length >= 0.9 * names.size).map(([d]) => d)
    : []
  const versions = primaryFiles.map((f) => VERSIONED.exec(f)![1]!)
  const width = Math.max(...versions.map((v) => v.length))
  const newest = versions.reduce((a, b) => (BigInt(a) >= BigInt(b) ? a : b))
  const stamp = now.toISOString().replace(/\D/g, '').slice(0, 14)
  const fromNow = width === 14 ? stamp : width === 12 ? stamp.slice(0, 12) : null
  const next = fromNow && BigInt(fromNow) > BigInt(newest) ? fromNow : (BigInt(newest) + BigInt(1)).toString().padStart(width, '0')
  const file = `${next}_${slug}.sql`
  const join = (d: string) => (d ? `${d}/${file}` : file)
  return { primary: join(primaryDir), mirrors: mirrors.map(join), version: next }
}

/** The PR title for a draft; the same draft gives the same title. @internal Exported for tests. */
export function driftFixTitle(d: DriftDraft): string {
  return `fix(db): write down live policies and functions (draft ${d.id})`
}

/** The fix for a drift finding: the draft as a new file in the migrations folder and its mirrors. */
export function driftFixOutput(d: DriftDraft, targets: { primary: string; mirrors: string[] }): FixOutput {
  const list = (xs: string[]) => (xs.length > 4 ? `${xs.slice(0, 4).join(', ')} and ${xs.length - 4} more` : xs.join(', '))
  const decided = d.removed.length
    ? `On the Security page a person chose to remove ${d.removed.length} (${list(d.removed)}) and keep ${d.kept.length}.`
    : `Nobody chose to remove any, so all ${d.kept.length} are written down as they are live.`
  const reason = 'Mushi\'s draft from your live database, unchanged'
  return {
    summary: driftFixTitle(d),
    rationale: [
      `These policies and functions exist in your live database but in no migration, so a fresh database, a branch or a restore would differ from it. ${decided}`,
      'The SQL is the draft Mushi read from your live catalog, unchanged: kept objects are written down as they are live (no live change), removed ones are dropped.',
      'Review the drops, merge, then apply the migration with your normal migration step.',
    ].join(' ').slice(0, 2000),
    files: [targets.primary, ...targets.mirrors].map((path) => ({ path, contents: d.sql, reason })),
    needsHumanReview: false,
  }
}

/**
 * Why a new try with this draft must not open a PR: the same draft's PR was closed
 * without merging. Null when it may go ahead.
 */
export function driftRetryBlock(d: DriftDraft, prior: ReadonlyArray<{ summary: string | null; pr_state: string | null; pr_number: number | null }>): string | null {
  const title = driftFixTitle(d)
  const closed = prior.find((a) => a.summary === title && a.pr_state === 'closed')
  if (!closed) return null
  return `This draft is the same as in PR #${closed.pr_number ?? '?'}, which was closed without merging. Change what to keep or remove on the Security page (Scan now first if the database changed), or reopen that PR.`
}
