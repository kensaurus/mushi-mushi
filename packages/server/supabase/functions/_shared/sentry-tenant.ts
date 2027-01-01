/**
 * FILE: sentry-tenant.ts
 * PURPOSE: Which Mushi project a Sentry issue belongs to (ADR 0076).
 *
 * A Sentry internal integration's webhook receives issues from every Sentry
 * project in the organization, whatever URL it posts to. On 2026-12-01
 * glot.it's webhook URL (`?projectId=<glot.it>`) filed THE-WANTING-MIND-31
 * and HELP-HER-TAKE-PHOTO-W under glot.it within seconds of first seen, and a
 * glot.it fix agent opened a PR in glot.it's repo for one of them. Nothing
 * checked that the issue's Sentry project was glot.it's.
 *
 * The rule, for every Sentry intake path (issue/alert/feedback webhook, Seer
 * webhook, auto-import poll):
 *   - the issue's Sentry project is one of the project's configured Sentry
 *     projects (`sentry_project_slug` + `sentry_extra_project_slugs`): accept;
 *   - else exactly one other Mushi project in the same Mushi organization and
 *     the same Sentry organization lists it: route the issue there;
 *   - else drop it (2xx, so Sentry does not retry) and count it on the
 *     receiving project (`sentry_intake_counts.other_project_dropped`).
 * Safe fallbacks, so a legitimate one-project setup is never dropped:
 *   - the payload names no Sentry project: accept (nothing to compare);
 *   - the receiving project configured no Sentry project slug at all: accept,
 *     unless exactly one sibling owns the slug (then route).
 *
 * The same check guards writes back to Sentry: `sentryLinkIsOwn` refuses to
 * resolve, archive, reopen or comment on an issue whose Sentry project is
 * not the Mushi project's own, so a misfiled link can never act on another
 * app's issue with an org-wide token.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { log as rootLog } from './logger.ts';
import { errorForLog } from './log-error.ts';
import { SentryApiError } from './sentry-api.ts';

const log = rootLog.child('sentry-tenant');

/** A Sentry project slug, lowercase. Same rule as SENTRY_PROJECT_SLUG_RE in integration-validation.ts (settings saves). */
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,49}$/;

/**
 * One slug as stored and compared: trimmed and lowercased (Sentry slugs are
 * lowercase; payload slugs are lowercased too). Null when it is not a slug.
 */
export function normalizeSentryProjectSlug(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  return SLUG_RE.test(s) ? s : null;
}

/** Primary slug first, then the extras; trimmed, lowercased, valid, deduped. */
export function allowedSentryProjectSlugs(primary: string | null | undefined, extra: unknown): string[] {
  const all = [primary, ...(Array.isArray(extra) ? extra : [])]
    .map(normalizeSentryProjectSlug)
    .filter((s): s is string => s !== null);
  return [...new Set(all)];
}

