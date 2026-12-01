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

const log = rootLog.child('sentry-tenant');

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,49}$/;

/** Primary slug first, then the extras; trimmed, valid, deduped. */
export function allowedSentryProjectSlugs(primary: string | null | undefined, extra: unknown): string[] {
  const all = [primary, ...(Array.isArray(extra) ? extra : [])]
    .filter((s): s is string => typeof s === 'string')
    .map((s) => s.trim())
    .filter((s) => SLUG_RE.test(s));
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
  const flat = str(obj(data.project)?.slug) ?? str(data.project_slug) ?? str(event?.project_slug) ?? str(obj(event?.project)?.slug);
  return flat ? { slug: flat.toLowerCase(), orgSlug: null } : null;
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

/** A project's configured Sentry project slugs (primary first). Empty when none or unreadable. */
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
    log.info('Sentry issue routed to the Mushi project that owns its Sentry project', { from: projectId, to: decision.projectId, slug });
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
  input: { projectId: string; payload: unknown; countable?: boolean },
): Promise<SentryDeliveryGuard> {
  const slug = sentryProjectFromPayload(input.payload)?.slug ?? null;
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
    if (error) log.warn('Sentry intake count not stored', { projectId, reason, err: error.message });
  } catch (err) {
    log.warn('Sentry intake count not stored', { projectId, reason, err: String(err).slice(0, 200) });
  }
}

/**
 * The Sentry project a link's issue lives in: the stored slug, else one
 * `lookupSlug` (the Sentry API), stored on the link for next time. Null when
 * neither says.
 */
export async function sentryLinkSlug(
  db: SupabaseClient,
  link: { id?: string; external_id: string; sentry_project_slug?: string | null },
  lookupSlug?: (issueId: string) => Promise<string | null>,
): Promise<string | null> {
  if (link.sentry_project_slug) return link.sentry_project_slug.toLowerCase();
  if (!lookupSlug) return null;
  let slug: string | null = null;
  try {
    slug = (await lookupSlug(link.external_id))?.toLowerCase() ?? null;
  } catch {
    return null;
  }
  if (slug && link.id) {
    const { error } = await db.from('report_external_issues').update({ sentry_project_slug: slug }).eq('id', link.id);
    if (error) log.warn('Sentry link project not stored', { linkId: link.id, err: error.message });
  }
  return slug;
}

/**
 * Whether a linked Sentry issue may be written to (resolved, archived,
 * reopened, commented on) on behalf of `projectId`. Uses the slug stored on
 * the link; for a link filed before it was stored, asks `lookupSlug` (the
 * Sentry API) once and stores the answer. A project with no Sentry project
 * configured keeps the old behaviour (every link is its own); so does a link
 * whose project Sentry cannot tell us (lookup failed): the issue was linked
 * by this project's own intake, and refusing would leave it open forever.
 */
export async function sentryLinkIsOwn(
  db: SupabaseClient,
  input: {
    projectId: string;
    link: { id?: string; external_id: string; sentry_project_slug?: string | null };
    allowed: readonly string[];
    lookupSlug?: (issueId: string) => Promise<string | null>;
  },
): Promise<boolean> {
  const { projectId, link, allowed } = input;
  if (allowed.length === 0) return true;
  const slug = await sentryLinkSlug(db, link, input.lookupSlug);
  if (!slug) return true;
  if (allowed.includes(slug)) return true;
  log.warn('Sentry issue belongs to another Sentry project; not touched', { projectId, issueId: link.external_id, slug });
  return false;
}
