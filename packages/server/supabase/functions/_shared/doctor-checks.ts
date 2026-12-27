/**
 * FILE: packages/server/supabase/functions/_shared/doctor-checks.ts
 * PURPOSE: The pure parts of the server doctor (GET /v1/admin/doctor): the
 *          check shape, a human label for each check, and the instance
 *          checks a self-host needs (AI key, cron URL, screenshots bucket,
 *          console address, observability). api/routes/doctor.ts reads the
 *          inputs; `mushi selfhost doctor` and the console render the result.
 *
 * Statuses:
 *   pass  working
 *   info  optional and not set up; never a problem, never a non-zero exit
 *   warn  degraded; something needs a look
 *   fail  broken; a pipeline step does not run
 */

import { publicOrigin } from './public-origin.ts'
import { parseVapidKeys, type VapidConfig } from './web-push.ts'

export type DoctorStatus = 'pass' | 'info' | 'warn' | 'fail'

export interface DoctorCheck {
  /** Stable id (`codebase_index:<project id>` for the per-app rows). */
  name: string
  status: DoctorStatus
  /** Plain-English name of the check, for the console and the CLI. */
  label?: string
  summary: string
  /** One-line fix. */
  hint?: string
  /** Console path that fixes it, when the console can. */
  fixHref?: string
  /** Per-app rows: which app. */
  projectId?: string
  appName?: string | null
}

/** Human names, keyed by check id (the part of `name` before a `:`). */
export const DOCTOR_LABELS: Readonly<Record<string, string>> = {
  recovery_token: 'Background job token',
  recovery_cron: 'Stuck-report recovery job',
  stranded_reports: 'Reports waiting for triage',
  dead_letter: 'Failed queue items',
  codebase_index: 'Code index',
  codebase_index_off: 'Code index',
  observability: 'Tracing and error tracking',
  llm_key: 'AI key for diagnoses',
  runtime_url: 'Cron jobs call this server',
  screenshots_bucket: 'Screenshots storage',
  console_url: 'Console address for links',
  scheduled_jobs: 'Scheduled jobs',
  phone_notices: 'Notices on phones',
}

export function doctorCheckId(name: string): string {
  const i = name.indexOf(':')
  return i === -1 ? name : name.slice(0, i)
}

