/**
 * FILE: packages/server/supabase/functions/_shared/repo-target.ts
 * PURPOSE: Which of an app's linked repositories a fix goes to, read from the report itself, and
 *          what to do when the coding agent answers that the code is in another repository.
 *
 *          Before 2026-12-17 a dispatch that named no repository went to the app's primary one. Five
 *          verified backend bugs went to a frontend repository that way, the agent said so, and that
 *          answer closed the reports. Now the report's own words choose, and a wrong guess is
 *          corrected once (agent-verdict.ts rerouteWrongRepo).
 *
 * Pure: no Deno globals, no I/O.
 */

import { namedFiles } from './named-files.ts'

export interface LinkedRepo {
  id: string
  repo_url: string
  is_primary?: boolean | null
  path_globs?: readonly string[] | null
}

export interface RepoEvidence {
  component?: string | null
  title?: string | null
  summary?: string | null
  description?: string | null
  root_cause?: string | null
  suggested_fix?: string | null
}

/** Report columns pickRepo reads (PostgREST select). */
export const REPO_EVIDENCE_COLUMNS = 'component, title, summary, description, root_cause:stage2_analysis->>rootCause, suggested_fix:stage2_analysis->>suggestedFix'

/** "owner/name" of a GitHub address, as written; the name keeps its dots ("my.app"), only a last ".git" goes. */
export function repoFullName(url: string | null | undefined): string | null {
  const m = /github\.com[/:]([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?(?:[#?].*)?$/i.exec((url ?? '').trim())
  return m ? `${m[1]}/${m[2]}` : null
}

/** "kensaurus/app_backend" → { slug, name }, lower case; null when it is not a GitHub URL. */
export function repoNames(url: string): { slug: string; name: string } | null {
  const m = /github\.com[/:]([^/\s]+)\/([^/\s#?]+)/i.exec(url ?? '')
  const name = m?.[2]?.replace(/\.git$/i, '').toLowerCase()
  return m && name ? { slug: `${m[1]!.toLowerCase()}/${name}`, name } : null
}

const NAME_CHAR = /[\w-]/

/** Does the text name this repository, as a whole word ("app" is not named by "app-backend")? */
export function namesRepo(text: string | null | undefined, url: string): boolean {
  const n = repoNames(url)
  const t = (text ?? '').toLowerCase()
  if (!n || !t) return false
  for (let i = t.indexOf(n.name); i !== -1; i = t.indexOf(n.name, i + 1)) {
    if (!NAME_CHAR.test(t[i - 1] ?? ' ') && !NAME_CHAR.test(t[i + n.name.length] ?? ' ')) return true
  }
  return false
}

/** The single repository a text names; null when it names none, or more than one. */
function onlyNamed(text: string | null | undefined, repos: readonly LinkedRepo[]): LinkedRepo | null {
  const hit = repos.filter((r) => namesRepo(text, r.repo_url))
  return hit.length === 1 ? hit[0]! : null
}

const globRoot = (g: string) => g.replace(/\/\*\*?$/, '').replace(/^\.?\//, '')
const inGlobs = (path: string, globs: readonly string[]) => globs.some((g) => globRoot(g).length > 0 && path.startsWith(`${globRoot(g)}/`))

/**
 * The repository the report's evidence points to, strongest first: the component names it, then the
 * rest of the report names exactly one, then its files sit only in one repository's folders. Null when
 * the evidence does not single one out: the primary one is used, as before.
 */
export function pickRepo(report: RepoEvidence, repos: readonly LinkedRepo[]): { repo: LinkedRepo; why: string } | null {
  if (repos.length < 2) return null
  const byComponent = onlyNamed(report.component, repos)
  if (byComponent) return { repo: byComponent, why: "the report's component names it" }
  const text = [report.title, report.summary, report.description, report.root_cause, report.suggested_fix].filter(Boolean).join('\n')
  const byText = onlyNamed(text, repos)
  if (byText) return { repo: byText, why: 'the report names it' }
  // A folder two repositories share ("src/**") says nothing; one that only one of them has does.
  const only = new Set<LinkedRepo>()
  for (const f of namedFiles([report.component, text].filter(Boolean).join('\n'))) {
    const owners = repos.filter((r) => inGlobs(f, r.path_globs ?? []))
    if (owners.length === 1) only.add(owners[0]!)
  }
  return only.size === 1 ? { repo: [...only][0]!, why: "the report's files are in its folders" } : null
}

/**
 * The repository a dispatch runs on: the one a person (or a sibling fan-out) chose, else the one
 * Mushi Mushi read from the report or re-routed to. `routed_repo_id` is its own key on purpose:
 * `target_repo_id` also means "this repository only, past the dial" (isSiblingDispatch).
 */
export function dispatchRepoId(meta: unknown): string | null {
  const m = (meta ?? {}) as { target_repo_id?: unknown; routed_repo_id?: unknown }
  return typeof m.target_repo_id === 'string' ? m.target_repo_id : typeof m.routed_repo_id === 'string' ? m.routed_repo_id : null
}

export type WrongRepoNext =
  /** Send it once to this linked repository. */
  | { do: 'reroute'; repo: LinkedRepo }
  /** Leave it open, back in line, with why. */
  | { do: 'back_in_line'; why: string }

/**
 * After "the code is in another repository". `tried`: linked repositories an agent already said that
 * about. `canReroute`: a cloud job ran it, and that job was not itself a re-route. Never a close.
 */
export function afterWrongRepo(input: {
  repos: readonly LinkedRepo[]
  tried: ReadonlySet<string>
  canReroute: boolean
  reason: string | null
  report: RepoEvidence
}): WrongRepoNext {
  const left = input.repos.filter((r) => !input.tried.has(r.id))
  const name = (r: LinkedRepo) => repoNames(r.repo_url)?.slug ?? r.repo_url
  if (left.length === 0) {
    const n = input.repos.length
    return {
      do: 'back_in_line',
      why: n === 0
        ? 'The coding agent says the code is in another repository, and this app has none linked. Link it in Integrations, then start the fix again.'
        : `The coding agent says the code is not in ${n === 1 ? name(input.repos[0]!) : 'any of the repositories linked to this app'}. Link the right repository in Integrations, or start the fix yourself.`,
    }
  }
  const next = onlyNamed(input.reason, left) ?? pickRepo(input.report, left)?.repo ?? left.find((r) => r.is_primary) ?? left[0]!
  if (input.canReroute) return { do: 'reroute', repo: next }
  return { do: 'back_in_line', why: `The coding agent says the code is in another repository. ${name(next)} has not been tried: start the fix there.` }
}
