/**
 * FILE: packages/server/supabase/functions/_shared/screens-setup.ts
 * PURPOSE: Screens' "Set it up for me" (owner, 2026-12-01: "make it easy to
 *          configure from the mushi console please? stop making it a hassle
 *          please"). Nobody copies a key: one press mints the capture key,
 *          saves it as the repo's MUSHI_API_KEY secret, sets MUSHI_PROJECT_ID,
 *          and opens (or finds) the workflow pull request. The route is
 *          api/routes/ux-capture-setup.ts; these are its pure rules.
 *
 *   - The key: scope `mcp:write`, the narrowest scope POST /v1/ux/captures and
 *     the scorecard upload/score routes accept (the SDK's report:write ships
 *     inside app bundles and is refused there). Its label marks it as this
 *     flow's, so a second press rotates it instead of adding another. Never a
 *     `ci-auto:` label: the SDK secret sync revokes those.
 *   - "Key set" is what GitHub's secret list says (its name and date, never
 *     its value) checked against the key Mushi minted: a secret older than
 *     the key, or a key revoked since, is not set.
 *   - A refusal names the permission GitHub wants and where to grant it.
 *
 * Pure: no Deno globals, no npm: imports, so vitest imports it directly.
 */

export const SCREENS_KEY_LABEL = 'Screens capture (GitHub Actions)'
export const SCREENS_KEY_SCOPES: readonly string[] = ['mcp:write']
export const SCREENS_SECRET_NAME = 'MUSHI_API_KEY'
export const SCREENS_VARIABLE_NAME = 'MUSHI_PROJECT_ID'
/** ux_runs.capture_source of a capture the workflow sent (Maestro, adb, the iOS simulator). */
export const SCREENS_WORKFLOW_SOURCES: readonly string[] = ['maestro', 'adb', 'simctl']
/**
 * ux_runs.status of a capture whose screens landed. A queued, failed or stopped capture took none
 * (hhtp 2026-12-05: "Last capture" was ticked for a build still running, and for one that failed).
 */
export const SCREENS_LANDED_STATUSES: readonly string[] = ['done']

/** GitHub's secret date and Mushi's key date can differ by a few seconds for one press. */
const CLOCK_SKEW_MS = 120_000

/**
 * - `set`: GitHub holds the key Mushi minted most recently, and it is active.
 * - `set_by_hand`: GitHub has the secret, but Mushi never minted one for it
 *   (someone added it by hand). Mushi cannot tell whether it still works.
 * - `stale`: GitHub holds an older key: the one Mushi set was rotated or
 *   revoked since.
 * - `missing`: GitHub has no such secret.
 * - `unknown`: GitHub would not say.
 */
export type ScreensKeyState = 'set' | 'set_by_hand' | 'stale' | 'missing' | 'unknown'

export interface FlowKeyRow {
  created_at: string
  is_active: boolean
}

/** Pure: whether the repo's MUSHI_API_KEY is the key Mushi minted for it. */
export function screensKeyState(
  secret: { present: true; updatedAt: string | null } | { present: false } | null,
  latestFlowKey: FlowKeyRow | null,
): ScreensKeyState {
  if (!secret) return 'unknown'
  if (!secret.present) return 'missing'
  if (!latestFlowKey) return 'set_by_hand'
  if (!latestFlowKey.is_active) return 'stale'
  const secretAt = secret.updatedAt ? Date.parse(secret.updatedAt) : NaN
  const keyAt = Date.parse(latestFlowKey.created_at)
  if (!Number.isFinite(secretAt) || !Number.isFinite(keyAt)) return 'set'
  return secretAt + CLOCK_SKEW_MS >= keyAt ? 'set' : 'stale'
}

export type ScreensVariableState = 'set' | 'wrong' | 'missing' | 'unknown'

/** Pure: the repo's MUSHI_PROJECT_ID holds this app's id. */
export function screensVariableState(variable: { present: true; value: string } | { present: false } | null, projectId: string): ScreensVariableState {
  if (!variable) return 'unknown'
  if (!variable.present) return 'missing'
  return variable.value.trim().toLowerCase() === projectId.toLowerCase() ? 'set' : 'wrong'
}

/** The key tick: done when GitHub has a key that works (or one added by hand) and the right app id. */
export function screensKeyDone(key: ScreensKeyState, variable: ScreensVariableState): boolean {
  return (key === 'set' || key === 'set_by_hand') && variable === 'set'
}

export type GithubAccessSource = 'app' | 'token'
export type GithubWriteArea = 'secrets' | 'variables' | 'workflows' | 'dispatch'

