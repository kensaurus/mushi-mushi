// SPDX-License-Identifier: MIT
/**
 * Which build a capture folder shows, for `mushi-ux upload` (migration
 * 20261130233000_ux_run_provenance): `<dir>/build.json`, which the capture
 * templates write (versionName/versionCode from `dumpsys package`, the OTA
 * id, the commit), then the --app-version/--build/--ota/--commit flags, then
 * the CI's GITHUB_SHA. Its own file, without Playwright or pngjs, so it tests
 * on its own.
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Which build the screens show (the server's provenance fields on POST /v1/ux/captures). */
export interface UploadBuild {
  appVersion?: string
  buildNumber?: string
  otaId?: string
  commitSha?: string
  envUrl?: string
  capturedAt?: string
  osVersion?: string
  deviceModel?: string
}

const BUILD_LIMITS: Record<keyof UploadBuild, number> = { appVersion: 40, buildNumber: 40, otaId: 80, commitSha: 40, envUrl: 500, capturedAt: 40, osVersion: 60, deviceModel: 120 }

/**
 * Pure: the build fields worth sending: one-line text within the server's
 * limits, a hex commit, an http(s) address, a real time. Anything else is
 * left out rather than refused, so a stray build.json value never blocks an
 * upload. @internal Exported for tests.
 */
export function cleanBuild(raw: unknown): UploadBuild {
  const out: UploadBuild = {}
  if (!raw || typeof raw !== 'object') return out
  const r = raw as Record<string, unknown>
  for (const k of Object.keys(BUILD_LIMITS) as Array<keyof UploadBuild>) {
    const v = r[k]
    const t = typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' ? v.trim() : ''
    if (!t || t.length > BUILD_LIMITS[k] || [...t].some((ch) => ch.charCodeAt(0) < 32)) continue
    if (k === 'commitSha' && !/^[0-9a-f]{7,40}$/i.test(t)) continue
    if (k === 'envUrl' && !/^https?:\/\//i.test(t)) continue
    if (k === 'capturedAt' && Number.isNaN(Date.parse(t))) continue
    out[k] = k === 'capturedAt' ? new Date(t).toISOString() : k === 'commitSha' ? t.toLowerCase() : t
  }
  return out
}

/** The build a capture folder says it shows: `<dir>/build.json` (the templates write it), then the flags, then the CI commit. */
export function readBuild(dir: string, flags: UploadBuild = {}, ciCommit?: string): UploadBuild {
  let file: UploadBuild = {}
  const at = join(dir, 'build.json')
  if (existsSync(at)) {
    try {
      file = cleanBuild(JSON.parse(readFileSync(at, 'utf8')))
    } catch {
      throw new Error(`${at} is not valid JSON.`)
    }
  }
  const merged = { ...file, ...cleanBuild(flags) }
  if (!merged.commitSha && ciCommit) Object.assign(merged, cleanBuild({ commitSha: ciCommit }))
  return merged
}

/**
 * Pure: the build a web app publishes about itself, from what the scorecard's
 * probe read: a `<meta name="version">` (or app-version, release), and the
 * JSON of `/version.json` or `/__version` (version, appVersion or release;
 * build or buildNumber; commit, sha or gitSha). Nothing is guessed.
 */
export function webBuild(input: { meta?: string | null; json?: unknown; url: string }): UploadBuild {
  const j = input.json && typeof input.json === 'object' ? (input.json as Record<string, unknown>) : {}
  const pick = (...keys: string[]) => keys.map((k) => j[k]).find((v) => typeof v === 'string' || typeof v === 'number')
  return cleanBuild({
    appVersion: input.meta?.trim() || pick('version', 'appVersion', 'app_version', 'release'),
    buildNumber: pick('build', 'buildNumber', 'build_number'),
    commitSha: pick('commit', 'sha', 'gitSha', 'commit_sha'),
    envUrl: input.url,
  })
}
