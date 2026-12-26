/**
 * FILE: packages/server/supabase/functions/_shared/upkeep-pull-request.ts
 * PURPOSE: The one pull request of an upkeep run (ADR 0161): its text, and the calls to GitHub that open it.
 *
 * What it does on GitHub: create the run's own branch at the run's last commit, open one pull request, and mark it
 * ready and label it when the app's setting allows. It pushes no commit, moves no branch that exists, deletes none
 * and merges nothing.
 *
 * TRUST: names, paths and reasons in the text come from somebody's machine. They stand only inside code spans, with
 * nothing in them that could close the span, so a name can neither mention anybody nor close an issue nor pass for
 * a line that other parts of Mushi Mushi read from a pull request.
 */

import { AI_AUTOMATION_LINE, withAiGeneratedLine } from './ai-disclosure.ts'
import { ghFetch, openPullRequestForBranch } from './github-pr.ts'
import { githubJsonHeaders } from './github-pr-checks.ts'
import { branchCommit, githubJson, type OkRepo } from './upkeep-github.ts'
import { removedAssertionsText, type UpkeepNumbers } from './upkeep.ts'
import { usedByText, type UsedBy } from './upkeep-names.ts'
import type { UpkeepJobRow } from './upkeep-queue.ts'

/** Ours, so it starts no workflow of the app that listens for a common label. */
export const UPKEEP_LABEL = 'mushi-upkeep'
export const upkeepBranch = (runId: string) => `mushi/upkeep/${runId.slice(0, 8)}`

