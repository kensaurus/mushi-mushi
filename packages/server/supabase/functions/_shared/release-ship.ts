/**
 * FILE: packages/server/supabase/functions/_shared/release-ship.ts
 * PURPOSE: Did a fix PR that GitHub shows as closed without merging ship
 *          inside another merged pull request (a release PR)? Pure: the
 *          callers read GitHub (release-ship-github.ts) and the database
 *          (fix-release-ship.ts); this file decides.
 *
 * Why: owners ship work as one release branch and one squash-merged PR
 * ("release(console): … (#1210, #1211, #1214) (#1217)"), then close the fix
 * PRs it folded in. GitHub's "PRs for a commit" only finds PRs whose commits
 * reach the default branch, and a squash merge makes a new commit, so the fix
 * PR looks abandoned: its bug stayed open and Clean up offered its branch as
 * "closed without merging" (live walk 2026-12-01, #1214 shipped in #1217).
 *
 * Evidence, per merged PR into the default branch:
 *   (a) listed: its title lists the fix as "#N" inside "( … )" (the release
 *       convention), or its body says it folds / includes / ships #N, or a
 *       body bullet starts with #N, or its body carries the fix's report as a
 *       `Mushi report: <uuid>` line (the batch convention, 2026-12-02). "Supersedes / Replaces / Reverts
 *       #N" means replaced, not shipped. "Closes #N" alone is neither: a batch
 *       closes the fix PRs it folds in, so (b) or (c) alone decides (#1348,
 *       2026-12-07: all 11 lines shipped, and "closes" kept its bug in Fixing).
 *   (b) commit: its commit list holds the fix PR's head commit.
 *   (c) content: the fix's added lines (blank and brace-only lines dropped,
 *       whitespace collapsed) appear among the release's added lines for the
 *       same file. This finds cherry-picks.
 * A match needs (b) with (c) at 60% or more; or (c) at 90% or more of at least MIN_CONTENT_LINES
 * lines; or (a) with (c) at 60% or more. (a) or (b) alone never counts: a commit can be undone later
 * in the same PR and stay in its commit list (2026-12-06: five reports closed that way). Nor does a
 * small (c) alone: 90% of a two-line fix is noise. A PR titled "Revert …"
 * never counts.
 *
 * No imports: vitest loads this file directly.
 */

/** Fewer significant added lines than this, and content alone is not evidence. */
export const MIN_CONTENT_LINES = 5
/** Share of the fix's lines the release must contain, content alone. */
export const CONTENT_ONLY_RATIO = 0.9
/** Share of the fix's lines the release must contain when it also lists the fix. */
export const LISTED_CONTENT_RATIO = 0.6

/** Added lines per file path, normalized (addedLinesFromPatch). */
export type AddedLines = Record<string, string[]>

export interface FixPrFacts {
  number: number
  /** The PR's head commit as GitHub reports it now (fix_attempts.commit_sha can be stale or null). */
  headSha: string | null
  /** When the fix PR was opened: a release merged before it cannot carry it. */
  createdAt?: string | null
  /** Added lines per file; null or absent when not read. */
  addedLines?: AddedLines | null
  /** The Mushi report the fix is for: a `Mushi report: <uuid>` line in a release body lists it. */
  reportId?: string | null
}

export interface MergedPrFacts {
  number: number
  title: string
  body: string | null
  url: string
  mergedAt: string | null
  baseRef: string
  headRef?: string | null
  /** Every commit SHA on the PR (GET /pulls/{n}/commits); null or absent when not read. */
  commitShas?: string[] | null
  addedLines?: AddedLines | null
  /** The commit the merge made on the base branch (merge_commit_sha); null or absent when unknown. */
  mergeSha?: string | null
  /** Its head is another repo (a fork): it never ships a fix (R11, lead 2026-12-07). */
  fromFork?: boolean
}

/**
 * How a closed fix was found in a merged PR: its head commit; its added lines
 * in the PR's diff ('content') or, for a PR that names it, in the diff or in
 * the files at the merge commit ('listed_content'); or a person linked it in
 * the console to a merged PR that names it ('confirmed').
 */
