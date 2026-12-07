/**
 * FILE: _shared/legal-hold.ts
 * PURPOSE: Legal hold before erasure (legal review L1, 2026-12-07). A hold on an
 *          app wins over an erasure request, never silently: the request waits,
 *          and the person is told why and whom to contact.
 *
 * legalHoldFor reads the app's hold. A read that fails counts as held, so an
 * unreadable hold never lets an erasure through. The database checks again
 * inside erase_subject / erase_end_user and refuses to delete a held project
 * (migration 20261212300400).
 */
import type { getServiceClient } from './db.ts';

type Db = ReturnType<typeof getServiceClient>;

export type LegalHold =
  | { held: false }
  | { held: true; reason: string | null; reviewAt: string | null; unreadable?: true };

export async function legalHoldFor(db: Db, projectId: string): Promise<LegalHold> {
  const { data, error } = await db
    .from('project_retention_policies')
    .select('legal_hold, legal_hold_reason, legal_hold_review_at')
    .eq('project_id', projectId)
    .maybeSingle();
  if (error) return { held: true, reason: null, reviewAt: null, unreadable: true };
  const row = data as { legal_hold?: boolean | null; legal_hold_reason?: string | null; legal_hold_review_at?: string | null } | null;
  if (!row?.legal_hold) return { held: false };
  return { held: true, reason: row.legal_hold_reason ?? null, reviewAt: row.legal_hold_review_at ?? null };
}

/** True when a database error is the LEGAL_HOLD refusal from migration 20261212300400. */
export function isLegalHoldError(error: { message?: string } | null | undefined): boolean {
  return /\bLEGAL_HOLD\b/.test(error?.message ?? '');
}

/** What the app's backend, or the person, is told. Plain words, no legal terms. */
export const LEGAL_HOLD_MESSAGE =
  "This app has to keep this person's data for now because of a legal matter, so nothing was erased. " +
  'The request is saved and will be finished when that ends. Contact the app owner for details.';

/** The person's own delete (DELETE /v1/sdk/me). */
export const LEGAL_HOLD_PERSON_MESSAGE =
  'The app has to keep your data for now because of a legal matter, so it was not deleted yet. ' +
  'Your request is saved and will be finished when that ends. Contact the app owner to ask about it.';

/** Deleting an app that is on hold. */
export const LEGAL_HOLD_DELETE_MESSAGE =
  'This app is on legal hold, so it cannot be deleted. Lift the hold in Compliance › Retention first. Nothing was deleted.';

/**
 * Keep an erasure that a hold stopped as a waiting request, so it is not lost.
 * One open waiting request per project and subject; a repeat only refreshes it.
 */
export async function queueErasureForHold(
  db: Db,
  input: { projectId: string; subjectId: string; source: 'console' | 'app_backend' | 'person'; requestId?: string },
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
  if ((open ?? []).length > 0) return;
  await db.from('data_subject_requests').insert({
    project_id: input.projectId,
    request_type: 'deletion',
    subject_id: input.subjectId,
    status: 'waiting_legal_hold',
    hold_waiting_since: now,
    source: input.source,
  });
}
