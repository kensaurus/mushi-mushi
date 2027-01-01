/**
 * FILE: packages/server/supabase/functions/_shared/index-work.ts
 * PURPOSE: What the codebase index still has to read, and what it may drop.
 *          Pure, no I/O.
 *
 * GitHub's tree gives every file a blob id that changes with its text. The
 * index keeps that id per file (project_codebase_index_files), so a run reads
 * only the files whose id differs, and a file that did not change is never
 * fetched again.
 */
import { isTestOrDocPath } from './fix-context.ts'
import type { TreeFile } from './github-blobs.ts'
import { prioritizeSweepFiles, sweepTier } from './sweep-file-priority.ts'

/** What the index holds for one path. */
export interface IndexedFile {
  /** It has parts a search can find. */
  live: boolean
  /** The blob id the parts were made from; null when it was never recorded. */
  sha: string | null
  /** Parts stored from that blob: 0 for a file that has none (empty, too large). */
  parts: number | null
  /** When its text was last written to the index. */
  writtenAt: string | null
  /** The last attempt that failed, until one succeeds. */
  failedAt: string | null
  /** Sent with `mushi index`: no tree lists it, so no tree can say it is gone. */
  uploaded: boolean
}

export type IndexState = ReadonlyMap<string, IndexedFile>

/** The index holds this very version of the file. Parts taken out since make it stale again. */
export function isCurrent(file: TreeFile, held: IndexedFile | undefined): boolean {
  return held !== undefined && file.sha !== null && held.sha === file.sha && (held.live || held.parts === 0)
}

/**
 * Every eligible file the index has to read, in this order:
 *   1. files named by stack frames of open reports (also past the plan's limit);
 *   2. changed files, then new code while the plan has room;
 *   3. files whose blob id was never recorded, oldest first;
 *   4. files whose last attempt failed, longest ago first, so one that always
 *      fails never blocks the rest;
 *   5. new tests, docs and scripts. Last, or they would take back the place that
 *      planIndexSwap made for new code whose first read failed.
 * Files over the plan's limit are not work: they stay out.
 */
export function planIndexWork(input: {
  files: readonly TreeFile[]
  state: IndexState
  framePaths: readonly string[]
  planCap: number
}): TreeFile[] {
  const { state } = input
  const byPath = new Map(input.files.map((f) => [f.path, f]))
  const isNew = (p: string) => state.get(p)?.live !== true
  let room = input.planCap
  for (const f of input.files) if (!isNew(f.path)) room--

  const frames = new Set(input.framePaths)
  const first: TreeFile[] = []
  const changed: string[] = []
  const fresh: string[] = []
  const unrecorded: TreeFile[] = []
  const failed: TreeFile[] = []
  for (const f of input.files) {
    const held = state.get(f.path)
    if (isCurrent(f, held)) continue
    if (held?.failedAt) failed.push(f)
    else if (frames.has(f.path)) first.push(f)
    else if (isNew(f.path)) fresh.push(f.path)
    else if (held?.sha) changed.push(f.path)
    else unrecorded.push(f)
  }
  const at = (v: string | null | undefined) => (v ? Date.parse(v) : 0)
  unrecorded.sort((a, b) => at(state.get(a.path)?.writtenAt) - at(state.get(b.path)?.writtenAt))
  failed.sort((a, b) => at(state.get(a.path)?.failedAt) - at(state.get(b.path)?.failedAt))
  const frameOrder = new Map(input.framePaths.map((p, i) => [p, i]))
  first.sort((a, b) => (frameOrder.get(a.path) ?? 0) - (frameOrder.get(b.path) ?? 0))

  const ordered = (paths: string[]) => prioritizeSweepFiles(paths, { cap: paths.length }).map((p) => byPath.get(p)!)
  const out: TreeFile[] = []
  for (const f of first) {
    if (isNew(f.path)) room--
    out.push(f)
  }
  out.push(...ordered(changed))
  const isCode = (p: string) => sweepTier(p) < 3
  for (const f of [...ordered(fresh.filter(isCode)), ...unrecorded, ...failed, ...ordered(fresh.filter((p) => !isCode(p)))]) {
    if (isNew(f.path)) {
      if (room <= 0) continue
      room--
    }
    out.push(f)
  }
  return out
}

/** Files that make room for code in one sweep; the next one goes on. */
export const SWAP_PER_SWEEP = 100

/**
 * Tests, docs and scripts that leave a full index so that new application code gets in. Files already
 * in the index keep their place in planIndexWork, so an app at its plan's limit never got its new code:
 * one had 1,200 source files outside and 2,100 tests inside. Removed before the new files are read;
 * planIndexWork then fills the room, code first, and nothing comes back while the index is full.
 * Tests and docs go before scripts, at most SWAP_PER_SWEEP at a time.
 *
 * Never: code for code, a file an open error's stack names (it goes past the limit anyway), or one sent
 * with `mushi index`. A file whose last read failed asks for no room. None go when that would not bring
 * the index under its limit (a plan that got smaller). One repo only: the limit counts the whole app.
 */
export function planIndexSwap(input: {
  files: readonly TreeFile[]
  state: IndexState
  framePaths: readonly string[]
  planCap: number
}): string[] {
  const frames = new Set(input.framePaths)
  let room = input.planCap
  let wanted = 0
  const low: string[] = []
  for (const f of input.files) {
    const held = input.state.get(f.path)
    if (held?.live) {
      room--
      if (!held.uploaded && !frames.has(f.path) && sweepTier(f.path) === 3) low.push(f.path)
    } else if (!isCurrent(f, held) && !held?.failedAt) {
      if (frames.has(f.path)) room--
      else if (sweepTier(f.path) < 3) wanted++
    }
  }
  const out = low.sort((a, b) => Number(isTestOrDocPath(b)) - Number(isTestOrDocPath(a)) || (a < b ? -1 : 1))
    .slice(0, wanted === 0 ? 0 : Math.min(SWAP_PER_SWEEP, Math.max(0, wanted - room)))
  return room + out.length > 0 ? out : []
}