export function doctorLabel(name: string): string {
  const id = doctorCheckId(name)
  if (DOCTOR_LABELS[id]) return DOCTOR_LABELS[id]
  return id.replace(/^platform_/, '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())
}

/** Worst status; `info` never counts as a problem. */
export function doctorWorst(checks: ReadonlyArray<{ status: DoctorStatus }>): 'pass' | 'warn' | 'fail' {
  if (checks.some((c) => c.status === 'fail')) return 'fail'
  if (checks.some((c) => c.status === 'warn')) return 'warn'
  return 'pass'
}

/** Where the self-host docs live (the console and the CLI link here). */
export const SELF_HOST_DOCS = `${publicOrigin()}/mushi-mushi/docs/self-hosting`

/** Re-applies migrations, runtime config, the screenshots bucket and plan limits: both install paths. */
export const REAPPLY_SETUP =
  'Supabase: re-run `npx mushi-mushi selfhost up --skip-deploy`. Compose: `docker compose -f deploy/docker-compose.yml --env-file deploy/.env run --rm migrate`.'

/**
 * An AI key: the server's ANTHROPIC_API_KEY / OPENAI_API_KEY, or a key saved
 * on one of the caller's apps (AI keys in Settings). Without one Mushi Mushi
 * still triages with rules, so a missing key is `info`, not a failure.
 * `appKeys` null = the key table could not be read.
 */
export function llmKeyCheck(input: { envAnthropic: boolean; envOpenai: boolean; appKeys: number | null }): DoctorCheck {
  const base = { name: 'llm_key', label: DOCTOR_LABELS.llm_key }
  if (input.envAnthropic || input.envOpenai) {
    const which = [input.envAnthropic && 'Anthropic', input.envOpenai && 'OpenAI'].filter(Boolean).join(' and ')
    return { ...base, status: 'pass', summary: `${which} key set on the server.` }
  }
  if (input.appKeys && input.appKeys > 0) {
    return { ...base, status: 'pass', summary: `Your apps have their own AI key (${input.appKeys}).` }
  }
  return {
    ...base,
    status: 'info',
    summary:
      input.appKeys === null
        ? 'No AI key on the server, and your apps’ keys could not be read. Triage is rule-based until a key is set.'
        : 'No AI key yet: reports get a rule-based category, no plain-English diagnosis or fix draft.',
    hint: 'Add an Anthropic or OpenAI key in Settings → AI keys, or set ANTHROPIC_API_KEY / OPENAI_API_KEY as a function secret.',
    fixHref: '/settings?tab=byok',
  }
}

/**
 * mushi_runtime_config.supabase_url: where every pg_cron job posts. The
 * migrations seed it with Mushi Mushi Cloud's URL, so on a self-host that
 * still points there, no background job ever reaches this server.
 */
export function runtimeUrlCheck(input: {
  mode: 'hosted' | 'self-hosted'
  supabaseUrl: string | null | undefined
  cloudRef: string
  readError?: string | null
}): DoctorCheck {
  const base = { name: 'runtime_url', label: DOCTOR_LABELS.runtime_url }
  const fix = `${REAPPLY_SETUP} Both rewrite mushi_runtime_config.`
  if (input.readError) {
    return { ...base, status: 'warn', summary: `Could not read mushi_runtime_config: ${input.readError}` }
  }
  const url = (input.supabaseUrl ?? '').trim()
  if (!url) {
    return { ...base, status: 'fail', summary: 'mushi_runtime_config.supabase_url is empty, so cron jobs post nowhere.', hint: fix }
  }
  if (input.mode === 'self-hosted' && url.includes(input.cloudRef)) {
    return {
      ...base,
      status: 'fail',
      summary: 'Cron jobs still call Mushi Mushi Cloud, not this server (the migrations seed that URL).',
      hint: fix,
    }
  }
  return { ...base, status: 'pass', summary: `Cron jobs call ${safeOrigin(url)}.` }
}

/** The private `screenshots` bucket reports upload to. */
export function screenshotsBucketCheck(input: { bucket: { public: boolean } | null; readError?: string | null }): DoctorCheck {
  const base = { name: 'screenshots_bucket', label: DOCTOR_LABELS.screenshots_bucket }
  if (input.readError) {
    return { ...base, status: 'warn', summary: `Could not read the screenshots bucket: ${input.readError}` }
  }
  if (!input.bucket) {
    return {
      ...base,
      status: 'fail',
      summary: 'The screenshots bucket is missing, so reports arrive without screenshots.',
      hint: `${REAPPLY_SETUP} Both create the private bucket.`,
    }
  }
  if (input.bucket.public) {
    return {
      ...base,
      status: 'fail',
      summary: 'The screenshots bucket is public: anyone with a link can read your users’ screenshots.',
      hint: 'Make it private in Supabase → Storage → screenshots → Edit bucket (turn off Public).',
    }
  }
  return { ...base, status: 'pass', summary: 'Private screenshots bucket exists.' }
}

/** ADMIN_BASE_URL: the console address put in Slack, Discord and email links. */
export function consoleUrlCheck(input: { adminBaseUrl: string | null | undefined }): DoctorCheck {
  const base = { name: 'console_url', label: DOCTOR_LABELS.console_url }
  const url = (input.adminBaseUrl ?? '').trim()
  if (!url) {
    return {
      ...base,
      status: 'info',
      summary: 'ADMIN_BASE_URL is not set, so report links in Slack, Discord and email have no console address.',
      hint: 'Pass --console-url to `npx mushi-mushi selfhost up`, or set ADMIN_BASE_URL as a function secret.',
    }
  }
  return { ...base, status: 'pass', summary: `Links open ${safeOrigin(url)}.` }
}

/**
 * The keys a server signs its notices with (Web Push). Optional, so none is `info`; keys of the
 * wrong form are a failure, because every notice would be refused without anybody seeing it.
 * A phone takes notices from an https console only.
 */
export function phoneNoticesCheck(input: { config: VapidConfig | null; adminBaseUrl: string | null | undefined }): DoctorCheck {
  const base = { name: 'phone_notices', label: DOCTOR_LABELS.phone_notices }
  const make =
    'Docker: `sh mushi.sh push-keys you@example.com` (an older install gets the new mushi.sh first, see the self-hosting docs). Supabase, Helm or your own build: `npx mushi-mushi selfhost push-keys --contact you@example.com`.'
  if (!input.config) {
    return { ...base, status: 'info', summary: 'This server has no keys for notices, so it sends none to phones or browsers.', hint: make }
  }
  try {
    parseVapidKeys(input.config)
  } catch (err) {
    return {
      ...base,
      status: 'fail',
      summary: `The keys for notices do not work: ${err instanceof Error ? err.message : String(err)}.`,
      hint: `Empty the three VAPID_* values and make new ones. ${make}`,
    }
  }
  if (!/^(mailto:.+@.+|https:\/\/.+)$/.test(input.config.subject)) {
    return {
      ...base,
      status: 'fail',
      summary: 'VAPID_SUBJECT is not a mailto: or https address, so the push services may refuse every notice.',
      hint: 'Set it to mailto: and your email address.',
    }
  }
  if (/^http:\/\/(?!localhost\b|127\.0\.0\.1\b)/.test((input.adminBaseUrl ?? '').trim())) {
    return {
      ...base,
      status: 'info',
      summary: 'The keys are set, but the console is on a plain http address. Phones and browsers take notices only over https.',
      hint: 'Docker: `sh mushi.sh https <your domain>`.',
    }
  }
  return { ...base, status: 'pass', summary: 'This server can send notices to phones and browsers.' }
}

/** The fields of a scheduled-job row (_shared/scheduled-jobs.ts) this check reads. */
export interface ScheduledJobLine {
  key: string
  word: string
  tone: string
  reason: string
  notScheduled?: boolean
}

/**
 * The scheduled jobs that need someone, from the same rows as Health → Scheduled jobs, so
 * the doctor and the page never disagree (2026-12-05: the page said "Jobs OK 3/3" while
 * fix-verifier read "running" for four days and ci-sync answered 504).
 */
export function scheduledJobsCheck(rows: ReadonlyArray<ScheduledJobLine> | null): DoctorCheck {
  const base = { name: 'scheduled_jobs', label: DOCTOR_LABELS.scheduled_jobs }
  if (rows === null) {
    return { ...base, status: 'warn', summary: 'Could not read the scheduled jobs.', hint: 'Try again in a minute.' }
  }
  const needs = rows.filter((r) => r.word === 'Needs you')
  if (needs.length === 0) {
    const ok = rows.filter((r) => r.word === 'OK').length
    return { ...base, status: 'pass', summary: `${ok} of ${rows.filter((r) => r.word !== 'Off').length} scheduled jobs OK; none needs you.` }
  }
  const shown = needs.slice(0, 5).map((r) => `${r.key} (${r.reason})`)
  const more = needs.length > 5 ? ` and ${needs.length - 5} more` : ''
  return {
    ...base,
    status: needs.some((r) => r.tone === 'danger') ? 'fail' : 'warn',
    summary: `${needs.length === 1 ? '1 scheduled job needs' : `${needs.length} scheduled jobs need`} you: ${shown.join(', ')}${more}.`,
    hint: 'Mushi Mushi health → Scheduled jobs lists every job with its last run. Each runs again on its own schedule; if the same job fails twice in a row, open that function’s logs.' +
      (needs.some((r) => r.notScheduled) ? ' A job that is not in the scheduler does not come back by itself: run the cron.schedule call of its migration again.' : ''),
    fixHref: '/health?tab=cron',
  }
}

/** Langfuse and Sentry are optional; not having them is `info`. */
export function observabilityCheck(input: { langfuse: boolean; sentry: boolean }): DoctorCheck {
  const base = { name: 'observability', label: DOCTOR_LABELS.observability }
  const summary = `Langfuse: ${input.langfuse ? 'on' : 'off'}; Sentry: ${input.sentry ? 'on' : 'off'}.`
  if (input.langfuse && input.sentry) return { ...base, status: 'pass', summary }
  return {
    ...base,
    status: 'info',
    summary: `${summary} Optional: they record AI traces and server errors.`,
    hint: 'Set LANGFUSE_PUBLIC_KEY + LANGFUSE_SECRET_KEY and SENTRY_DSN_SERVER (or SENTRY_DSN) as function secrets (docs: Self-hosting → Observability).',
  }
}

/** Sentry's server DSN: SENTRY_DSN_SERVER wins, SENTRY_DSN also works (_shared/sentry.ts). */
export function sentryDsnSet(get: (name: string) => string | undefined): boolean {
  return Boolean(get('SENTRY_DSN_SERVER') || get('SENTRY_DSN'))
}

/** Scheme + host only: a URL in a doctor line never carries a path token or query. */
function safeOrigin(url: string): string {
  try {
    return new URL(url).origin
  } catch {
    return 'an invalid URL'
  }
}
