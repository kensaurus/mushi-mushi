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
 *
 *          A new migration changes the migration count some READMEs state (and checks
 *          like docs-stats compare). So the PR opens green, the fix also bumps every
 *          README line that states the CURRENT count of SQL files in the migrations
 *          folder, and only those: a line with any other number is listed, not touched.
 */

import type { FixOutput } from '../fix-schema.ts'
import type { getServiceClient } from '../db.ts'
import { compactDriftDraft } from './check.ts'
import { driftChoices } from './drift.ts'

interface DriftDraft {
  /** The file's text: each object's chosen lines only, as the report shows it. */
  sql: string
  removed: string[]
  kept: string[]
  /** Short stable id of this draft, in the PR title: the same draft reads as the same fix. */
  id: string
  /** The objects the scan attributed to this app (facts.owned), or null for a draft from before attribution. */
  owned: string[] | null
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
  const sc = (report.environment as { securityCheck?: { ruleId?: unknown; migration?: unknown; facts?: { owned?: unknown } } } | null | undefined)?.securityCheck
  if (!sc || sc.ruleId !== 'live_only' || typeof sc.migration !== 'string' || !sc.migration.trim()) return null
  const choices = driftChoices(sc.migration)
  if (choices.length === 0) return null
  const sql = `${compactDriftDraft(sc.migration).trimEnd()}\n`
  return {
    sql,
    removed: choices.filter((c) => c.choice === 'remove').map((c) => c.target),
    kept: choices.filter((c) => c.choice === 'keep').map((c) => c.target),
    id: shortId(sql),
    owned: Array.isArray(sc.facts?.owned) ? (sc.facts!.owned as unknown[]).filter((x): x is string => typeof x === 'string') : null,
  }
}

/**
 * A saved removal plan that no person confirmed on the Security page (decide "remove", console only,
 * writes custom_metadata.security_check.remove.confirmed). Same rule and words as
 * drift-confirm.ts (ai-sec, release 5); a backstop in the worker when it lands after this.
 * @internal Exported for tests.
 */
export function driftConfirmRefusal(report: { environment?: unknown; custom_metadata?: unknown }): string | null {
  const sc = ((report.environment ?? {}) as { securityCheck?: { ruleId?: unknown } }).securityCheck
  if (sc?.ruleId !== 'live_only') return null
  const remove = ((report.custom_metadata ?? {}) as { security_check?: { remove?: { objects?: unknown; confirmed?: unknown } } }).security_check?.remove
  const objects = Array.isArray(remove?.objects) ? (remove!.objects as unknown[]).filter((o): o is string => typeof o === 'string') : []
  if (!objects.length || remove?.confirmed === true) return null
  return `Confirm these removals on the Security page first: tick the objects to remove there and press Fix it. Waiting: ${objects.slice(0, 3).join(', ')}${objects.length > 3 ? ` and ${objects.length - 3} more` : ''}.`
}

