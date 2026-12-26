/**
 * Shared project domain types and helpers for Projects hub panels.
 */

import { CHIP_TONE } from '../../lib/chipTone'
import type { SdkStatus } from '../SdkVersionBadge'
import { consoleDate } from '../../lib/format'
import { isReadOnlyRole } from '../../lib/orgPermissions'

export type ScopePresetId = 'sdk' | 'mcp-read' | 'mcp-write' | 'voice' | 'runner' | 'worker' | 'ops'

export const SCOPE_PRESETS: Array<{ id: ScopePresetId; label: string; scopes: string[]; hint: string }> = [
  {
    id: 'sdk',
    label: 'SDK ingest',
    scopes: ['report:write'],
    hint: "For your app's Mushi Mushi SDK — submit reports, nothing else.",
  },
  {
    id: 'mcp-read',
    label: 'MCP read-only',
    scopes: ['mcp:read'],
    hint: 'Coding agent can browse reports, fixes, graph — but not act.',
  },
  {
    id: 'mcp-write',
    label: 'MCP read + write',
    scopes: ['mcp:write'],
    hint: 'Coding agent can run judge and change status. Turn on "Can ask to merge" or "Can ask to start fixes" on the key to let it ask; a person approves each one.',
  },
  {
    id: 'voice',
    label: 'Voice intake',
    scopes: ['voice:write'],
    hint: 'For a phone (iPhone Shortcut) — submit voice transcripts and confirm them, nothing else.',
  },
  {
    id: 'runner',
    label: 'Runner health',
    scopes: ['runner:write'],
    hint: "For mushi runner on a CI machine. It can only report runner health, so a stolen key can't read or change anything.",
  },
  {
    id: 'worker',
    label: 'Local worker',
    scopes: ['worker:run'],
    hint: 'For mushi work --daemon on your own machine. It can take reports for its lanes and record their fixes; it cannot merge, change settings or read keys.',
  },
  {
    id: 'ops',
    label: 'Ops events',
    scopes: ['ops:write'],
    hint: "For your app's server: it can only send payments, releases and alerts to Ops. Refused from a web page.",
  },
]

export function isScopePresetId(value: string | null | undefined): value is ScopePresetId {
  return SCOPE_PRESETS.some((p) => p.id === value)
}

export function scopeBadgeTone(scope: string): string {
  if (scope === 'mcp:write') return CHIP_TONE.danger
  // Asks to merge or start a fix (ADR 0088); a person approves each one.
  if (scope === 'fixes:merge' || scope === 'fixes:dispatch') return CHIP_TONE.warn
  if (scope === 'mcp:read') return CHIP_TONE.info
  // Narrow write-only keys (a phone, a CI machine, Lazycow) share one tone.
  if (scope === 'voice:write' || scope === 'runner:write' || scope === 'worker:run' || scope === 'ops:write' || scope === 'videos:write') return CHIP_TONE.warn
  return CHIP_TONE.neutral
}

export interface ApiKey {
  id: string
  key_prefix: string
  created_at: string
  is_active: boolean
  revoked: boolean
  scopes?: string[]
  label?: string | null
  last_seen_at?: string | null
  last_seen_origin?: string | null
  last_seen_user_agent?: string | null
  last_seen_endpoint_host?: string | null
}

/**
 * Active / never-used key counts for ONE project. The setup readout used the
 * workspace-wide totals from /projects/stats next to one project's name and
 * key prefixes, so the two disagreed (QA bug 135).
 */
export function projectKeyCounts(keys: readonly Pick<ApiKey, 'is_active' | 'last_seen_at'>[]): {
  active: number
  neverSeen: number
} {
  const active = keys.filter((k) => k.is_active)
  return { active: active.length, neverSeen: active.filter((k) => !k.last_seen_at).length }
}

type PdcaStageId = 'plan' | 'do' | 'check' | 'act'

/** 'guest': a team the user is not on but sees an app in (GET /v1/org, review r5). */
export type OrgRole = 'owner' | 'admin' | 'member' | 'viewer' | 'guest' | null