export type ShipEvidence = 'commit' | 'content' | 'listed_content' | 'confirmed'

export interface ShipMatch {
  release: MergedPrFacts
  evidence: ShipEvidence
  /** Share of the fix's significant added lines found in the release; null when not compared. */
  overlap: number | null
}

const collapse = (s: string) => s.trim().replace(/\s+/g, ' ')

/** A line worth comparing: not blank, not only braces, brackets or punctuation. @internal Exported for tests. */
export function isSignificantLine(line: string): boolean {
  const t = collapse(line)
  if (t.length < 3) return false
  return !/^[\s{}()[\];,.<>/]*$/.test(t)
}

/** The added lines of one file's unified diff, normalized and filtered. */
export function addedLinesFromPatch(patch: string | null | undefined): string[] {
  if (!patch) return []
  const out: string[] = []
  for (const raw of patch.split('\n')) {
    if (!raw.startsWith('+') || raw.startsWith('+++')) continue
    const line = raw.slice(1)
    if (isSignificantLine(line)) out.push(collapse(line))
  }
  return out
}

/** Added lines per file from GET /pulls/{n}/files rows (renames keyed by the new path). */
export function addedLinesByFile(files: ReadonlyArray<{ filename: string; patch?: string | null }>): AddedLines {
  const out: AddedLines = {}
  for (const f of files) {
    const lines = addedLinesFromPatch(f.patch)
    if (lines.length > 0) out[f.filename] = [...(out[f.filename] ?? []), ...lines]
  }
  return out
}

/**
 * How many of the fix's significant added lines are in the files as they are
 * after the merge (`files`: path to text, null when the file is gone or could
 * not be read). For a big batch PR, whose file list GitHub cuts off, and for a
 * fix a person folded by hand.
 */
export function fileOverlap(fix: AddedLines, files: Record<string, string | null>): { total: number; matched: number; ratio: number } {
  let total = 0
  let matched = 0
  for (const [path, lines] of Object.entries(fix)) {
    const there = new Set((files[path] ?? '').split('\n').map(collapse))
    for (const l of lines) {
      total++
      if (there.has(l)) matched++
    }
  }
  return { total, matched, ratio: total === 0 ? 0 : matched / total }
}

/** Who may say on a PR that it was folded: people with write access, never a passer-by on a public repo. */
const FOLD_AUTHORS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR'])

/**
 * The PR a fix PR was folded into, from its comments: the newest "Folded into
 * #N" (or "Folded into the batch PR #N") by the repo's owner, a member or a
 * collaborator. Null when there is none.
 */