const short = (sha: string | null) => (sha ?? '').slice(0, 10)
/** Foreign words as they may stand in a code span: letters, digits and what a path or a name in code needs. */
const plain = (text: string) => text.replace(/[^\p{L}\p{N}_$.@#:()[\]+~,=/-]+/gu, ' ').trim().slice(0, 200)
const code = (text: string) => `\`${plain(text) || '?'}\``
const some = (list: readonly string[], max: number) => list.slice(0, max).map(code).join(', ') + (list.length > max ? ` and ${list.length - max} more` : '')

function whatOf(j: UpkeepJobRow): string {
  const { names, files } = j.item
  switch (j.item_kind) {
    case 'unused': return j.item.wholeFile || names.length === 0 ? `Unused file: ${some(files, 3)}` : `Unused: ${some(names, 5)} in ${some(files, 1)}`
    case 'copied': return `The same code in ${some(files, 3)}`
    case 'large_file': return `Very large: ${some(files, 1)}`
    case 'backlog': return `Backlog row ${names.length ? some(names, 1) : 'without a name'} in ${some(files, 1)}, done already`
  }
}

/** What was read or reported about a change, whichever of the two is there: the server's own numbers first. */
function assertionsOf(j: UpkeepJobRow): UpkeepNumbers['removedAssertions'] {
  const numbers = (j.server_check ?? j.machine_proof?.['numbers']) as { removedAssertions?: UpkeepNumbers['removedAssertions'] } | null | undefined
  return Array.isArray(numbers?.removedAssertions) ? numbers.removedAssertions : []
}

/** The sentence about removed assertions for the person who decides (ADR 0083); null when none left. */
export function upkeepRemovedAssertions(jobs: readonly UpkeepJobRow[]): string | null {
  return removedAssertionsText({ removedAssertions: jobs.flatMap(assertionsOf).map((r) => ({ ...r, names: r.names.map(plain) })) })
}

/** Whether the machine ran the project's type check before and after this change; a project may name none. */
function typeChecked(j: UpkeepJobRow): boolean {
  const ran = (when: 'before' | 'after') => (j.machine_proof?.[when] as { typecheck?: unknown } | undefined)?.typecheck === true
  return ran('before') && ran('after')
}

/** Title and text. `jobs` are the kept ones, the first job first; `commit` is the last one's. */
export function upkeepPullRequestText(jobs: readonly UpkeepJobRow[], commit: string): { title: string; body: string } {
  const n = jobs.length
  const changes = `${n} small change${n === 1 ? '' : 's'}`
  const removed = upkeepRemovedAssertions(jobs)
  const usedBy = jobs.flatMap((j) => {
    const text = usedByText((j.machine_proof?.['usedBy'] as UsedBy[] | undefined) ?? [])
    return text ? text.split('\n').map((line) => `- Job ${j.job}. ${line}`) : []
  })
  const backlog = jobs.some((j) => j.item_kind === 'backlog')
  const ran = jobs.filter((j) => j.item_kind !== 'backlog')
  const typed = ran.filter(typeChecked).length
  const checks = `${typed === ran.length ? 'the type check and the tests' : 'the tests'}, before and after each change${typed > 0 && typed < ran.length ? `, and the type check for ${typed} of the ${ran.length}` : ''}`
  const body = [
    `This pull request brings ${changes} that keep the behaviour of the app. Each one is a commit of its own, so you can read them one after the other.`,
    ['| Job | What a tool found | Commit |', '|---|---|---|', ...jobs.map((j) => `| ${j.job} | ${whatOf(j)} | ${short(j.commit_sha)} |`)].join('\n'),
    [
      '**What was checked**',
      '',
      '- Mushi Mushi read each commit on GitHub: how much it changes, in which files, and what it does to tests.',
      ...(ran.length
        ? [`- Checked on your machine: ${checks}. Mushi Mushi did not see that run, so wait for your own checks here.`, `- Both are about the commit ${commit}. A commit that is pushed here later was not checked by them.`]
        : [`- That is about the commit ${commit}. A commit that is pushed here later was not checked.`]),
      ...(backlog ? ['- For a backlog row no tests ran. The person who reads this pull request decides whether the row is really done.'] : []),
    ].join('\n'),
    ...(removed ? [`**Please look at this**\n\n${removed}`] : []),
    ...(usedBy.length ? [`**Places to look at**\n\n${usedBy.join('\n')}`] : []),
    '**To take it back:** close this pull request, and nothing changes. After the merge, revert it like any other; each change is also a commit you can revert alone if you merged without squashing.',
  ].join('\n\n')
  return { title: `chore: upkeep, ${changes}`, body: withAiGeneratedLine(body, AI_AUTOMATION_LINE) }
}

export interface UpkeepPr {
  number: number
  url: string
  state: 'open' | 'draft' | 'closed' | 'merged'
  head: string | null
}

/** Every pull request from the run's branch, open or not: there must never be a second one. */
export async function upkeepPullRequests(repo: OkRepo, branch: string): Promise<{ found: UpkeepPr[] } | { why: string }> {
  const r = await githubJson<Array<{ number: number; html_url: string; state: string; draft?: boolean; merged_at?: string | null; head?: { sha?: string; ref?: string } }>>(
    repo,
    `/pulls?state=all&per_page=100&head=${encodeURIComponent(`${repo.ref.owner}:${branch}`)}`,
    'the pull requests of the branch',
  )
  if ('why' in r) return r
  return {
    found: r.body
      .filter((p) => p.head?.ref === branch)
      .map((p) => ({ number: p.number, url: p.html_url, head: p.head?.sha ?? null, state: p.merged_at ? 'merged' as const : p.state !== 'open' ? 'closed' as const : p.draft ? 'draft' as const : 'open' as const })),
  }
}

/** The commits `head` has and the default branch has not, the oldest first. */
export async function commitsAhead(repo: OkRepo, base: string, head: string): Promise<{ shas: string[] } | { why: string }> {
  const r = await githubJson<{ ahead_by?: number; commits?: Array<{ sha: string }> }>(repo, `/compare/${encodeURIComponent(base)}...${head}`, 'the changes of this run')
  if ('why' in r) return r
  if (!Array.isArray(r.body.commits) || r.body.commits.length !== r.body.ahead_by) return { why: 'GitHub listed only a part of the commits' }
  return { shas: r.body.commits.map((c) => c.sha) }
}

/** The run's branch at this commit: there already, or created now. A branch that is somewhere else is left alone. */
export async function ensureUpkeepBranch(repo: OkRepo, branch: string, commit: string): Promise<{ ok: true } | { elsewhere: string } | { why: string }> {
  const at = await branchCommit(repo, branch)
  if ('why' in at) return at
  if (at.sha === commit) return { ok: true }
  if (at.sha) return { elsewhere: at.sha }
  await ghFetch(`https://api.github.com/repos/${repo.ref.owner}/${repo.ref.repo}/git/refs`, {
    method: 'POST',
    headers: { ...githubJsonHeaders(repo.token), 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: commit }),
  })
  return { ok: true }
}

/** `ready` false: the app keeps pull requests of its machines as drafts, so this one gets no label either. */
export async function openUpkeepPullRequest(repo: OkRepo, p: { base: string; branch: string; commit: string; title: string; body: string; ready: boolean }): Promise<UpkeepPr> {
  const pr = await openPullRequestForBranch({
    token: repo.token,
    owner: repo.ref.owner,
    repo: repo.ref.repo,
    base: p.base,
    branch: p.branch,
    title: p.title,
    body: p.body,
    labels: p.ready ? [UPKEEP_LABEL] : [],
    markReady: p.ready,
    headSha: p.commit,
  })
  return { number: pr.number, url: pr.url, head: p.commit, state: p.ready ? 'open' : 'draft' }
}