export interface ProjectRepoLite {
  id: string
  repo_url: string | null
  role: string | null
  default_branch: string | null
  is_primary: boolean
  indexing_enabled: boolean
  last_indexed_at: string | null
  last_index_attempt_at: string | null
  last_index_error: string | null
  github_app_connected: boolean
  /** Last sweep, complete or partial (older servers omit it). */
  index_swept_at?: string | null
  /** complete | filling | capped | stalled */
  index_coverage_state?: string | null
  index_files_indexed?: number | null
  index_files_eligible?: number | null
}

interface SeverityBreakdown {
  critical: number
  major: number
  minor: number
  trivial: number
  other: number
  total: number
}

export interface Project {
  id: string
  name: string
  slug: string
  /** The app's own store icon; null when it has none. */
  icon_url?: string | null
  /** The app's live address; null when none is saved. */
  site_url?: string | null
  created_at: string
  organization_id: string | null
  organization_role: OrgRole
  /** Server-computed (api/_shared/project-capabilities.ts). Absent on older servers. */
  my_role?: 'owner' | 'admin' | 'member' | 'viewer' | null
  /** May mint/rotate/revoke keys and change SDK, assistant and identity settings. */
  can_manage?: boolean
  /** May rename and delete the project. */
  can_delete?: boolean
  api_keys: ApiKey[]
  active_key_count: number
  member_count: number
  members: Array<{ user_id: string; role: string }>
  report_count: number
  last_report_at: string | null
  pdca_bottleneck: PdcaStageId | null
  pdca_bottleneck_label: string | null
  pdca_bottleneck_count?: number | null
  failed_fixes_preview?: Array<{
    id: string
    report_id: string
    error_head: string | null
    report_title: string | null
  }>
  sdk_package?: string | null
  sdk_version?: string | null
  sdk_latest_version?: string | null
  sdk_deprecation_message?: string | null
  sdk_status?: SdkStatus
  plan_tier?: string | null
  data_residency_region?: string | null
  primary_repo?: ProjectRepoLite | null
  repos?: ProjectRepoLite[]
  indexed_file_count?: number
  severity_breakdown_30d?: SeverityBreakdown
  sentry_connected?: boolean
  sentry_connected_reports_30d?: number
  trend_7d?: {
    last7d: number
    prev7d: number
    delta: number
    direction: 'up' | 'down' | 'flat'
  }
  /** Store titles last seen in the daily icon lookup (ADR 0126). Absent on older servers. */
  store_names?: { app_store?: string; google_play?: string }
  /** Short store names that differ from `name`, Google Play first. */
  store_name_suggestions?: string[]
  /** When true, a changed store title renames this app to its short form. */
  name_follows_store?: boolean
}

/**
 * Rename / Delete. Uses the server's `can_delete`. The old guess read a null
 * `organization_role` as "owner", but it is null for anyone who reaches the
 * project through a project_members row or a legacy owner_id, so those
 * users saw Rename and Delete and always got a 403 (QA bug 129).
 */
export function canDeleteProject(project: Project): boolean {
  if (typeof project.can_delete === 'boolean') return project.can_delete
  return project.organization_role === 'owner' || project.organization_role === 'admin'
}

/**
 * Keys, SDK config, assistant and signed identity: owner/admin only on the
 * server. Members saw these controls and got 403s, "Project not found" or a
 * spinner that never ended (QA bug 128).
 */
export function canManageProject(project: Pick<Project, 'organization_role' | 'can_manage'>): boolean {
  if (typeof project.can_manage === 'boolean') return project.can_manage
  return project.organization_role === 'owner' || project.organization_role === 'admin'
}

/**
 * False for a known viewer, and for a guest (no team role, and the server says they do not manage
 * the app): the server refuses every change they make. Unknown stays true and the server decides.
 */
export function canChangeProject(project: Pick<Project, 'organization_role' | 'can_manage'>): boolean {
  if (project.can_manage === true) return true
  return project.organization_role ? !isReadOnlyRole(project.organization_role) : project.can_manage !== false
}

