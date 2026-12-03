/**
 * FILE: apps/admin/src/lib/projectPresence.ts
 * PURPOSE: Remember, per browser, whether this account owns a project, so a
 *          failed or pending `/v1/admin/setup` fetch never flips the shell
 *          into the "create your first project" state (console audit
 *          2026-10-20, B1). Page stats banners share it through
 *          statsWithProjectPresence (B1a). Kept apart from useSetupStatus so
 *          supabase.ts can clear it on sign-out without an import cycle.
 */

/**
 * The last answer to "does this account own a project?" that a setup
 * response gave, kept per browser so a failed fetch on the next page load
 * does not read as "no projects". Only a resolved response writes it.
 */
const HAS_ANY_PROJECT_KEY = 'mushi:has_any_project'
let rememberedHasAnyProject: boolean | null = null

export function readRememberedHasAnyProject(): boolean | null {
  if (rememberedHasAnyProject !== null) return rememberedHasAnyProject
  try {
    const raw = typeof window === 'undefined' ? null : window.localStorage.getItem(HAS_ANY_PROJECT_KEY)
    if (raw === '1') rememberedHasAnyProject = true
    else if (raw === '0') rememberedHasAnyProject = false
  } catch {
    /* private mode / blocked storage: memory only */
  }
  return rememberedHasAnyProject
}

export function rememberHasAnyProject(value: boolean): void {
  rememberedHasAnyProject = value
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(HAS_ANY_PROJECT_KEY, value ? '1' : '0')
  } catch {
    /* non-fatal */
  }
}

/** Sign-out: the next account must not inherit this one's answer. */
export function forgetHasAnyProject(): void {
  rememberedHasAnyProject = null
  try {
    if (typeof window !== 'undefined') window.localStorage.removeItem(HAS_ANY_PROJECT_KEY)
  } catch {
    /* non-fatal */
  }
}

/**
 * App id → name from the last setup list, so a full reload can name the app
 * before `/v1/admin/setup` returns. Scheduled tests under All apps otherwise
 * showed an empty name for the whole request.
 */
const PROJECT_NAMES_KEY = 'mushi:project_names'
const MAX_PROJECT_NAMES = 40

function readProjectNames(): Record<string, string> {
  try {
    const raw = typeof window === 'undefined' ? null : window.localStorage.getItem(PROJECT_NAMES_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [id, name] of Object.entries(parsed)) {
      if (typeof name === 'string' && name.trim()) out[id] = name.trim()
    }
    return out
  } catch {
    return {}
  }
}

/** The name last seen for this app, or null when this browser has not loaded it. */
export function readRememberedProjectName(projectId: string | null | undefined): string | null {
  if (!projectId) return null
  return readProjectNames()[projectId] ?? null
}

/** Remember names from a setup response. Idempotent when nothing changed. */
export function rememberProjectNames(rows: readonly { id: string; name: string }[]): void {
  if (typeof window === 'undefined' || rows.length === 0) return
  const map = readProjectNames()
  let changed = false
  for (const row of rows) {
    const id = row.id.trim()
    const name = row.name.trim()
    if (!id || !name || id.length > 80 || name.length > 200) continue
    if (map[id] === name) continue
    map[id] = name
    changed = true
  }
  if (!changed) return
  const ids = Object.keys(map)
  if (ids.length > MAX_PROJECT_NAMES) {
    for (const id of ids.slice(0, ids.length - MAX_PROJECT_NAMES)) delete map[id]
  }
  try {
    window.localStorage.setItem(PROJECT_NAMES_KEY, JSON.stringify(map))
  } catch {
    /* non-fatal */
  }
}

/** Sign-out: the next account must not see this one's app names. */
export function forgetProjectNames(): void {
  try {
    if (typeof window !== 'undefined') window.localStorage.removeItem(PROJECT_NAMES_KEY)
  } catch {
    /* non-fatal */
  }
}

/**
 * Pure derivation shared by useSetupStatus and useActivationStatus: a
 * resolved response is the truth and is remembered; otherwise the remembered
 * answer stands in, and with nothing remembered we assume a project exists
 * (the common case for a returning user) until the response says otherwise.
 */
export function deriveHasAnyProject(
  response: { has_any_project: boolean } | null | undefined,
  remembered: boolean | null,
): { hasAnyProject: boolean; resolved: boolean } {
  if (response) return { hasAnyProject: response.has_any_project, resolved: true }
  return { hasAnyProject: remembered ?? true, resolved: false }
}

/**
 * Fill a page's empty stats while its request is pending or failed.
 * A resolved payload is merged over `empty` and wins, including
 * `hasAnyProject: false`. With no payload, the remembered answer stands in,
 * and with nothing remembered we assume a project exists — the same rule as
 * `deriveHasAnyProject` — so the banner does not say "create a project first".
 */
export function statsWithProjectPresence<T extends { hasAnyProject: boolean }>(
  data: T | null | undefined,
  empty: T,
): T {
  if (data) return { ...empty, ...data }
  return { ...empty, hasAnyProject: readRememberedHasAnyProject() ?? true }
}
