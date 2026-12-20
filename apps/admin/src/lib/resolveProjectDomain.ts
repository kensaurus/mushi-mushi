/**
 * FILE: apps/admin/src/lib/resolveProjectDomain.ts
 * PURPOSE: Admin-specific favicon source merging + heartbeat helpers.
 *          Domain resolution lives in @mushi-mushi/core/favicon.
 */

import { RESOLVED_PUBLIC_ORIGIN } from './env'
import type { SetupProject, SetupStepDiagnostic } from './useSetupStatus'
import type { ProjectSnapshot } from './projectSnapshotTypes'
import { sdkFreshness } from './heartbeat'
import { CHIP_TONE } from './chipTone'
import {
  projectInitials,
  projectInitialsThemeIndex,
  type ProjectFaviconSource,
} from '@mushi-mushi/core'

export type { ProjectFaviconSource }
export {
  projectInitials,
}

const INITIALS_CHIP_THEMES = [
  CHIP_TONE.info,
  CHIP_TONE.brand,
  CHIP_TONE.warn,
  CHIP_TONE.ok,
  CHIP_TONE.accent,
] as const

/** Stable accent so the same project always gets the same initials colour. */
export function projectInitialsChipClass(projectId: string): string {
  return INITIALS_CHIP_THEMES[projectInitialsThemeIndex(projectId)]!
}

/**
 * The console's own hosting origin serves many apps under paths, so its root
 * favicon is never an app's icon (MUSHI_PUBLIC_ORIGIN; config, not a tenant list).
 */
export const FAVICON_SHARED_HOSTS: readonly string[] = (() => {
  try {
    return [new URL(RESOLVED_PUBLIC_ORIGIN).hostname.toLowerCase()]
  } catch {
    return []
  }
})()

/**
 * Where an app's icon is read from: its saved live address when that is a site of its own, else the
 * origin its SDK last reported. Solo Boss's keys had only reported from the console's host, so it
 * showed initials although its address was saved (2026-12-20).
 */
function ownOrigin(siteUrl: string | null | undefined, sdkOrigin: string | null): string | null {
  if (!siteUrl) return sdkOrigin
  try {
    const url = new URL(siteUrl)
    const ownSite = url.pathname.replace(/\/+$/, '') === '' && !FAVICON_SHARED_HOSTS.includes(url.hostname.toLowerCase())
    return ownSite ? url.origin : sdkOrigin
  } catch {
    return sdkOrigin
  }
}

/** The icon source of a row from GET /v1/admin/projects (Manage apps). */
export function faviconSourceFromRow(
  project: Pick<ProjectSnapshot, 'id' | 'name' | 'slug' | 'primary_repo' | 'api_keys' | 'icon_url' | 'site_url'>,
): ProjectFaviconSource {
  return {
    project_id: project.id,
    project_name: project.name,
    project_slug: project.slug,
    sdk_origin: ownOrigin(project.site_url, sdkOriginFromApiKeys(project.api_keys)),
    repo_url: project.primary_repo?.repo_url ?? null,
    icon_url: project.icon_url ?? null,
    shared_hosts: FAVICON_SHARED_HOSTS,
  }
}

/** Merge setup checklist + projects snapshot into a favicon source. */
export function faviconSourceFromProject(
  setup: Pick<SetupProject, 'project_id' | 'project_name' | 'project_slug' | 'steps'>,
  snapshot?: Pick<ProjectSnapshot, 'primary_repo' | 'api_keys' | 'icon_url' | 'site_url'> | null,
): ProjectFaviconSource {
  const sdkFromSetup = sdkOriginFromSetupProject(setup as SetupProject)
  const sdkFromKeys = sdkOriginFromApiKeys(snapshot?.api_keys)
  return {
    project_id: setup.project_id,
    project_name: setup.project_name,
    project_slug: setup.project_slug,
    sdk_origin: ownOrigin(snapshot?.site_url, sdkFromSetup ?? sdkFromKeys),
    repo_url: snapshot?.primary_repo?.repo_url ?? null,
    icon_url: snapshot?.icon_url ?? null,
    shared_hosts: FAVICON_SHARED_HOSTS,
  }
}

/**
 * Pull the SDK heartbeat origin off the setup checklist payload.
 * @internal Exported for tests only.
 */
export function sdkOriginFromSetupProject(project: SetupProject): string | null {
  return sdkDiagnosticFromSetupProject(project)?.last_sdk_origin ?? null
}

