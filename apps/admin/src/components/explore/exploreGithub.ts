/**
 * GitHub links from the Explore map. The index has no commit per file, so
 * links point at the default branch (`HEAD`), which is what was indexed.
 */

/** `owner/repo` from a GitHub URL (https, ssh or `owner/repo`), or null. */
export function parseGithubRepo(repoUrl: string | null | undefined): { owner: string; repo: string } | null {
  if (!repoUrl) return null
  const s = repoUrl.trim()
  const m =
    /github\.com[/:]([A-Za-z0-9][\w.-]*)\/([\w.-]+?)(?:\.git)?\/?$/.exec(s) ??
    (s.includes(':') ? null : /^([A-Za-z0-9][\w.-]*)\/([\w.-]+?)(?:\.git)?$/.exec(s))
  return m ? { owner: m[1], repo: m[2] } : null
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/')
}

/** A file on GitHub, with its line range when known. */
export function githubFileUrl(
  repoUrl: string | null | undefined,
  path: string,
  lineStart?: number | null,
  lineEnd?: number | null,
): string | null {
  const r = parseGithubRepo(repoUrl)
  if (!r || !path) return null
  const lines = lineStart != null && lineStart > 1 ? `#L${lineStart}${lineEnd != null && lineEnd > lineStart ? `-L${lineEnd}` : ''}` : ''
  return `https://github.com/${r.owner}/${r.repo}/blob/HEAD/${encodePath(path)}${lines}`
}

/** A folder on GitHub. */
export function githubTreeUrl(repoUrl: string | null | undefined, path: string): string | null {
  const r = parseGithubRepo(repoUrl)
  if (!r || !path) return null
  return `https://github.com/${r.owner}/${r.repo}/tree/HEAD/${encodePath(path)}`
}
