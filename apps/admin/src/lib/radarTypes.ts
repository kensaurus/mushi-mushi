/**
 * FILE: apps/admin/src/lib/radarTypes.ts
 * PURPOSE: Console mirror of the radar and digest wire shapes
 *          (server: _shared/radar/run.ts RadarView, api/routes/digest.ts).
 */

export type DetectorState = 'ok' | 'finding' | 'unknown' | 'error'

interface RadarFindingView {
  id: string
  severity: string
  /** `suspected`: inferred from text or a missing declaration, never drawn red. Absent on an older server (then checked). */
  evidence?: 'checked' | 'suspected'
  message: string
  filePath: string | null
  line: number | null
  fix: string | null
  target: string | null
}

interface RadarDetectorView {
  ruleId: string
  title: string
  prevents: string
  /** `mushi` = read from rows Mushi already keeps (SDK heartbeats, stored keys); `advisory_feed` = OSV.dev and the feeds (ADR 0038). */
  source: 'public_probe' | 'repo_scan' | 'host_ci' | 'connector' | 'mushi' | 'advisory_feed'
  state: DetectorState
  reason: string
  checkedAt: string | null
  from: 'portfolio_radar' | 'portfolio_radar_ci' | 'portfolio_radar_vulns' | null
  findings: RadarFindingView[]
}

export interface RadarView {
  projectId: string
  checkedAt: string | null
  ciCheckedAt: string | null
  vulnsCheckedAt: string | null
  status: 'never_run' | 'pass' | 'warn' | 'fail' | 'skipped' | 'error'
  detectors: RadarDetectorView[]
}

export interface DigestSettingsView {
  organizationId: string
  enabled: boolean
  slackProjectId: string | null
  /** A project whose Discord / Teams webhook or bound Telegram chats get the digest. */
  discordProjectId: string | null
  teamsProjectId: string | null
  telegramProjectId: string | null
  email: boolean
  webPush: boolean
  sendHourUtc: number
  /** UTC weekday (0 = Sunday) of the weekly signups and activations line; null = never. */
  gtmWeekday: number | null
  lastSentAt: string | null
  lastStatus: 'sent' | 'partial' | 'failed' | 'nothing_to_send' | null
  lastError: string | null
}

export interface DigestPreviewResponse {
  settings: DigestSettingsView
  preview: { title: string; lines: string[]; text: string; hasContent: boolean }
}