export const LINK_CHIP_CLASS =
  'inline-flex items-center justify-center px-2 py-1 text-xs font-medium rounded-sm gap-1.5 ' +
  'border border-edge text-fg-secondary hover:bg-surface-overlay hover:text-fg ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-surface ' +
  'motion-safe:transition-opacity motion-safe:duration-150'

export function relativeTime(iso: string | null): string {
  if (!iso) return 'never'
  const ms = Date.now() - new Date(iso).getTime()
  if (ms < 60_000) return 'just now'
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m ago`
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h ago`
  if (ms < 30 * 86_400_000) return `${Math.floor(ms / 86_400_000)}d ago`
  return consoleDate(iso)
}

export function shortRepoLabel(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const u = new URL(url)
    const trimmed = u.pathname.replace(/^\/+/, '').replace(/\.git$/, '')
    return trimmed || u.host
  } catch {
    return url
  }
}

export type IndexHealth = 'ok' | 'partial' | 'stale' | 'failed' | 'off' | 'never'

/**
 * The last successful sweep: `last_indexed_at` moves only when the whole repo
 * was covered, `index_swept_at` on every sweep, so take the later one.
 */
export function lastIndexSweepAt(repo: Pick<ProjectRepoLite, 'last_indexed_at' | 'index_swept_at'>): string | null {
  const a = repo.last_indexed_at
  const b = repo.index_swept_at ?? null
  if (!a) return b
  if (!b) return a
  return new Date(b) > new Date(a) ? b : a
}

export function indexHealth(repo: ProjectRepoLite): IndexHealth {
  if (!repo.indexing_enabled) return 'off'
  const swept = lastIndexSweepAt(repo)
  if (
    repo.last_index_error &&
    (!swept ||
      (repo.last_index_attempt_at &&
        new Date(repo.last_index_attempt_at) > new Date(swept)))
  ) {
    return 'failed'
  }
  if (!swept) return 'never'
  const ageMs = Date.now() - new Date(swept).getTime()
  if (ageMs > 7 * 86_400_000) return 'stale'
  if (
    repo.index_coverage_state === 'filling' ||
    repo.index_coverage_state === 'capped' ||
    repo.index_coverage_state === 'stalled'
  ) {
    return 'partial'
  }
  return 'ok'
}

/** "1,500 of 4,700 files" when the last sweep measured coverage. */
export function indexCoverageText(repo: Pick<ProjectRepoLite, 'index_files_indexed' | 'index_files_eligible'>): string | null {
  if (repo.index_files_indexed == null || repo.index_files_eligible == null) return null
  return `${repo.index_files_indexed.toLocaleString('en-US')} of ${repo.index_files_eligible.toLocaleString('en-US')} files`
}

export const INDEX_HEALTH_LABEL: Record<IndexHealth, string> = {
  ok: 'Indexed',
  stale: 'Stale',
  failed: 'Failed',
  off: 'Off',
  never: 'Pending',
  // "Partial" beside the repo did not say what was partial (Screens check 2026-12-05).
  partial: 'Partly indexed',
}

export const INDEX_HEALTH_CHIP_TONE: Record<IndexHealth, 'ok' | 'warn' | 'danger' | 'neutral'> = {
  ok: 'ok',
  stale: 'warn',
  failed: 'danger',
  off: 'neutral',
  never: 'neutral',
  partial: 'warn',
}

/** "+2 reports, 7d": the change against the week before, with its unit (2026-11-18 round 2: "+2 7d" had none). */
export function trendLabel(trend: { direction: 'up' | 'down' | 'flat'; delta: number }): string {
  const n = Math.abs(trend.delta)
  const sign = trend.direction === 'up' ? '+' : trend.direction === 'down' ? '−' : ''
  return `${sign}${n} ${n === 1 ? 'report' : 'reports'}, 7d`
}

/**
 * The install guide opens on its own only while Mushi Mushi has not heard from the app's SDK. An app with
 * an older version has its own update button, and the full guide under it hid the rest of the page.
 */
export function installGuideOpenByDefault(project: Pick<Project, 'sdk_status'>): boolean {
  return !project.sdk_status || project.sdk_status === 'unknown'
}