const PERMISSION: Record<GithubWriteArea, { app: string; token: string; verb: string }> = {
  secrets: { app: 'Secrets: Read and write', token: 'Secrets: Read and write (a classic token needs the repo scope)', verb: 'save the capture key' },
  variables: { app: 'Variables: Read and write', token: 'Variables: Read and write (a classic token needs the repo scope)', verb: 'save the app id' },
  workflows: { app: 'Workflows: Read and write', token: 'Workflows: Read and write (a classic token needs the workflow scope)', verb: 'add the capture workflow' },
  dispatch: { app: 'Contents: Read and write', token: 'Contents: Read and write (a classic token needs the repo scope)', verb: 'start a capture' },
}

/** The GitHub App permission key for each area, as the installation token mint states them. */
const APP_PERMISSION_KEY: Record<GithubWriteArea, string> = {
  secrets: 'secrets',
  variables: 'actions_variables',
  workflows: 'workflows',
  dispatch: 'contents',
}

/**
 * Pure: the areas the App installation says it may only read, from the
 * permissions GitHub states when it mints the token. Only an explicit `read`
 * or `none` refuses up front; an absent permission is left to GitHub's own
 * answer (a 403 then names it), so a key name GitHub spells differently
 * never blocks a write.
 */
export function appMissingWrites(permissions: Record<string, string> | null, areas: readonly GithubWriteArea[]): GithubWriteArea[] {
  if (!permissions) return []
  return areas.filter((a) => {
    const v = permissions[APP_PERMISSION_KEY[a]]
    return v === 'read' || v === 'none'
  })
}

export interface GithubRefusal {
  code: 'GITHUB_PERMISSION_MISSING' | 'GITHUB_ERROR'
  message: string
  /** The permission to grant, in GitHub's own words. */
  permission: string | null
  /** Where to grant it. */
  fixUrl: string | null
}

/** Where the owner of the repo grants the App's new permissions, or edits a token. */
export function githubGrantUrl(source: GithubAccessSource, ctx: { installationId?: number | null; owner?: string | null; ownerIsOrg?: boolean | null }): string {
  if (source === 'token') return 'https://github.com/settings/personal-access-tokens'
  if (ctx.installationId && ctx.ownerIsOrg && ctx.owner) {
    return `https://github.com/organizations/${encodeURIComponent(ctx.owner)}/settings/installations/${ctx.installationId}`
  }
  if (ctx.installationId) return `https://github.com/settings/installations/${ctx.installationId}`
  return 'https://github.com/settings/installations'
}

/**
 * Pure: what to tell the person when GitHub refused a write. 403 and 404 on
 * a repo Mushi can read mean a missing permission; anything else is GitHub
 * failing, which a retry may fix.
 */
export function githubRefusal(
  area: GithubWriteArea,
  status: number,
  ctx: { source: GithubAccessSource; repo: string; installationId?: number | null; owner?: string | null; ownerIsOrg?: boolean | null },
): GithubRefusal {
  const p = PERMISSION[area]
  if (status === 403 || status === 404) {
    const permission = ctx.source === 'app' ? p.app : p.token
    const who = ctx.source === 'app' ? "Mushi Mushi's GitHub App" : 'The GitHub token Mushi Mushi uses for this app'
    return {
      code: 'GITHUB_PERMISSION_MISSING',
      message: `${who} cannot ${p.verb} in ${ctx.repo}. Give it "${permission}", then press the button again.`,
      permission,
      fixUrl: githubGrantUrl(ctx.source, ctx),
    }
  }
  return {
    code: 'GITHUB_ERROR',
    message: `GitHub did not let Mushi Mushi ${p.verb} (HTTP ${status || 'no answer'}). Try again in a minute.`,
    permission: null,
    fixUrl: null,
  }
}

/** One step of "Set it up for me", as the console shows it. */
export interface SetupStepResult {
  step: 'key' | 'variable' | 'workflow'
  ok: boolean
  /** What happened, in plain words. */
  message: string
  permission?: string | null
  fixUrl?: string | null
  /** Why GitHub refused, when it was not a missing permission. */
  code?: string
}

/** Pure: the run a "Capture now" press started, as GitHub lists the workflow's runs. */
export interface CaptureRunSummary {
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  url: string
  startedAt: string
}

/** Pure: GitHub's run status and conclusion in one word. */
export function captureRunStatus(run: { status?: string | null; conclusion?: string | null }): CaptureRunSummary['status'] {
  if (run.status === 'queued' || run.status === 'waiting' || run.status === 'requested' || run.status === 'pending') return 'queued'
  if (run.status !== 'completed') return 'running'
  if (run.conclusion === 'success') return 'succeeded'
  if (run.conclusion === 'cancelled' || run.conclusion === 'skipped') return 'cancelled'
  return 'failed'
}
