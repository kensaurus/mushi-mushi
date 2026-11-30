/**
 * FILE: sentry-webhook-app-match.ts
 * PURPOSE: Pick the Sentry internal integration that sends alerts to one
 *          Mushi project, for the Sentry card's "Fix it for me"
 *          (POST /v1/admin/integrations/platform/sentry/webhook-secret/setup).
 *
 * The receiver (public.ts, POST /v1/webhooks/sentry) finds the project from
 * the `projectId` query param, so that is what we match: the parsed param
 * equal to this project's id, never a substring (a longer id that starts
 * with ours must not match). The Seer webhook (/v1/webhooks/sentry/seer)
 * is left out: it is a different integration, and rotating its secret
 * would not stop the alerts being dropped. Only `internal` integrations
 * count; rotating a published app's secret would break its other installs.
 * Zero or several matches is an answer, not a guess.
 *
 * Dependency-free on purpose: Deno unit tests import it without flags.
 */

/** One row of GET /api/0/organizations/{org}/sentry-apps/ (fields we read). */
export interface SentryAppSummary {
  slug?: string | null
  status?: string | null
  webhookUrl?: string | null
}

export type SentryAppMatch =
  | { ok: true; slug: string }
  | { ok: false; code: 'NO_MATCH' }
  | { ok: false; code: 'MANY_MATCHES'; slugs: string[] }

const SEER_PATH_RE = /\/webhooks\/sentry\/seer\/?$/i

/** True when `webhookUrl` is this project's alert receive URL. */
export function webhookUrlTargetsProject(webhookUrl: string | null | undefined, projectId: string): boolean {
  if (typeof webhookUrl !== 'string' || webhookUrl.trim() === '') return false
  let url: URL
  try {
    url = new URL(webhookUrl.trim())
  } catch {
    return false
  }
  if (SEER_PATH_RE.test(url.pathname)) return false
  const target = projectId.trim().toLowerCase()
  if (!target) return false
  return url.searchParams.getAll('projectId').some((v) => v.trim().toLowerCase() === target)
}

export function pickSentryAppForProject(
  apps: readonly SentryAppSummary[],
  projectId: string,
): SentryAppMatch {
  const slugs = apps
    .filter((app) => (app.status ?? '').toLowerCase() === 'internal')
    .filter((app) => typeof app.slug === 'string' && app.slug.length > 0)
    .filter((app) => webhookUrlTargetsProject(app.webhookUrl, projectId))
    .map((app) => app.slug as string)
  if (slugs.length === 0) return { ok: false, code: 'NO_MATCH' }
  if (slugs.length > 1) return { ok: false, code: 'MANY_MATCHES', slugs }
  return { ok: true, slug: slugs[0] }
}