/** Files that left the index, or the reason none did. */
export interface IndexRemoval {
  remove: string[]
  /** Set when too many would go at once: nothing is removed. */
  held: { files: number; of: number } | null
}

const HELD_OVER_FILES = 50
const HELD_OVER_SHARE = 0.3

/** More than a cleanup: a wrong branch or a changed scope must not empty an index. */
export function tooManyToRemove(files: number, live: number): boolean {
  return files > HELD_OVER_FILES && files > live * HELD_OVER_SHARE
}

/**
 * Indexed files that are not in the repository any more, plus those the scope
 * or path filter now leaves out.
 *
 * `trees` are the complete trees (storable files) of the default branch of
 * every repo the app indexes: the index is per app, so a file is gone only
 * when no repo has it. More than 30 % of the app's files (and more than 50)
 * is not a cleanup but a wrong branch or a changed scope: then none go.
 */
export function planIndexRemoval(input: {
  state: IndexState
  trees: ReadonlyArray<ReadonlySet<string>>
  /** Whether a sweep would index the path at all; other paths are left alone. */
  eligible: (path: string) => boolean
  /** Indexed files of the tree the filter leaves out (pathsOutsideFilter). */
  outsideFilter: readonly string[]
}): IndexRemoval {
  const remove = new Set(input.outsideFilter)
  let live = 0
  for (const [path, held] of input.state) {
    if (!held.live) continue
    live++
    if (held.uploaded || !input.eligible(path)) continue
    if (!input.trees.some((t) => t.has(path))) remove.add(path)
  }
  if (tooManyToRemove(remove.size, live)) {
    return { remove: [], held: { files: remove.size, of: live } }
  }
  return { remove: [...remove], held: null }
}

/**
 * What one run may do. An edge function is stopped after 2 s of computing
 * time, whatever it was waiting for, so a run counts its work and ends itself
 * first; the next run goes on. `deadline` covers slow answers.
 */
export class IndexBudget {
  private files: number
  private work: number
  constructor(
    limits: { files: number; work: number; ms: number },
    private readonly now: () => number = Date.now,
  ) {
    this.files = limits.files
    this.work = limits.work
    this.deadline = now() + limits.ms
  }
  private readonly deadline: number
  private firstRepo: string | null = null

  /** Files the next group may hold; 0 when the run is over. */
  room(): number {
    return this.work <= 0 || this.now() >= this.deadline ? 0 : Math.max(0, this.files)
  }

  /**
   * Reading a repo's file list and the index's own, before any file: every
   * repo of a run costs that. The first repo always keeps room for one group
   * of files, or a very large one would never get to any.
   */
  spendOnLists(repoId: string, entries: number): void {
    this.firstRepo ??= repoId
    this.work -= Math.ceil(entries / ENTRIES_PER_WORK)
    if (repoId === this.firstRepo) this.work = Math.max(this.work, 1)
  }

  spend(used: { files: number; checked: number; embedded: number }): void {
    this.files -= used.files
    this.work -= used.checked * WORK_PER_CHECK + used.embedded * WORK_PER_EMBED
  }
}

/**
 * One unit is about 0.9 ms of computing time. From two runs of the hosted
 * function (2026-12-24): about 0.9 ms for a part that was only compared, 0.8 ms
 * for one that was embedded and written, 0.4 s for the run itself. A bench of
 * indexFiles under Deno gave 0.8 and 1.0 ms. An embedded part counts double,
 * to be on the safe side.
 */
const WORK_PER_CHECK = 1
const WORK_PER_EMBED = 1
/**
 * Entries of the file lists per unit. Measured with the five largest lists, in
 * Node and not in the hosted function: 2 to 4 microseconds an entry.
 */
const ENTRIES_PER_WORK = 200

const count = (n: number) => n.toLocaleString('en-US')

/** Explore's line about an index that is not up to date yet; null when it is. */
export function indexNote(
  repos: ReadonlyArray<{ index_files_behind?: number | null; index_gone_held?: unknown }>,
): string | null {
  let behind = 0
  let held: { files: number; of: number } | null = null
  for (const r of repos) {
    behind += r.index_files_behind ?? 0
    const h = r.index_gone_held as { files?: unknown; of?: unknown } | null | undefined
    // The index is per app, so two repos count the same files: the larger number, not the sum.
    if (h && typeof h.files === 'number' && typeof h.of === 'number' && h.files > (held?.files ?? 0)) {
      held = { files: h.files, of: h.of }
    }
  }
  const lines: string[] = []
  if (behind > 0) {
    lines.push(
      `${count(behind)} ${behind === 1 ? 'file' : 'files'} still to be indexed. ` +
        `Until then, answers can miss ${behind === 1 ? 'its' : 'their'} latest changes.`,
    )
  }
  if (held) {
    lines.push(
      `${count(held.files)} of ${count(held.of)} indexed files are not in the repository any more. ` +
        'That is more than Mushi Mushi removes on its own, so nothing was removed. Check the branch and the path filter.',
    )
  }
  return lines.length > 0 ? lines.join(' ') : null
}
