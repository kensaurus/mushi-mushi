/**
 * Pure helpers for compact triage-row attribution — layer, path, who, capture.
 */

import { shortReporterKey } from '../../lib/reporterKey'
import { CHIP_TONE } from '../../lib/chipTone'
import { isReporterKeyHash } from '../report-detail/reporterPresence'
import type { ReportRow } from './types'

export type ReportLayer = 'frontend' | 'backend' | 'server' | 'mobile'

function locationLabel(env: ReportRow['environment']): string | null {
  if (!env) return null
  if (env.route) return env.route
  if (env.url) {
    try {
      const u = new URL(env.url)
      return u.pathname || u.hostname
    } catch {
      return env.url.slice(0, 60)
    }
  }
  return null
}

/** Path only: drops origin, query and fragment, which can carry PII and never
 *  match the pathnames the activity tracker stores. */
export function routePathname(raw: string | null | undefined): string | null {
  if (!raw) return null
  try {
    return new URL(raw).pathname
  } catch {
    return raw.split(/[?#]/, 1)[0] || null
  }
}

/** FE / BE / API / RN from inventory path or SDK family. */
export function inferReportLayer(row: ReportRow): ReportLayer | null {
  const comp = row.component?.toLowerCase() ?? ''
  if (comp.startsWith('frontend/') || comp.startsWith('fe/')) return 'frontend'
  if (comp.startsWith('backend/') || comp.startsWith('be/')) return 'backend'
  if (comp.startsWith('mobile/') || comp.startsWith('rn/')) return 'mobile'

  const pkg = row.sdk_package?.toLowerCase() ?? ''
  if (pkg.includes('node')) return 'server'
  if (pkg.includes('react-native')) return 'mobile'
  if (pkg.includes('web') || pkg.includes('react')) return 'frontend'

  const trigger = row.proactive_trigger ?? ''
  if (trigger.startsWith('node-') || trigger === 'captureException' || trigger === 'captureMessage') {
    return 'server'
  }

  return null
}

const LAYER_PREFIX_RE = /^(frontend|backend|fe|be)\//i

function stripLayerPrefix(path: string): string {
  return path.replace(LAYER_PREFIX_RE, '').trim()
}

function normalizeSlug(value: string): string {
  return value.replace(/^\//, '').trim().toLowerCase()
}

/** Pick one path string — avoids `frontend/foo` + `/foo` on adjacent lines. */
export function resolveReportPath(row: ReportRow): { path: string | null; fullTitle: string | null } {
  const comp = row.component?.trim() ?? null
  const route = locationLabel(row.environment)

  if (comp) {
    const slug = stripLayerPrefix(comp)
    const routeNorm = route ? normalizeSlug(route) : null
    const slugNorm = normalizeSlug(slug)

    if (routeNorm && (slugNorm === routeNorm || slugNorm.startsWith(`${routeNorm}/`) || routeNorm.startsWith(slugNorm))) {
      return { path: slug || comp, fullTitle: comp }
    }

    return { path: slug || comp, fullTitle: comp }
  }

  if (route) {
    return { path: route, fullTitle: row.environment?.url ?? route }
  }

  return { path: null, fullTitle: null }
}

/**
 * The Sentry issue id when a "page" is really a Sentry issue address ("/issues/7877967514/"),
 * else null. Rows showed that path as if it were a page in the app (scorecard 2026-12-02); it
 * reads "Sentry issue" with the id behind a copy button.
 */
export function sentryIssueIdFromPath(path: string | null | undefined): string | null {
  const m = /^\/(?:organizations\/[^/]+\/)?issues\/(\d+)\/?$/.exec(path ?? '')
  return m ? m[1] : null
}

export type CaptureMode = { label: string; tone: string; tooltip: string }

/** What a scheduled Mushi job that files its own reports does, in plain words. */
const MUSHI_JOBS: Record<string, string> = {
  'library-modernizer': 'dependency check',
  'status-reconciler': 'regression check',
  'vuln-watch': 'dependency check',
}

/**
 * The Mushi job that filed this report itself (`reporter_token_hash`
 * `cron:<job>`), or null for a report from a person or an SDK. Such rows used
 * to read "user · anon·cron:l".
 */
function mushiJobFiler(row: Pick<ReportRow, 'reporter_token_hash'>): { job: string; label: string } | null {
  const m = /^cron:([a-z0-9-]+)$/.exec(row.reporter_token_hash ?? '')
  if (!m) return null
  return { job: m[1], label: MUSHI_JOBS[m[1]] ?? m[1].replace(/[-_]+/g, ' ') }
}

export function captureMode(
  trigger: string | null | undefined,
  row?: Pick<ReportRow, 'reporter_token_hash' | 'source'>,
): CaptureMode {
  const job = row ? mushiJobFiler(row) : null
  if (job) {
    return {
      label: 'mushi',
      tone: CHIP_TONE.neutral,
      tooltip: `Filed by Mushi Mushi's scheduled ${job.label} (${job.job}), not by a user.`,
    }
  }
  if (row?.source === 'sentry') {
    return {
      label: 'sentry',
      tone: CHIP_TONE.neutral,
      tooltip: 'Sent by your Sentry project (an error alert or Sentry user feedback), not the in-app widget.',
    }
  }
  if (!trigger) {
    return {
      label: 'user',
      tone: CHIP_TONE.brand,
      tooltip: 'User opened the widget and described what they felt.',
    }
  }
  if (trigger === 'window-error' || trigger === 'unhandled-rejection') {
    return {
      label: 'auto',
      tone: CHIP_TONE.info,
      tooltip: `Auto-captured on ${trigger === 'window-error' ? 'JS error' : 'unhandled rejection'}.`,
    }
  }
  if (trigger === 'captureException' || trigger === 'captureMessage' || trigger.startsWith('node-')) {
    return {
      label: 'server',
      tone: CHIP_TONE.warn,
      tooltip: 'Forwarded from a backend service via the Node SDK.',
    }
  }
  if (trigger === 'shake') {
    return {
      label: 'shake',
      tone: CHIP_TONE.accent,
      tooltip: 'Shake-to-report from mobile.',
    }
  }
  return {
    label: trigger.slice(0, 8),
    tone: CHIP_TONE.neutral,
    tooltip: `Custom trigger: ${trigger}`,
  }
}

/**
 * True when the capture chip only repeats the source tag in front of the
 * title: "◆ Sentry" + "sentry", "● User report" + "user", "◎ Mushi Mushi
 * check" + "mushi" sat on every row of the Bugs list (R2 sweep 2026-11-18).
 * The chip stays when it adds something (auto, server, shake, a trigger).
 * @internal Exported for tests; `showCaptureChip` is what rows call.
 */
export function captureRestatesSource(captureLabel: string, sourceKind: string): boolean {
  if (captureLabel === 'sentry') return sourceKind === 'sentry'
  if (captureLabel === 'user') return sourceKind === 'user'
  if (captureLabel === 'mushi') return sourceKind === 'check'
  return false
}

/**
 * Whether the row shows its capture chip. "user" means a person opened the widget, so a
 * check or backlog finding never wears it: check rows read "Mushi Mushi check · user"
 * (scorecard 2026-12-02).
 */
export function showCaptureChip(captureLabel: string, sourceKind: string): boolean {
  if (sourceKind === 'backlog') return false
  if (captureRestatesSource(captureLabel, sourceKind)) return false
  return !(captureLabel === 'user' && sourceKind !== 'user')
}

/** Plain names for the intakes that file reports under a name instead of a key. */
const INTAKE_NAMES: Record<string, string> = {
  'ux-scorecard': 'Design review',
  'vuln-watch': 'Dependency check',
  'admin-filed': 'Filed in the console',
  'site-audit': 'Site check',
  cloudwatch: 'CloudWatch alarm',
  'sentry-webhook': 'Sentry',
}

/** "vuln-watch" reads "Dependency check"; an unknown intake reads "Some intake" from its id. */
function intakeLabel(id: string): string {
  const known = INTAKE_NAMES[id]
  if (known) return known
  const words = id.replace(/[-_]+/g, ' ').trim()
  return words ? words[0].toUpperCase() + words.slice(1) : id
}

export function reporterWho(row: ReportRow): { label: string; tooltip: string; verified?: boolean } {
  const job = mushiJobFiler(row)
  // The chip names the job in words ("Dependency check"), never its id ("vuln-watch", scorecard 2026-12-02).
  if (job) return { label: job.label[0].toUpperCase() + job.label.slice(1), tooltip: `Mushi Mushi's ${job.label} (${job.job}) filed this report.` }
  if (row.reporter_display_name) {
    return {
      label: INTAKE_NAMES[row.reporter_display_name] ?? row.reporter_display_name,
      tooltip: row.reporter_jwt_verified
        ? 'Identity verified via signed JWT'
        : 'Reporter identity (unverified)',
      verified: row.reporter_jwt_verified,
    }
  }
  if (row.reporter_user_id) {
    const id = row.reporter_user_id
    const short = id.length > 20 ? `${id.slice(0, 8)}…${id.slice(-6)}` : id
    return { label: short, tooltip: `Identified user: ${id}` }
  }
  // An intake name ("site-audit", "cloudwatch", "sentry-webhook") is not a
  // key: cutting it to 6 characters read "anon·cloudw" (round-3 sweep
  // 2026-11-19). It shows whole, as what filed the report.
  if (row.reporter_token_hash && !isReporterKeyHash(row.reporter_token_hash)) {
    // The id stays in the tooltip; the chip says what filed it (scorecard 2026-12-02: "vuln-watch").
    const id = row.reporter_token_hash
    return { label: intakeLabel(id), tooltip: `Filed by ${intakeLabel(id)} (${id}), not a person` }
  }
  if (row.reporter_token_hash) {
    const hex = shortReporterKey(row.reporter_token_hash, 6)
    return {
      label: `anon·${hex}`,
      tooltip: `Anonymous reporter key ·${hex} (one-way, not a credential)`,
    }
  }
  return { label: 'anon', tooltip: 'Anonymous reporter' }
}

export const LAYER_PILL: Record<
  ReportLayer,
  { label: string; tone: string; tooltip: string }
> = {
  frontend: {
    label: 'FE',
    tone: CHIP_TONE.info,
    tooltip: 'Frontend / browser surface',
  },
  backend: {
    label: 'BE',
    tone: CHIP_TONE.warn,
    tooltip: 'Backend inventory surface',
  },
  server: {
    label: 'API',
    tone: CHIP_TONE.warn,
    tooltip: 'Server-side SDK capture',
  },
  mobile: {
    label: 'RN',
    tone: CHIP_TONE.accent,
    tooltip: 'React Native mobile surface',
  },
}
