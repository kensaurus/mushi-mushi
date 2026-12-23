/**
 * FILE: already-fixed-proof.ts
 * PURPOSE: When a fix agent says a report is "already fixed", what counts as
 *          proof before Mushi closes the report and resolves its Sentry
 *          issue (ADR 0082, superseding that part of ADR 0076).
 *
 * Before, the agent's word was enough: the report was resolved and its
 * Sentry issue too. Locally, any commit the agent named that was on the base
 * branch closed it, however old. Proof now is one of:
 *
 *   site_watch_recheck  a site-watch report whose watched page loads cleanly
 *                       again (the watch's own re-check passed after the
 *                       report was filed). This keeps ADR 0076's reason: nine
 *                       critical site-watch reports stayed open for days.
 *   audit_recheck       a code-audit report whose deterministic check no
 *                       longer reproduces (the local worker runs it, see
 *                       packages/cli work-recheck.ts; it never reaches here).
 *   commit              a commit the agent named that is on the default
 *                       branch, newer than the report, and that changes a file
 *                       the report or its diagnosis names.
 *
 * Without proof the report stays open and says the agent thinks it is fixed
 * ("says fixed, waiting to confirm"). The pure parts here have a twin in the
 * CLI (packages/cli/src/commands/work-recheck.ts); both suites run the same
 * cases.
 *
 * Pure: no Deno globals, no npm: specifiers.
 */

/** @public: the server and CLI copies share one surface; not every export is used on each side. */
export type AlreadyFixedProofKind = 'site_watch_recheck' | 'audit_recheck' | 'commit'

/** @public */
export interface AlreadyFixedProof {
  kind: AlreadyFixedProofKind
  /** One sentence for the fix event and the team note. */
  detail: string
}

const SHA_RE = /\b([0-9a-f]{7,40})\b/g

/** @public Commit ids a verdict names (hex with both letters and digits), at most 3. */
export function namedCommits(text: string | null | undefined): string[] {
  return [...new Set([...String(text ?? '').matchAll(SHA_RE)].map((m) => m[1]!).filter((s) => /[a-f]/.test(s) && /\d/.test(s)))].slice(0, 3)
}

const CODE_PATH_RE =
  /(?:^|[\s`'"(\[<:=])((?:[\w@.-]+\/)*[\w@-][\w@.-]*\.(?:tsx?|jsx?|mjs|cjs|mts|cts|py|go|rb|rs|java|kt|kts|swift|vue|svelte|astro|php|cs|dart|ex|exs|scala|css|scss|sass|less|html|sql|graphql|gql))(?=$|[\s`'")\]>:,;.!?#])/g

/** Basenames too common to tie a commit to a report on their own. */
const GENERIC_BASENAMES = new Set(['index', 'main', 'app', 'utils', 'util', 'types', 'config', 'constants', 'mod', '__init__', 'helpers', 'styles', 'globals', 'layout', 'page', 'route'])

function stem(base: string): string {
  return base.replace(/\.[^.]+$/, '')
}

/**
 * Source files a report or its diagnosis names: paths in the description,
 * the component, the root cause and the suggested fix, and stack frames.
 * Leading `./`, `/`, `webpack://` and the like are dropped.
 */
export function filesNamedByReport(report: {
  summary?: string | null
  description?: string | null
  component?: string | null
  stage2_analysis?: { rootCause?: string | null; suggestedFix?: string | null; files?: unknown } | null
}): string[] {
  const s2 = report.stage2_analysis ?? null
  const extra = Array.isArray(s2?.files) ? (s2!.files as unknown[]).filter((f): f is string => typeof f === 'string') : []
  const text = [report.summary, report.description, report.component, s2?.rootCause, s2?.suggestedFix, ...extra]
    .filter(Boolean)
    .join('\n')
    // Web URLs name pages and bundles, not source files.
    .replace(/https?:\/\/\S+/gi, ' ')
    // Stack-frame schemes (webpack:///./src/x.ts, file:///src/x.ts) keep the path.
    .replace(/([\w+.-]+)(:\/\/+(?:\.\/)?)?/g, (all, name: string, slashes?: string) => {
      const start = slashes ? name.search(/\b[a-z]/i) : -1
      return start === -1 ? all : `${name.slice(0, start)} `
    })
  const out = new Set<string>()
  for (const m of text.matchAll(CODE_PATH_RE)) {
    const p = m[1]!.replace(/^(?:\.{1,2}\/)+/, '')
    if (p) out.add(p)
  }
  return [...out].slice(0, 50)
}

/**
 * Whether a changed file is one the report names: the same path, one path
 * ending with the other at a folder boundary, or, for a bare file name the
 * report gave, the same file name (not a generic one such as index.ts).
 * @public
 */
export function touchesNamedFile(changed: readonly string[], named: readonly string[]): string | null {
  for (const c of changed) {
    const cp = c.replace(/\\/g, '/').replace(/^\.?\/+/, '')
    for (const n of named) {
      const np = n.replace(/\\/g, '/').replace(/^\.?\/+/, '')
      if (!np.includes('/')) {
        // A bare file name: only a distinctive one (not index.ts) ties a commit to the report.
        const base = cp.split('/').pop() ?? cp
        if (base === np && !GENERIC_BASENAMES.has(stem(base).toLowerCase())) return cp
        continue
      }
      if (cp === np || cp.endsWith(`/${np}`) || np.endsWith(`/${cp}`)) return cp
    }
  }
  return null
}

/**
 * Whether a named commit proves the report is fixed: on the default branch,
 * committed after the report was first filed, and changing a file the report
 * names. Each failed condition is said, so the parked report tells a person
 * what was missing.
 */
export function judgeNamedCommit(
  commit: { sha: string; committedAt: string | null; onDefaultBranch: boolean; files: readonly string[] },
  report: { createdAt: string | null; named: readonly string[] },
): { ok: true; detail: string } | { ok: false; reason: string } {
  const short = commit.sha.slice(0, 9)
  if (!commit.onDefaultBranch) return { ok: false, reason: `commit ${short} is not on the default branch` }
  const at = Date.parse(commit.committedAt ?? '')
  const filed = Date.parse(report.createdAt ?? '')
  if (!Number.isFinite(at) || !Number.isFinite(filed)) return { ok: false, reason: `the date of commit ${short} or of the report is unknown` }
  if (at <= filed) return { ok: false, reason: `commit ${short} is older than the report, so it cannot be the fix` }
  if (report.named.length === 0) return { ok: false, reason: 'the report names no file a commit could be checked against' }
  const hit = touchesNamedFile(commit.files, report.named)
  if (!hit) return { ok: false, reason: `commit ${short} changes none of the files the report names` }
  return { ok: true, detail: `commit ${short} on the default branch is newer than the report and changes ${hit}` }
}
