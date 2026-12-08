/**
 * FILE: packages/server/supabase/functions/_shared/repo-hook-check.ts
 * PURPOSE: A fix that stopped at the app repo's own git hook (pre-push or pre-commit), and the
 *          evidence that the hook check fails for every fix, not only this one (ADR 0131 N3/N4).
 *
 * REGRESSION (live walk 2026-12-08, yen-yen report 2c2c9046): the bug page said "Fix failed. The
 * details are below." with Try again. The local worker's push had been refused by the repo's own
 * pre-push hook ("hook steps failed: knip-all. knip-all: Unused files (16) | …"), the same check had
 * refused the fixes of 7 bugs in 14 days, and Try again would fail the same way.
 *
 * A hook failure is a fact read from the attempt's error. "It blocks every push" is never guessed:
 * it holds only when the same checks refused the fix of at least one OTHER bug in the window. The
 * fix never reached GitHub, so nothing shows which files the check complained about; the console
 * says what was seen ("stopped the fixes of N other bugs"), not that the code is outside the diff.
 *
 * Pure (no Deno globals, no npm: specifiers): bug-state.ts, stuck-causes.ts and vitest import it.
 */

/** The error of a run a git hook in the app's repo refused (the CLI's `mushi work` wording, husky's). */
const HOOK_FAILURE_RE = /hook steps failed:|husky - pre-(?:commit|push)|pre-(?:commit|push) hook|git (?:commit|push) failed/i

/** True when a git hook in the app's repo refused the run's commit or push (broad: the Pipeline's groups). */
export function isHookFailure(error: string | null | undefined): boolean {
  return HOOK_FAILURE_RE.test(error ?? '')
}

/**
 * True only when the message says a hook refused it. A bare "git push failed" is often GitHub
 * refusing the worker's sign-in, which the bug page must not call the repo's own check.
 */
const HOOK_REFUSAL_RE = /hook steps failed:|pre-(?:commit|push) hook (?:refused|failed)|husky - pre-(?:commit|push)/i
export function isHookRefusal(error: string | null | undefined): boolean {
  return HOOK_REFUSAL_RE.test(error ?? '')
}

/**
 * The checks a git hook failure names: "hook steps failed: readme-counts, lint. …"
 * → ['readme-counts', 'lint']. Empty when the message names none.
 */
export function hookCheckNames(error: string | null | undefined): string[] {
  const m = /hook steps failed:\s*([^.\n]+)/i.exec(error ?? '')
  if (!m) return []
  return [...new Set(m[1]!.split(',').map((s) => s.trim()).filter((s) => s.length > 0 && s.length <= 60))]
}

/** How the evidence is read: the last 14 days of failed runs. */
export const REPO_CHECK_WINDOW_DAYS = 14

/** What bug_state carries when the repo's own check blocks fixes beyond this one. */
export interface RepoCheckBlock {
  /** The checks the hook named (["knip-all"]). */
  checks: string[]
  /** Other bugs whose fix the same checks refused in the window. */
  others: number
  /** The earliest such refusal in the window (ISO): the console says "since <date>" in the viewer's day. */
  since: string
}

/** One failed run, as the evidence read returns it. */
export interface HookFailureRow {
  report_id: string
  error: string | null
  created_at: string
}

/** The same checks, whatever their order: "knip-all|lint". Null when the hook named none. */
function checkKey(error: string | null | undefined): string | null {
  const names = hookCheckNames(error)
  return names.length ? [...names].sort().join('|') : null
}

/**
 * For each report whose newest attempt a named hook check refused, the block when the same checks
 * refused the fix of at least one other report in `rows` (one project's recent failed runs).
 * Reports with no such evidence are absent: their bug keeps Try again.
 */
export function repoCheckBlocks(
  latestByReport: ReadonlyMap<string, { error?: string | null; status?: string | null } | null | undefined>,
  rows: readonly HookFailureRow[],
): Map<string, RepoCheckBlock> {
  const byKey = new Map<string, { reports: Set<string>; since: string }>()
  for (const r of rows) {
    if (!isHookRefusal(r.error)) continue
    const key = checkKey(r.error)
    if (!key) continue
    const g = byKey.get(key) ?? { reports: new Set<string>(), since: r.created_at }
    g.reports.add(r.report_id)
    if (r.created_at < g.since) g.since = r.created_at
    byKey.set(key, g)
  }
  const out = new Map<string, RepoCheckBlock>()
  for (const [reportId, latest] of latestByReport) {
    if (!latest || (latest.status ?? '').toLowerCase() !== 'failed' || !isHookRefusal(latest.error)) continue
    const key = checkKey(latest.error)
    const g = key ? byKey.get(key) : undefined
    if (!g) continue
    const others = [...g.reports].filter((id) => id !== reportId).length
    if (others < 1) continue
    out.set(reportId, { checks: hookCheckNames(latest.error), others, since: g.since })
  }
  return out
}
