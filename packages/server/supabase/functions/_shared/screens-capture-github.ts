/**
 * FILE: packages/server/supabase/functions/_shared/screens-capture-github.ts
 * PURPOSE: The GitHub side of Screens captures for a phone app: which repo
 *          and which access (the GitHub App installation first, then the
 *          app's stored token, never the platform token), and the debug APK
 *          the capture workflow uploaded (ADR 0079).
 *
 *          The server, not the computer that captures, finds the artifact and
 *          resolves its download address: GitHub answers the artifact's zip
 *          with a redirect that lasts about a minute, so the worker gets a
 *          fresh one with each claim and never holds a GitHub token.
 */

import type { getServiceClient } from './db.ts'
import { mintInstallationAccess, parseGithubRepoUrl, resolveProjectGithubToken } from './github.ts'
import { pickUxRepo, type UxRepoRow } from './ux-cloud.ts'
import { CAPTURE_APK_ARTIFACT } from './screens-capture-queue.ts'

type Db = ReturnType<typeof getServiceClient>

/** Which access a token is: the GitHub App installation, or a stored token. */
export type CaptureGithubSource = 'app' | 'token'

export interface CaptureRepoAccess {
  owner: string
  repo: string
  token: string | null
  branch: string | null
  installationId: number | null
  source: CaptureGithubSource | null
  /** The installation's permissions as GitHub stated them at the mint; null when unknown or a token. */
  permissions: Record<string, string> | null
}

/** The app's capture repo and the access Mushi has to it; null when the app links no GitHub repo. */
export async function captureRepoAccess(db: Db, projectId: string): Promise<CaptureRepoAccess | null> {
  const [{ data: rows }, { data: settings }] = await Promise.all([
    db.from('project_repos').select('repo_url, role, is_primary, default_branch, github_app_installation_id').eq('project_id', projectId),
    db.from('project_settings').select('github_repo_url').eq('project_id', projectId).maybeSingle(),
  ])
  const choice = pickUxRepo((rows ?? []) as UxRepoRow[], (settings as { github_repo_url?: string | null } | null)?.github_repo_url ?? null)
  const ref = parseGithubRepoUrl(choice?.repoUrl ?? null)
  if (!choice || !ref) return null
  // The App installation first (its permissions say what it may write), then the stored token.
  // Never the platform token: it could reach repos this project does not own.
  const installationId = choice.installationId && choice.installationId > 0 ? choice.installationId : null
  const app = installationId ? await mintInstallationAccess(installationId).catch(() => null) : null
  if (app) return { owner: ref.owner, repo: ref.repo, token: app.token, branch: choice.defaultBranch, installationId, source: 'app', permissions: app.permissions }
  const token = await resolveProjectGithubToken(db, projectId, null, { allowEnvFallback: false }).catch(() => null)
  return { owner: ref.owner, repo: ref.repo, token, branch: choice.defaultBranch, installationId, source: token ? 'token' : null, permissions: null }
}

const headers = (token: string) => ({ Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' })

/**
 * The debug APK artifact of one workflow run, checked: the run is in this
 * repo, it is the capture workflow, and it uploaded an unexpired artifact of
 * the fixed name. A run id the workflow sends is never trusted on its own.
 */
export async function findCaptureArtifact(
  r: { owner: string; repo: string; token: string },
  githubRunId: number,
  workflowFile: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; artifactId: number } | { ok: false; message: string }> {
  const api = `https://api.github.com/repos/${r.owner}/${r.repo}/actions`
  const run = await fetchImpl(`${api}/runs/${githubRunId}`, { headers: headers(r.token), signal: AbortSignal.timeout(10_000) }).catch(() => null)
  if (!run?.ok) return { ok: false, message: `GitHub did not find workflow run ${githubRunId} in ${r.owner}/${r.repo}.` }
  const j = (await run.json().catch(() => null)) as { path?: string; repository?: { full_name?: string } } | null
  if ((j?.repository?.full_name ?? '').toLowerCase() !== `${r.owner}/${r.repo}`.toLowerCase()) return { ok: false, message: 'That workflow run is in another repo.' }
  if (!j?.path || !j.path.endsWith(workflowFile)) return { ok: false, message: 'That workflow run is not the Mushi screens workflow.' }
  const list = await fetchImpl(`${api}/runs/${githubRunId}/artifacts?name=${encodeURIComponent(CAPTURE_APK_ARTIFACT)}&per_page=5`, { headers: headers(r.token), signal: AbortSignal.timeout(10_000) }).catch(() => null)
  if (!list?.ok) return { ok: false, message: 'GitHub did not list the run\'s files. Check that Mushi Mushi\'s GitHub access can read Actions.' }
  const a = (await list.json().catch(() => null)) as { artifacts?: Array<{ id?: number; name?: string; expired?: boolean }> } | null
  const hit = (a?.artifacts ?? []).find((x) => x.name === CAPTURE_APK_ARTIFACT && !x.expired && typeof x.id === 'number')
  if (!hit) return { ok: false, message: `The run uploaded no ${CAPTURE_APK_ARTIFACT}.` }
  return { ok: true, artifactId: hit.id! }
}

/** GitHub's short-lived download address of the artifact's zip (it answers with a redirect); null when it would not. */
export async function captureArtifactUrl(r: { owner: string; repo: string; token: string }, artifactId: number, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const res = await fetchImpl(`https://api.github.com/repos/${r.owner}/${r.repo}/actions/artifacts/${artifactId}/zip`, {
    headers: headers(r.token),
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null)
  if (!res || res.status < 300 || res.status >= 400) return null
  const at = res.headers.get('location')
  return at && /^https:\/\//.test(at) ? at : null
}