/** `…/api/0/projects/<org>/<project>/…`: Sentry's own API path for a project's resources. */
const PROJECT_PATH_RE = /\/api\/0\/projects\/([^/?#]+)\/([^/?#]+)\//;

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/**
 * The Sentry project (slug, and org slug when the payload says it) a webhook
 * body is about, or null when it does not say.
 *   - Issue webhooks (`created`, `resolved`, feedback issues, Seer):
 *     `data.issue.project.slug` (documented).
 *   - Issue-alert webhooks (`triggered`): `data.event.project` is a numeric id;
 *     the project slug is in `data.event.url`,
 *     `https://sentry.io/api/0/projects/<org>/<project>/events/<id>/`.
 *   - Older or custom shapes: `data.project.slug`, `data.project_slug`,
 *     `data.event.project_slug`.
 */
export function sentryProjectFromPayload(payload: unknown): { slug: string; orgSlug: string | null } | null {
  const root = obj(payload);
  const data = obj(root?.data) ?? root;
  if (!data) return null;
  const issue = obj(data.issue);
  const event = obj(data.event);
  const fromIssue = str(obj(issue?.project)?.slug);
  if (fromIssue) return { slug: fromIssue.toLowerCase(), orgSlug: null };
  for (const url of [str(event?.url), str(event?.issue_url), str(issue?.url)]) {
    const m = url ? PROJECT_PATH_RE.exec(url) : null;
    if (m) return { slug: decodeURIComponent(m[2]).toLowerCase(), orgSlug: decodeURIComponent(m[1]).toLowerCase() };
  }
  const feedback = obj(data.feedback);
  const flat =
    str(obj(data.project)?.slug) ??
    str(data.project_slug) ??
    str(event?.project_slug) ??
    str(obj(event?.project)?.slug) ??
    // Legacy user-feedback deliveries name the project on the feedback itself.
    str(obj(feedback?.project)?.slug) ??
    str(feedback?.project_slug);
  return flat ? { slug: flat.toLowerCase(), orgSlug: null } : null;
}

/** The Sentry issue id a webhook body is about (`data.issue.id`, or an alert's `data.event.issue_id`), else null. */
export function sentryIssueIdFromPayload(payload: unknown): string | null {
  const root = obj(payload);
  const data = obj(root?.data) ?? root;
  const id = obj(data?.issue)?.id ?? obj(data?.event)?.issue_id;
  const s = typeof id === 'number' ? String(id) : str(id);
  return s && /^\d{1,20}$/.test(s) ? s : null;
}

export type SentryTenantDecision =
  | { action: 'accept'; projectId: string; reason: 'own_project' | 'no_slug_in_payload' | 'no_slug_configured' }
  | { action: 'route'; projectId: string; fromProjectId: string; slug: string }
  | { action: 'drop'; fromProjectId: string; slug: string; reason: 'not_owned' | 'ambiguous_owner' };

/** The decision itself, given what the database said. Pure. */
export function decideSentryTenant(input: {
  projectId: string;
  slug: string | null;
  allowed: readonly string[];
  owners: readonly string[];
}): SentryTenantDecision {
  const { projectId, slug, allowed, owners } = input;
  if (!slug) return { action: 'accept', projectId, reason: 'no_slug_in_payload' };
  if (allowed.includes(slug)) return { action: 'accept', projectId, reason: 'own_project' };
  const others = [...new Set(owners.filter((id) => id && id !== projectId))];
  if (others.length === 1) return { action: 'route', projectId: others[0], fromProjectId: projectId, slug };
  if (allowed.length === 0 && others.length === 0) return { action: 'accept', projectId, reason: 'no_slug_configured' };
  return { action: 'drop', fromProjectId: projectId, slug, reason: others.length > 1 ? 'ambiguous_owner' : 'not_owned' };
}

/**
 * A project's configured Sentry project slugs (primary first, lowercase).
 * Empty when none are configured. Throws when the settings cannot be read:
 * callers must never read a failure as "none configured", which makes every
 * link the app's own.
 */
export async function loadAllowedSentrySlugs(db: SupabaseClient, projectId: string): Promise<string[]> {
  const { data, error } = await db
    .from('project_settings')
    .select('sentry_project_slug, sentry_extra_project_slugs')
    .eq('project_id', projectId)
    .maybeSingle();
  if (error) throw new Error(`project_settings read failed: ${error.message}`);
  const row = (data ?? null) as { sentry_project_slug?: string | null; sentry_extra_project_slugs?: unknown } | null;
  return allowedSentryProjectSlugs(row?.sentry_project_slug ?? null, row?.sentry_extra_project_slugs);
}

async function loadOwners(db: SupabaseClient, projectId: string, slug: string): Promise<string[]> {
  const { data, error } = await db.rpc('sentry_project_owners', { p_project_id: projectId, p_sentry_project: slug });
  if (error && isMissingFunction(error)) {
    // The function before its migration (ADR 0076): no sibling is known, so an
    // unconfigured app accepts as before and a foreign delivery drops (200),
    // instead of a 503 Sentry would retry forever.
    log.warn('sentry_project_owners missing (migration pending) — treated as no owners', { projectId, slug });
    return [];
  }
  if (error) throw new Error(`sentry_project_owners failed: ${error.message}`);
  return ((data ?? []) as Array<{ project_id?: string } | string>)
    .map((r) => (typeof r === 'string' ? r : r?.project_id ?? ''))
    .filter(Boolean);
}

/**
 * Decide where a Sentry issue goes. Reads the receiving project's slugs, and
 * asks `sentry_project_owners` only when the slug is not its own. A failed
 * read throws: the caller answers 5xx and Sentry retries, rather than filing
 * an issue in a project it may not belong to.
 */
export async function resolveSentryTenant(
  db: SupabaseClient,
  projectId: string,
  slug: string | null,
): Promise<SentryTenantDecision> {
  if (!slug) return decideSentryTenant({ projectId, slug, allowed: [], owners: [] });
  const allowed = await loadAllowedSentrySlugs(db, projectId);
  if (allowed.includes(slug)) return decideSentryTenant({ projectId, slug, allowed, owners: [] });
  const owners = await loadOwners(db, projectId, slug);
  const decision = decideSentryTenant({ projectId, slug, allowed, owners });
  if (decision.action === 'drop') {
    log.warn('Sentry issue from another Sentry project dropped', { projectId, slug, reason: decision.reason });
  } else if (decision.action === 'route') {
    log.info('Sentry issue routed to the Mushi Mushi project that owns its Sentry project', { from: projectId, to: decision.projectId, slug });
  }
  return decision;
}

export type SentryDeliveryGuard =
  | { proceed: true; targetProjectId: string; sentryProjectSlug: string | null; routed: boolean }
  | { proceed: false; sentryProjectSlug: string; reason: 'not_owned' | 'ambiguous_owner' };

/**
 * The tenant guard for one verified webhook delivery to `projectId`
 * (/v1/webhooks/sentry and /v1/webhooks/sentry/seer). Routed and dropped
 * issues are counted on the receiving project, except Sentry-side resolves
 * (`countable: false`), which file nothing either way. Throws when the
 * owner lookup fails: the route answers 503 and Sentry retries.
 */
export async function guardSentryDelivery(
  db: SupabaseClient,
  input: {
    projectId: string;
    payload: unknown;
    countable?: boolean;
    /**
     * The issue's Sentry project from Sentry's API, for a payload that names
     * none (ADR 0120). Without it such a delivery was accepted wherever it
     * arrived: issues 7874537456 and 7874817615 (2026-11-30) were filed under
     * glot.it and under their own apps, and posted to Slack twice.
     */
    lookupSlug?: (issueId: string) => Promise<string | null>;
  },
): Promise<SentryDeliveryGuard> {
  let slug = sentryProjectFromPayload(input.payload)?.slug ?? null;
  if (!slug && input.lookupSlug) {
    const issueId = sentryIssueIdFromPayload(input.payload);
    if (issueId) {
      try {
        slug = normalizeSentryProjectSlug(await input.lookupSlug(issueId));
      } catch (err) {
        log.warn('Sentry issue project lookup failed; deciding without it', { projectId: input.projectId, issueId, err: errorForLog(err) });
      }
    }
  }
  const decision = await resolveSentryTenant(db, input.projectId, slug);
  const countable = input.countable !== false;
  if (decision.action === 'drop') {
    if (countable) await bumpSentryIntakeCount(db, input.projectId, 'other_project_dropped');
    return { proceed: false, sentryProjectSlug: decision.slug, reason: decision.reason };
  }
  if (decision.action === 'route') {
    if (countable) await bumpSentryIntakeCount(db, input.projectId, 'other_project_routed');
    return { proceed: true, targetProjectId: decision.projectId, sentryProjectSlug: slug, routed: true };
  }
  return { proceed: true, targetProjectId: input.projectId, sentryProjectSlug: slug, routed: false };
}

export type SentryIntakeReason =
  | 'other_project_dropped'
  | 'other_project_routed'
  | 'signal_behaviour'
  | 'signal_web_vital'
  | 'signal_title_pattern'
  | 'signal_below_threshold'
  | 'promoted_threshold'
  | 'below_min_level'
  | 'environment_filtered'
  | 'platform_outage';

/**
 * Count one issue intake did not file as a bug (Sentry card: "Filtered in the
 * last 30 days"). Best effort: a failed count never fails the ingest.
 */
export async function bumpSentryIntakeCount(db: SupabaseClient, projectId: string, reason: SentryIntakeReason): Promise<void> {
  try {
    const { error } = await db.rpc('bump_sentry_intake_count', { p_project_id: projectId, p_reason: reason });
    if (error) log.warn('Sentry intake count not stored', { projectId, reason, err: errorForLog(error) });
  } catch (err) {
    log.warn('Sentry intake count not stored', { projectId, reason, err: errorForLog(err) });
  }
}

/**
 * What is known about the Sentry project a link's issue lives in:
 *   - `known`: the stored slug, or one `lookupSlug` (the Sentry API) answer,
 *     stored on the link for next time;
 *   - `gone`: Sentry answered 404, the issue was deleted or merged away. A
 *     write to it does nothing, and the write-back paths stamp it closed;
 *   - `unknown`: no stored slug and no answer (no token, a failed or empty
 *     lookup). Writes refuse it while the app has Sentry projects configured
 *     (fail closed, ADR 0076); the next run asks again.
 */
export type SentryLinkProject = { kind: 'known'; slug: string } | { kind: 'gone' } | { kind: 'unknown' };

export async function sentryLinkProject(
  db: SupabaseClient,
  link: { id?: string; external_id: string; sentry_project_slug?: string | null },
  lookupSlug?: (issueId: string) => Promise<string | null>,
): Promise<SentryLinkProject> {
  if (link.sentry_project_slug) return { kind: 'known', slug: link.sentry_project_slug.toLowerCase() };
  if (!lookupSlug) return { kind: 'unknown' };
  let slug: string | null;
  try {
    slug = (await lookupSlug(link.external_id))?.toLowerCase() ?? null;
  } catch (err) {
    if (err instanceof SentryApiError && err.status === 404) return { kind: 'gone' };
    log.warn('Sentry issue project lookup failed', { issueId: link.external_id, err: errorForLog(err) });
    return { kind: 'unknown' };
  }
  if (!slug) return { kind: 'unknown' };
  if (link.id) {
    const { error } = await db.from('report_external_issues').update({ sentry_project_slug: slug }).eq('id', link.id);
    if (error) log.warn('Sentry link project not stored', { linkId: link.id, err: errorForLog(error) });
  }
  link.sentry_project_slug = slug;
  return { kind: 'known', slug };
}

/** The slug when it is known, else null (a gone or unconfirmed issue). */
export async function sentryLinkSlug(
  db: SupabaseClient,
  link: { id?: string; external_id: string; sentry_project_slug?: string | null },
  lookupSlug?: (issueId: string) => Promise<string | null>,
): Promise<string | null> {
  const p = await sentryLinkProject(db, link, lookupSlug);
  return p.kind === 'known' ? p.slug : null;
}

export type SentryLinkOwnership = 'own' | 'gone' | 'foreign' | 'unknown';

/**
 * Whether a linked Sentry issue may be written to (resolved, archived,
 * reopened, commented on, assigned) on behalf of `projectId` (ADR 0076).
 *   - The app configured no Sentry project: `own` (nothing to compare with;
 *     the one case that stays fail-open).
 *   - Known and one of the app's: `own`. Known and not: `foreign`.
 *   - Gone (Sentry 404): `gone`. Callers may write: Sentry answers 404 and
 *     the link is stamped closed, so it is not retried forever.
 *   - Unknown: `unknown`, refused (fail closed); asked again next run.
 */
export async function sentryLinkOwnership(
  db: SupabaseClient,
  input: {
    projectId: string;
    link: { id?: string; external_id: string; sentry_project_slug?: string | null };
    allowed: readonly string[];
    lookupSlug?: (issueId: string) => Promise<string | null>;
  },
): Promise<SentryLinkOwnership> {
  const { projectId, link, allowed } = input;
  if (allowed.length === 0) return 'own';
  const p = await sentryLinkProject(db, link, input.lookupSlug);
  if (p.kind === 'gone') return 'gone';
  if (p.kind === 'unknown') {
    log.warn('Sentry issue project not confirmed; not written to', { projectId, issueId: link.external_id });
    return 'unknown';
  }
  if (allowed.includes(p.slug)) return 'own';
  log.warn('Sentry issue belongs to another Sentry project; not touched', { projectId, issueId: link.external_id, slug: p.slug });
  return 'foreign';
}

/** True when a write may go ahead: the app's own issue, or one Sentry no longer has. */
export async function sentryLinkIsOwn(
  db: SupabaseClient,
  input: Parameters<typeof sentryLinkOwnership>[1],
): Promise<boolean> {
  const o = await sentryLinkOwnership(db, input);
  return o === 'own' || o === 'gone';
}
/**
 * A read or write that names a column the database does not have yet: the
 * code deployed before its migration (ADR 0076 adds sentry_project_slug and
 * signal_kind). Postgres answers 42703 for a select; PostgREST answers
 * PGRST204 for an insert or update payload key. Callers retry without the
 * new column, as recordSentryLastSeen tolerates last_seen_at, so a
 * deploy-order mistake degrades instead of filing duplicates.
 */
/** A call to a database function that does not exist yet (PostgREST PGRST202, Postgres 42883). */
export function isMissingFunction(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === 'PGRST202' || error.code === '42883') return true;
  return /could not find the function/i.test(error.message ?? '');
}

export function isMissingColumn(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === '42703' || error.code === 'PGRST204') return true;
  return /column [\w."]+ does not exist|could not find the '[\w]+' column/i.test(error.message ?? '');
}