/**
 * FILE: _shared/legal-hold.ts
 * PURPOSE: Legal hold before erasure (legal review L1, 2026-12-07). A hold on an
 *          app wins over an erasure request, never silently: the request waits,
 *          and the person is told why and whom to contact.
 *
 * legalHoldFor reads the app's hold. A read that fails counts as held, so an
 * unreadable hold never lets an erasure through. The database checks again
 * inside erase_subject / erase_end_user and refuses to delete a held project
 * (migration 20261212600000). It reads only columns that existed before that
 * migration, so an API deployed first does not mistake the missing column for a hold.
 */
import type { getServiceClient } from './db.ts';

type Db = ReturnType<typeof getServiceClient>;

export type LegalHold =
  | { held: false }
  | { held: true; reason: string | null; unreadable?: true };

export async function legalHoldFor(db: Db, projectId: string): Promise<LegalHold> {
  const { data, error } = await db
    .from('project_retention_policies')
    .select('legal_hold, legal_hold_reason')
    .eq('project_id', projectId)
    .maybeSingle();
  if (error) return { held: true, reason: null, unreadable: true };
  const row = data as { legal_hold?: boolean | null; legal_hold_reason?: string | null } | null;
  if (!row?.legal_hold) return { held: false };
  return { held: true, reason: row.legal_hold_reason ?? null };
}

/** A hold's review date (YYYY-MM-DD) is between today and 6 months from today, UTC. The database checks the same. */
export function holdReviewDateOk(value: unknown, now = new Date()): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) return false;
  const [y, m, d] = [now.getUTCFullYear(), now.getUTCMonth() + 6, now.getUTCDate()];
  // The last day of a shorter month, as Postgres counts it (31 August + 6 months = 28 February).
  const latest = new Date(Date.UTC(y, m, Math.min(d, new Date(Date.UTC(y, m + 1, 0)).getUTCDate())));
  return value >= now.toISOString().slice(0, 10) && value <= latest.toISOString().slice(0, 10);
}

/** Ids of an organization's apps on legal hold; null when the holds cannot be read. */
export async function heldProjectsOfOrg(db: Db, organizationId: string): Promise<string[] | null> {
  const { data: projects, error } = await db.from('projects').select('id').eq('organization_id', organizationId);
  if (error) return null;
  const ids = ((projects ?? []) as Array<{ id: string }>).map((p) => p.id);
  if (ids.length === 0) return [];
  const { data: held, error: holdErr } = await db
    .from('project_retention_policies')
    .select('project_id')
    .in('project_id', ids)
    .eq('legal_hold', true);
  if (holdErr) return null;
  return ((held ?? []) as Array<{ project_id: string }>).map((h) => h.project_id);
}

/**
 * True when another app of the same organization is on hold (or that cannot be
 * read): the organization-wide identity is then kept. erase_subject decides the
 * same way inside its transaction.
 */
export async function anotherAppOnHold(db: Db, projectId: string): Promise<boolean> {
  const { data, error } = await db.from('projects').select('organization_id').eq('id', projectId).maybeSingle();
  if (error) return true;
  const org = (data as { organization_id?: string | null } | null)?.organization_id;
  if (!org) return false;
  const held = await heldProjectsOfOrg(db, org);
  return held === null || held.some((id) => id !== projectId);
}

/** What erase_subject puts in `identity` when another app's hold keeps it. */
export const IDENTITY_KEPT = 'kept: legal hold on another app';

/** True when a database error is the LEGAL_HOLD refusal from migration 20261212600000. */
export function isLegalHoldError(error: { message?: string } | null | undefined): boolean {
  return /\bLEGAL_HOLD\b/.test(error?.message ?? '');
}

/**
 * A delete whose hold check could not be read (MB-104). It still refuses, but saying "on legal hold"
 * would not be true, so it says what happened instead.
 */
export const HOLD_UNREADABLE = {
  code: 'LEGAL_HOLD_UNREADABLE',
  message: "We couldn't check for a legal hold, so nothing was deleted. Try again.",
} as const;

/** What the app's backend, or the person, is told. Plain words, no legal terms. */
export const LEGAL_HOLD_MESSAGE =
  "This app has to keep this person's data for now because of a legal matter, so nothing was erased. " +
  'The request is saved and will be finished when that ends. Contact the app owner for details.';

/** The person's own delete (DELETE /v1/sdk/me). */
export const LEGAL_HOLD_PERSON_MESSAGE =
  'The app has to keep your data for now because of a legal matter, so it was not deleted yet. ' +
  'Your request is saved and will be finished when that ends. Contact the app owner to ask about it.';

/**
 * Keep an erasure that a hold stopped as a waiting request, so it is not lost.
 * One open waiting request per project and subject. It remembers whether the
 * identity was to go too, so finishing it later erases what was asked.
 */
export async function queueErasureForHold(
  db: Db,
  input: { projectId: string; subjectId: string; source: 'console' | 'app_backend' | 'person'; requestId?: string; eraseIdentity?: boolean },
): Promise<void> {
  const now = new Date().toISOString();
  if (input.requestId) {
    await db
      .from('data_subject_requests')
      .update({ status: 'waiting_legal_hold', hold_waiting_since: now })
      .eq('id', input.requestId)
      .neq('status', 'completed');
    return;
  }
  const { data: open } = await db
    .from('data_subject_requests')
    .select('id')
    .eq('project_id', input.projectId)
    .eq('subject_id', input.subjectId)
    .eq('request_type', 'deletion')
    .eq('status', 'waiting_legal_hold')
    .limit(1);
  const waiting = (open ?? []) as Array<{ id: string }>;
  if (waiting.length > 0) {
    // A repeat may ask for more (the identity too), never for less.
    if (input.eraseIdentity) await db.from('data_subject_requests').update({ erase_identity: true }).eq('id', waiting[0].id);
    return;
  }
  await db.from('data_subject_requests').insert({
    project_id: input.projectId,
    request_type: 'deletion',
    subject_id: input.subjectId,
    status: 'waiting_legal_hold',
    hold_waiting_since: now,
    source: input.source,
    erase_identity: input.eraseIdentity === true,
  });
}