export function foldedIntoFromComments(comments: ReadonlyArray<{ body?: unknown; author_association?: unknown }>): number | null {
  for (let i = comments.length - 1; i >= 0; i--) {
    const c = comments[i]
    if (typeof c?.body !== 'string' || !FOLD_AUTHORS.has(String(c.author_association))) continue
    const m = /\bfolded into\b[^#\n]{0,40}#(\d+)\b/i.exec(c.body)
    if (m) return Number(m[1])
  }
  return null
}

/**
 * What a commit or a PR changed, per file: '+' for its added lines, '-' for its removed ones, and
 * the files GitHub sent no patch for (binary, or too large), which cannot be compared. `files` = all.
 */
export interface ChangedLines {
  added: AddedLines
  removed: AddedLines
  unread: string[]
  files: string[]
}

/** The changed lines of GitHub `files` rows, normalized as addedLinesFromPatch does. */
export function changedLinesByFile(files: ReadonlyArray<{ filename: string; patch?: string | null; changes?: number }>): ChangedLines {
  const out: ChangedLines = { added: addedLinesByFile(files), removed: {}, unread: [], files: files.map((f) => f.filename) }
  for (const f of files) {
    if (!f.patch) {
      if (f.changes !== 0) out.unread.push(f.filename)
      continue
    }
    const gone = f.patch
      .split('\n')
      .filter((l) => l.startsWith('-') && !l.startsWith('---') && isSignificantLine(l.slice(1)))
      .map((l) => collapse(l.slice(1)))
    if (gone.length > 0) out.removed[f.filename] = gone
  }
  return out
}

/** How many of the fix's significant added lines the release adds too, file by file. */
export function contentOverlap(fix: AddedLines, release: AddedLines): { total: number; matched: number; ratio: number } {
  let total = 0
  let matched = 0
  for (const [path, lines] of Object.entries(fix)) {
    const there = new Set(release[path] ?? [])
    for (const l of lines) {
      total++
      if (there.has(l)) matched++
    }
  }
  return { total, matched, ratio: total === 0 ? 0 : matched / total }
}

export function isRevertTitle(title: string): boolean {
  return /^\s*revert\b/i.test(title)
}

const escapeNum = (n: number) => String(Math.trunc(n))

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Words that say a change is NOT in the pull request: "Taken out", "Not in this batch", "Left out",
 * "Still open". As a heading or a line that ends in a colon they cover what stands under them.
 */
const NOT_IN_PR = /\b(?:taken?\s+(?:back\s+)?out|took\s+out|left\s+out|held\s+back|not\s+(?:included|shipped|done|part\s+of|listed|in\s+(?:this|here))|dropped\s+from|removed\s+from\s+this|(?:still|stays?|remains?)\s+open|excluded)\b|^\W*(?:reverted|dropped)\W*$/i

/**
 * A PR body's lines, each with whether it stands in a part that says "not in this pull request".
 * A heading covers everything down to the next heading of its level or higher; a bold label, down to
 * the next heading or label; a line that ends in a colon, the block right after it.
 */
function bodyLines(body: string | null | undefined): Array<{ line: string; out: boolean }> {
  const rows: Array<{ line: string; out: boolean }> = []
  /** Level of the heading that opened the "not in it" part (7 = a bold label); 0 = none open. */
  let open = 0
  let block: 'none' | 'waiting' | 'inside' = 'none'
  for (const line of (body ?? '').split('\n')) {
    const heading = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line)
    const label = heading ? null : /^\s*(?:\*\*|__)([^*_]+)(?:\*\*|__):?\s*$/.exec(line)
    if (heading || label) {
      const level = heading ? heading[1].length : 7
      if (open === 0 || level <= open) open = NOT_IN_PR.test((heading?.[2] ?? label?.[1] ?? '').trim()) ? level : 0
      block = 'none'
    } else if (line.trim() === '') {
      if (block === 'inside') block = 'none'
    } else if (block === 'waiting') {
      block = 'inside'
    }
    rows.push({ line, out: open > 0 || block === 'inside' })
    if (!heading && !label && /:\s*$/.test(line) && NOT_IN_PR.test(line)) block = 'waiting'
  }
  return rows
}

/** Does the text name this report by its id, whole or by its first 8 characters? */
export function namesReportId(text: string, reportId: string): boolean {
  if (!UUID_RE.test(reportId)) return false
  return new RegExp(`(?<![0-9a-f])${reportId.slice(0, 8)}(?![0-9a-z])`, 'i').test(text)
}

/** The PR body names this report in a part that says "not in this pull request". */
export function saysTakenOut(body: string | null | undefined, reportId: string | null | undefined): boolean {
  if (!reportId) return false
  return bodyLines(body).some((r) => r.out && namesReportId(r.line, reportId))
}

/**
 * Does a PR body carry `Mushi report: <reportId>` on a line of its own (a
 * bullet or a code span around it is fine)? The batch convention: a person
 * who folds fix PRs into one batch PR lists each folded report this way, and
 * every Mushi fix PR carries its own. A report URL ending in the id counts.
 */
export function listsMushiReport(body: string | null | undefined, reportId: string | null | undefined): boolean {
  if (!reportId || !UUID_RE.test(reportId)) return false
  return mushiReportIds(body).includes(reportId.toLowerCase())
}

/**
 * The PR body leaves this report out: it names it in a part that says "not in this pull request",
 * or it lists its reports explicitly and this one is not among them. Only a full-uuid
 * `Mushi report:` line counts as listing: an 8-character id in a sentence ("stay open: ed7a85ba")
 * neither lists nor ships a report.
 */
