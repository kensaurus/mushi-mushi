// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/mcp/src/project-resolution.ts
 * PURPOSE: One MCP server for all projects (ADR 0075 §8). When a tool call
 *          names no project, the stdio server picks the project whose repo
 *          matches the git remote of the folder it runs in. These are the
 *          pure parts: parse a remote URL, match it, and look a project up by
 *          id or name. server.ts does the network and the git call.
 */

export interface ResolvableProject {
  id: string
  name?: string | null
  /** Repo URLs the project is connected to (project_settings.github_repo_url, codebase_repo_url). */
  repoUrls?: readonly (string | null | undefined)[] | null
}

type ProjectMatch =
  | { kind: 'one'; id: string }
  | { kind: 'ambiguous'; ids: string[] }
  | { kind: 'none' }

/**
 * `host/owner/repo`, lower-cased, for any common git remote spelling:
 * `git@github.com:Owner/Repo.git`, `https://github.com/owner/repo/`,
 * `ssh://git@github.com/owner/repo.git`, `https://user:token@host/owner/repo`.
 * Returns null for anything that does not name a host and a path.
 *
 * @internal exported for tests
 */
export function repoKeyOf(url: string | null | undefined): string | null {
  if (!url) return null
  let raw = url.trim()
  if (!raw) return null
  // scp-like ssh: git@host:owner/repo(.git)
  const scp = /^[\w.-]+@([\w.-]+):(?!\/)(.+)$/.exec(raw)
  if (scp) raw = `ssh://${scp[1]}/${scp[2]}`
  let host: string
  let path: string
  try {
    const parsed = new URL(raw.includes('://') ? raw : `https://${raw}`)
    host = parsed.hostname
    path = parsed.pathname
  } catch {
    return null
  }
  const parts = path
    .replace(/\.git\/?$/i, '')
    .split('/')
    .filter(Boolean)
  if (!host || parts.length < 2) return null
  return `${host}/${parts.join('/')}`.toLowerCase()
}

/** The project(s) connected to the repo at `remoteUrl`. Two projects on one repo is ambiguous, never a guess. */
export function matchProjectByRemote(
  projects: readonly ResolvableProject[],
  remoteUrl: string | null | undefined,
): ProjectMatch {
  const key = repoKeyOf(remoteUrl)
  if (!key) return { kind: 'none' }
  const ids = projects
    .filter((p) => (p.repoUrls ?? []).some((u) => repoKeyOf(u) === key))
    .map((p) => p.id)
  const unique = [...new Set(ids)]
  if (unique.length === 1) return { kind: 'one', id: unique[0]! }
  if (unique.length > 1) return { kind: 'ambiguous', ids: unique }
  return { kind: 'none' }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A project id is a UUID; anything else passed as `projectId` is read as a project name. */
export function looksLikeProjectId(ref: string): boolean {
  return UUID.test(ref.trim())
}

/** Find a project by exact id, or by name ignoring case and surrounding spaces. */
export function findProjectByRef(projects: readonly ResolvableProject[], ref: string): ProjectMatch {
  const wanted = ref.trim()
  if (!wanted) return { kind: 'none' }
  const byId = projects.find((p) => p.id === wanted)
  if (byId) return { kind: 'one', id: byId.id }
  const lower = wanted.toLowerCase()
  const ids = projects.filter((p) => (p.name ?? '').trim().toLowerCase() === lower).map((p) => p.id)
  if (ids.length === 1) return { kind: 'one', id: ids[0]! }
  if (ids.length > 1) return { kind: 'ambiguous', ids }
  return { kind: 'none' }
}
