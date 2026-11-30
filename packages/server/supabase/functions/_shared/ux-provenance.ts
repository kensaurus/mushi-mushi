/**
 * FILE: packages/server/supabase/functions/_shared/ux-provenance.ts
 * PURPOSE: Which build a Screens check shows (migration
 *          20261130233000_ux_run_provenance): the app version, build number,
 *          OTA bundle, commit, web address, capture time, OS and device model
 *          a capture says it was taken on. The owner asked "how do we know if
 *          the screen is based on what version? what apk or what build?".
 *
 *          The wire fields (POST /v1/ux/captures and the scorecard sync take
 *          the same names), the ux_runs columns they become, and the column
 *          list GET …/ux-scorecard reads. Every field is optional: a capture
 *          that does not know its build says nothing rather than a guess.
 *
 * Pure apart from zod: vitest imports it directly.
 */

import { z } from 'npm:zod@3'

/** No control characters or line breaks: these are one-line labels. */
const oneLine = (s: string) => ![...s].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)
const line = (max: number) => z.string().trim().min(1).max(max).refine(oneLine, 'one line of plain text')

/** The provenance fields a capture may send, flat on its body. */
export const UxProvenanceFields = {
  /** The app's version name, e.g. "1.117.0". */
  appVersion: line(40).optional(),
  /** Build number or Android versionCode, e.g. "1117". */
  buildNumber: line(40).optional(),
  /** The over-the-air bundle the app ran, e.g. "ota.429". */
  otaId: line(80).optional(),
  /** The commit the build came from. */
  commitSha: z.string().trim().regex(/^[0-9a-fA-F]{7,40}$/, 'a 7–40 character hex commit').transform((s) => s.toLowerCase()).optional(),
  /** The web address the screens were taken on. */
  envUrl: z.string().trim().max(500).url().refine((u) => /^https?:\/\//i.test(u), 'http or https').optional(),
  /** When the screens were taken (the upload time is started_at). */
  capturedAt: z.string().datetime({ offset: true }).optional(),
  /** "Android 15", "iOS 18.2". */
  osVersion: line(60).optional(),
  /** "Pixel 8", "sdk_gphone64_x86_64". */
  deviceModel: line(120).optional(),
} as const

export type UxProvenance = {
  appVersion?: string
  buildNumber?: string
  otaId?: string
  commitSha?: string
  envUrl?: string
  capturedAt?: string
  osVersion?: string
  deviceModel?: string
}

/** The ux_runs columns, in the order GET …/ux-scorecard selects them. */
export const UX_RUN_PROVENANCE_COLUMNS = 'app_version, build_number, ota_id, commit_sha, env_url, captured_at, os_version, device_model'

/** Pure: the ux_runs columns a capture's provenance fills. Fields it did not send are left out, so a sync never blanks them. */
export function provenanceColumns(p: UxProvenance): Record<string, string> {
  const out: Record<string, string> = {}
  if (p.appVersion) out.app_version = p.appVersion
  if (p.buildNumber) out.build_number = p.buildNumber
  if (p.otaId) out.ota_id = p.otaId
  if (p.commitSha) out.commit_sha = p.commitSha
  if (p.envUrl) out.env_url = p.envUrl
  if (p.capturedAt) out.captured_at = p.capturedAt
  if (p.osVersion) out.os_version = p.osVersion
  if (p.deviceModel) out.device_model = p.deviceModel
  return out
}