export function leftOutOfList(body: string | null | undefined, reportId: string | null | undefined): boolean {
  if (!reportId || !UUID_RE.test(reportId)) return false
  if (saysTakenOut(body, reportId)) return true
  const listed = mushiReportIds(body)
  return listed.length > 0 && !listed.includes(reportId.toLowerCase())
}

/** "Supersedes #12", "Replaces PR #12", "Fixes MUSHI-57f0c6ba"; never "superseded by #12" or "does not replace #12". */
const REPLACES = /\b(?:supersed(?:es?|ing)|replac(?:es?|ing))\b/i
const FIXES_REPORT = /\b(?:supersed(?:es?|ing)|replac(?:es?|ing)|fix(?:es)?|closes?|resolves?)\b/i
const NOT_REPLACING = /\b(?:not|never|without|n't)\s+(?:\w+\s+)?$/i

/** The text says it replaces something: worth reading the open fixes for. */
export function saysItReplaces(title: string, body: string | null | undefined): boolean {
  const text = `${title}\n${body ?? ''}`
  return REPLACES.test(text) || (/\bMUSHI-[0-9a-f]{8}/i.test(text) && FIXES_REPORT.test(text))
}

/**
 * A PR says it did the work of fix PR `n`, or of its report ("MUSHI-<id>"). A claim, not proof: it only
 * makes the bug ask a person (fix-replaced.ts).
 */
export function replacesFix(title: string, body: string | null | undefined, n: number, reportId?: string | null): boolean {
  const names = (line: string, verb: RegExp, target: string) => {
    for (const m of line.matchAll(new RegExp(`${verb.source}[^\\n]{0,60}?${target}`, 'gi'))) {
      if (!NOT_REPLACING.test(line.slice(0, m.index))) return true
    }
    return false
  }
  const id = reportId && UUID_RE.test(reportId) ? reportId.slice(0, 8) : null
  return `${title}\n${body ?? ''}`.split('\n').some((line) =>
    names(line, REPLACES, `#${escapeNum(n)}(?!\\d)`) || (id !== null && names(line, FIXES_REPORT, `\\bMUSHI-${id}`)))
}

/** Every report id a PR body lists (see listsMushiReport), lowercase, each once. One under "Taken out" is not listed. */
export function mushiReportIds(body: string | null | undefined): string[] {
  const ids = new Set<string>()
  for (const { line, out } of bodyLines(body)) {
    const m = /^\s*(?:[-*+]\s+)?`?\s*Mushi report:\s*(\S+?)`?\s*$/i.exec(line)
    if (!m || out) continue
    const id = m[1].replace(/[`.,;)]+$/, '').toLowerCase().split('/').pop() ?? ''
    if (UUID_RE.test(id)) ids.add(id)
  }
  return [...ids]
}

/**
 * How a merged PR's title and body refer to PR #n: 'listed' (it ships it),
 * 'replaced' (it supersedes, replaces or reverts it), 'closed' (it says it
 * closes it, and nothing more), or null. Replaced wins over closed, and
 * closed over listed.
 */
export function prReference(title: string, body: string | null, n: number, reportId?: string | null): 'listed' | 'replaced' | 'closed' | null {
  const num = escapeNum(n)
  const ref = new RegExp(`#${num}(?!\\d)`)
  const text = `${title}\n${body ?? ''}`
  const byReport = listsMushiReport(body, reportId)
  if (!ref.test(text)) return byReport ? 'listed' : null
  const replaced = new RegExp(`\\b(supersed\\w*|replac\\w*|revert\\w*|instead of)\\b[^\\n]{0,60}?#${num}(?!\\d)`, 'i')
  if (replaced.test(text)) return 'replaced'
  if (new RegExp(`\\b(closes|closed|close)\\b[^\\n]{0,60}?#${num}(?!\\d)`, 'i').test(text)) return 'closed'
  if (byReport) return 'listed'
  // It lists its reports and not this one: naming the fix PR's number does not ship this member.
  if (leftOutOfList(body, reportId)) return null
  // The release convention: "(#1210, #1211, #1214)" in the title.
  for (const m of title.matchAll(/\(([^()]*)\)/g)) {
    if (/#\d+/.test(m[1]) && ref.test(m[1])) return 'listed'
  }
  for (const line of (body ?? '').split('\n')) {
    if (!ref.test(line)) continue
    // A list line, its number set in bold, italics or code too (`- **#784, corporate tax:**`, Solo Boss #788, 2026-12-17).
    if (new RegExp(`^\\s*(?:[-*+]|\\d+[.)])\\s*(?:\\[[ xX]\\]\\s*)?(?:\\*\\*|__|\\*|_|\\x60)?#${num}(?!\\d)`).test(line)) return 'listed'
    if (/\b(fold\w*|includ\w*|contain\w*|ship\w*|bundl\w*|batch\w*|merg\w*|land\w*|carr\w*)\b/i.test(line)) return 'listed'
  }
  return null
}

/** A PR that looks like a release: worth reading its commits even when it does not name the fix. */
export function looksLikeRelease(pr: Pick<MergedPrFacts, 'title' | 'headRef'>): boolean {
  return /\b(release|batch|train|bundle)\b/i.test(pr.title) || /^(release|batch|mushi\/train)\b/i.test(pr.headRef ?? '')
}

/** The release's commit list holds the fix PR's head commit. Its lines still have to be in the final diff. */
export function carriesFixCommit(fix: Pick<FixPrFacts, 'headSha'>, release: Pick<MergedPrFacts, 'commitShas'>): boolean {
  return !!fix.headSha && !!release.commitShas?.includes(fix.headSha)
}

/**
 * The first merged PR (by merge time) that shipped the fix, or null. Each
 * release is judged on the facts the caller read for it: no added lines means no match.
 */
export function findShippingRelease(
  fix: FixPrFacts,
  releases: ReadonlyArray<MergedPrFacts>,
  opts: { defaultBranch?: string | null } = {},
): ShipMatch | null {
  const created = fix.createdAt ? Date.parse(fix.createdAt) : NaN
  const ordered = [...releases].sort((a, b) => Date.parse(a.mergedAt ?? '') - Date.parse(b.mergedAt ?? ''))
  for (const release of ordered) {
    if (release.number === fix.number || !release.mergedAt) continue
    // A fork PR never ships a fix, whatever it carries or names (R11, lead 2026-12-07).
    if (release.fromFork) continue
    if (opts.defaultBranch && release.baseRef !== opts.defaultBranch) continue
    if (isRevertTitle(release.title)) continue
    if (Number.isFinite(created) && Date.parse(release.mergedAt) < created) continue
    // A release that lists its reports ("Mushi report: <uuid>" lines) ships those and no others:
    // carrying a combined fix PR's commits, or naming its number, does not ship a member it leaves
    // out (glot #1710, 2026-12-06: 3 members it said "stay open" were closed as fixed).
    if (leftOutOfList(release.body, fix.reportId)) continue
    if (carriesFixCommit(fix, release) && fix.addedLines && release.addedLines) {
      const ov = contentOverlap(fix.addedLines, release.addedLines)
      if (ov.total > 0 && ov.ratio >= LISTED_CONTENT_RATIO) return { release, evidence: 'commit', overlap: ov.ratio }
    }
    const ref = prReference(release.title, release.body, fix.number, fix.reportId)
    if (ref === 'replaced') continue
    if (!fix.addedLines || !release.addedLines) continue
    const ov = contentOverlap(fix.addedLines, release.addedLines)
    if (ov.total >= MIN_CONTENT_LINES && ov.ratio >= CONTENT_ONLY_RATIO) return { release, evidence: 'content', overlap: ov.ratio }
    // 'closed' never counts as listed: only the commit or 90% of the lines ship it.
    if (ref === 'listed' && ov.total > 0 && ov.ratio >= LISTED_CONTENT_RATIO) return { release, evidence: 'listed_content', overlap: ov.ratio }
  }
  return null
}