/** Why the draft must not be written: it drops an object the scan did not attribute to this app. Null when it may. */
export function driftOwnershipRefusal(d: DriftDraft): string | null {
  if (!d.owned) return null
  const mine = new Set(d.owned)
  const foreign = d.removed.filter((t) => !mine.has(t))
  if (!foreign.length) return null
  return `${foreign.slice(0, 3).join(', ')}${foreign.length > 3 ? ` and ${foreign.length - 3} more` : ''} ${foreign.length === 1 ? 'is' : 'are'} not this app's: Mushi drops only objects the scan found to be this app's own. Scan again, then choose.`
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

/** README lines that state the migration count, in the two forms repos use ("652 SQL migrations", "| SQL migrations | 652 |"). */
const COUNT_FORMS: ReadonlyArray<{ re: RegExp; num: number }> = [
  { re: /\b(\d{1,6})( SQL migrations\b)/g, num: 1 },
  { re: /(\|\s*SQL migrations\s*\|\s*)(\d{1,6})(\s*\|)/g, num: 2 },
]

/** The tracked READMEs to read for count lines (not vendored or built ones), at most 100. */
export function readmePaths(paths: readonly string[]): string[] {
  return paths.filter((p) => /(^|\/)README\.md$/i.test(p) && !/(^|\/)(node_modules|vendor|dist|build)\//.test(p)).sort().slice(0, 100)
}

/** How many SQL files sit directly in the folder the new migration goes to (before it is added). */
export function migrationFileCount(paths: readonly string[], primary: string): number {
  const dir = dirOf(primary)
  return paths.filter((p) => dirOf(p) === dir && /\.sql$/i.test(p)).length
}

interface CountEdits {
  /** One entry per file: find/replace edits, each a whole line that occurs once in its file. */
  files: Array<{ path: string; edits: Array<{ find: string; replace: string }>; lines: number[] }>
  /** Count lines left alone, with why. */
  skipped: Array<{ path: string; line: number; why: string }>
}

/**
 * Bump each README line that states `count` (the real number of migration files) to `count + 1`.
 * A line that states another number is skipped and named: Mushi does not know it is the same count.
 */
export function migrationCountEdits(files: ReadonlyArray<{ path: string; text: string }>, count: number): CountEdits {
  const out: CountEdits = { files: [], skipped: [] }
  for (const f of files) {
    const lines = f.text.split(/\n/)
    const edits: Array<{ find: string; replace: string }> = []
    const at: number[] = []
    lines.forEach((line, i) => {
      let next = line
      let matched = false
      for (const form of COUNT_FORMS) {
        next = next.replace(form.re, (...m: string[]) => {
          matched = true
          const n = Number(m[form.num])
          if (n !== count) {
            out.skipped.push({ path: f.path, line: i + 1, why: `it says ${n}, but the folder has ${count} migration files` })
            return m[0]!
          }
          return form.num === 1 ? `${count + 1}${m[2]}` : `${m[1]}${count + 1}${m[3]}`
        })
      }
      if (!matched || next === line) return
      if (lines.filter((l) => l === line).length > 1) {
        out.skipped.push({ path: f.path, line: i + 1, why: 'the same line appears more than once in the file' })
        return
      }
      edits.push({ find: line, replace: next })
      at.push(i + 1)
    })
    if (edits.length) out.files.push({ path: f.path, edits, lines: at })
  }
  return out
}

/**
 * Why no migration is written: the app's Supabase database is also another app's, so its live
 * objects may be that app's (a second guard behind the Security page's read-only list, for a draft
 * saved before that). A read error counts as shared. Null when the database is the app's own.
 */
export async function driftSharedDbRefusal(db: ReturnType<typeof getServiceClient>, projectId: string): Promise<string | null> {
  const shared = "This app shares its Supabase database with another app, so some of these objects may be that app's. Mushi does not write this migration; add what you are sure of by hand."
  const mine = await db.from('project_settings').select('supabase_project_ref').eq('project_id', projectId).maybeSingle()
  if (mine.error) return shared
  const ref = (mine.data as { supabase_project_ref?: string | null } | null)?.supabase_project_ref ?? null
  if (!ref) return null
  const others = await db.from('project_settings').select('project_id').eq('supabase_project_ref', ref).neq('project_id', projectId)
  if (others.error) return shared
  return ((others.data ?? []) as unknown[]).length > 0 ? shared : null
}

/** The PR title for a draft; the same draft gives the same title. @internal Exported for tests. */
export function driftFixTitle(d: DriftDraft): string {
  return `fix(db): write down live policies and functions (draft ${d.id})`
}

/** The fix for a drift finding: the draft as a new file in the migrations folder and its mirrors. */
export function driftFixOutput(d: DriftDraft, targets: { primary: string; mirrors: string[] }, counts: CountEdits & { from?: number } = { files: [], skipped: [] }): FixOutput {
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
      counts.files.length && counts.from != null
        ? `It also updates the migration count (${counts.from} to ${counts.from + 1}) in ${list(counts.files.map((f) => `${f.path}:${f.lines.join(',')}`))}.`
        : null,
      counts.skipped.length ? `Not updated: ${list(counts.skipped.map((s) => `${s.path}:${s.line} (${s.why})`))}.` : null,
    ].filter(Boolean).join(' ').slice(0, 2000),
    files: [
      ...[targets.primary, ...targets.mirrors].map((path) => ({ path, contents: d.sql, reason })),
      ...counts.files.map((f) => ({ path: f.path, edits: f.edits, reason: 'The migration count this file states, plus the new migration' })),
    ],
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