function sdkDiagnosticFromSetupProject(project: SetupProject): SetupStepDiagnostic | null {
  const sdkStep = project.steps.find((s) => s.id === 'sdk_installed')
  return sdkStep?.diagnostic ?? null
}

/** Compact relative time for dense chrome (switcher rows, chips). */
function formatHeartbeatAgo(iso: string | null | undefined): string | null {
  if (!iso) return null
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return null
  const seconds = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (seconds < 30) return 'just now'
  if (seconds < 90) return '1m ago'
  if (seconds < 60 * 60) return `${Math.round(seconds / 60)}m ago`
  if (seconds < 60 * 90) return '1h ago'
  if (seconds < 60 * 60 * 24) return `${Math.round(seconds / 3600)}h ago`
  if (seconds < 60 * 60 * 36) return '1d ago'
  return `${Math.round(seconds / 86400)}d ago`
}

/**
 * Human-readable origin for heartbeat rows — host + optional path.
 * @internal Exported for tests only.
 */
export function formatHeartbeatOrigin(origin: string | null | undefined): string | null {
  if (!origin?.trim()) return null
  try {
    const url = new URL(origin.includes('://') ? origin : `https://${origin}`)
    const path = url.pathname && url.pathname !== '/' ? url.pathname : ''
    return `${url.hostname}${path}`
  } catch {
    const trimmed = origin.trim()
    return trimmed.length > 36 ? `${trimmed.slice(0, 36)}…` : trimmed
  }
}

/**
 * live/stale/cold follow the SDK key legend (`sdkFreshness`): under 1h, up to 7d, after.
 * @internal Exported for tests only.
 */
export type HeartbeatTone = 'live' | 'stale' | 'cold' | 'mismatch' | 'none'

/** @internal Exported for tests only. */
export function heartbeatTone(
  diagnostic: SetupStepDiagnostic | null,
  adminEndpointHost?: string | null,
): HeartbeatTone {
  if (!diagnostic?.last_sdk_seen_at) return 'none'
  const ts = Date.parse(diagnostic.last_sdk_seen_at)
  if (!Number.isFinite(ts)) return 'none'
  if (
    adminEndpointHost &&
    diagnostic.last_sdk_endpoint_host &&
    adminEndpointHost !== diagnostic.last_sdk_endpoint_host
  ) {
    return 'mismatch'
  }
  const freshness = sdkFreshness(diagnostic.last_sdk_seen_at)
  return freshness === 'healthy' ? 'live' : freshness === 'cold' ? 'cold' : 'stale'
}

export interface ProjectHeartbeatSummary {
  tone: HeartbeatTone
  ago: string | null
  origin: string | null
  endpointHost: string | null
  tooltip: string
}

export function summarizeProjectHeartbeat(
  project: SetupProject,
  adminEndpointHost?: string | null,
): ProjectHeartbeatSummary {
  const diagnostic = sdkDiagnosticFromSetupProject(project)
  const tone = heartbeatTone(diagnostic, adminEndpointHost)
  const ago = formatHeartbeatAgo(diagnostic?.last_sdk_seen_at)
  const origin = formatHeartbeatOrigin(diagnostic?.last_sdk_origin)
  const endpointHost = diagnostic?.last_sdk_endpoint_host ?? null

  if (tone === 'none') {
    return {
      tone,
      ago: null,
      origin: null,
      endpointHost: null,
      tooltip: 'SDK has not heartbeated yet — load a page with the widget installed.',
    }
  }

  if (tone === 'mismatch') {
    return {
      tone,
      ago,
      origin,
      endpointHost,
      tooltip: `SDK last reached ${endpointHost ?? 'another backend'} but this admin reads ${adminEndpointHost ?? 'a different host'}.`,
    }
  }

  const parts = [`SDK seen ${ago ?? 'recently'}`]
  if (origin) parts.push(`from ${origin}`)
  if (endpointHost) parts.push(`via ${endpointHost}`)

  return {
    tone,
    ago,
    origin,
    endpointHost,
    tooltip: parts.join(' · '),
  }
}

/** Best-effort origin from project API keys (projects list endpoint). */
export function sdkOriginFromApiKeys(
  keys: Array<{ is_active?: boolean; revoked?: boolean; last_seen_origin?: string | null }> | undefined,
): string | null {
  if (!keys?.length) return null
  const live = keys.find((k) => k.is_active && !k.revoked && k.last_seen_origin)
  if (live?.last_seen_origin) return live.last_seen_origin
  const any = keys.find((k) => k.last_seen_origin)
  return any?.last_seen_origin ?? null
}
