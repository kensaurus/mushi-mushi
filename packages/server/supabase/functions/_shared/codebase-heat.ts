/**
 * FILE: packages/server/supabase/functions/_shared/codebase-heat.ts
 * PURPOSE: "Where the bugs are" (2026-12-02, B5): every indexed file with
 *          its size in lines, the open bug reports that point at it, the
 *          fix attempts that changed it, and recent code findings in it.
 *          The console draws it as a treemap (folder → file, area = lines,
 *          colour = open reports).
 *
 * A report points at a file through its stack frames (matched onto indexed
 * paths by whole-segment suffix, like the diagram overlay) and through the
 * files its fix attempts changed. Each report counts once per file.
 *
 * Pure: no I/O. The route loads rows; this builds the compact payload.
 */

export interface HeatReportInput {
  id: string
  summary: string | null
  severity: string | null
  status: string | null
  /** Normalized stack-frame paths (report-seeds.ts `reportFramePaths`). */
  framePaths: string[]
  /** Files its fix attempts changed. */
  fixFiles: string[]
}

export interface HeatPayload {
  /** Indexed paths, sorted. */
  paths: string[]
  /** Lines per path (0 when unknown). */
  lines: number[]
  /** Open reports pointing at each path. */
  reports: number[]
  /** Fix attempts that changed each path (any report, open or closed). */
  fixes: number[]
  /** Code findings in each path over the findings window. */
  findings: number[]
  /** The open reports placed on at least one file; `paths` index into `paths` above. */
  report_list: Array<{ id: string; summary: string | null; severity: string | null; status: string | null; paths: number[] }>
  /** Open reports that point at no indexed file. */
  unplaced_reports: number
}

/**
 * Frame paths onto indexed paths: same rule as sentry-frames.ts
 * `matchFramePathsToTree` (whole-segment suffix; a bare filename only when
 * exactly one file has it; at most `perFrame` per frame), with a filename
 * index so a 9,000-file repo is not scanned once per frame.
 */
export function frameMatcher(paths: readonly string[], perFrame = 3): (framePaths: readonly string[]) => string[] {
  const byName = new Map<string, string[]>()
  for (const p of paths) {
    const name = p.slice(p.lastIndexOf('/') + 1)
    const list = byName.get(name)
    if (list) list.push(p)
    else byName.set(name, [p])
  }
  return (framePaths) => {
    const out = new Set<string>()
    for (const fp of framePaths) {
      const name = fp.slice(fp.lastIndexOf('/') + 1)
      const hits = (byName.get(name) ?? []).filter((tp) => tp === fp || tp.endsWith(`/${fp}`))
      if (!fp.includes('/') && hits.length !== 1) continue
      for (const h of hits.slice(0, perFrame)) out.add(h)
    }
    return [...out]
  }
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.?\/+/, '')
}

export function buildCodebaseHeat(input: {
  files: ReadonlyArray<{ path: string; lines: number }>
  openReports: readonly HeatReportInput[]
  /** files_changed of every fix attempt in the window. */
  fixAttempts: ReadonlyArray<{ files_changed: readonly string[] | null }>
  findings: ReadonlyArray<{ file_path: string | null }>
}): HeatPayload {
  const sorted = [...input.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const paths = sorted.map((f) => f.path)
  const lines = sorted.map((f) => (Number.isFinite(f.lines) && f.lines > 0 ? Math.round(f.lines) : 0))
  const index = new Map(paths.map((p, i) => [p, i]))
  const reports = new Array<number>(paths.length).fill(0)
  const fixes = new Array<number>(paths.length).fill(0)
  const findings = new Array<number>(paths.length).fill(0)
  const match = frameMatcher(paths)

  const reportList: HeatPayload['report_list'] = []
  let unplaced = 0
  for (const r of input.openReports) {
    const hit = new Set<number>()
    for (const p of match(r.framePaths)) hit.add(index.get(p)!)
    for (const f of r.fixFiles) {
      const i = index.get(normalizePath(f))
      if (i !== undefined) hit.add(i)
    }
    if (hit.size === 0) {
      unplaced++
      continue
    }
    for (const i of hit) reports[i]++
    reportList.push({ id: r.id, summary: r.summary, severity: r.severity, status: r.status, paths: [...hit].sort((a, b) => a - b) })
  }
  for (const a of input.fixAttempts) {
    const seen = new Set<number>()
    for (const f of a.files_changed ?? []) {
      const i = index.get(normalizePath(f))
      if (i !== undefined && !seen.has(i)) {
        seen.add(i)
        fixes[i]++
      }
    }
  }
  for (const f of input.findings) {
    const i = f.file_path ? index.get(normalizePath(f.file_path)) : undefined
    if (i !== undefined) findings[i]++
  }
  return { paths, lines, reports, fixes, findings, report_list: reportList, unplaced_reports: unplaced }
}
