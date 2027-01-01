/**
 * FILE: packages/server/supabase/functions/api/routes/erase-subject.ts
 * PURPOSE: POST /v1/sdk/erase-subject — a host app's backend erases one of its
 *          users from a project (account deletion; GDPR Art. 17).
 *
 * AUTH: no API key. The request carries an erase token in X-Mushi-Erase-Token:
 *   an HS256 JWT signed with the project's identity secret (the secret the
 *   host already uses for X-Mushi-User-Token), with purpose "erase-subject"
 *   and a lifetime of at most 5 minutes (_shared/subject-erasure.ts). Only the
 *   host's server holds that secret; SDK identity tokens lack the purpose
 *   claim and are refused. Per-project rate limit: 30 requests / minute.
 *
 * BEHAVIOUR (idempotent):
 *   1. Screenshots of the subject's reports are deleted from storage first —
 *      the report rows are the only record of the keys. Any failure → 502 and
 *      nothing else is touched, so the host can retry.
 *   2. erase_subject() deletes the subject's reports (cascading comments,
 *      notifications, embeddings, fix attempts …) and reporter data in this
 *      project; with erase_identity it also erases the org-level identity
 *      (migration 20261006120000_erase_subject.sql).
 *   An unknown subject is 200 with zero counts.
 *
 * DELETE /v1/sdk/me (rewards.ts) is the end user's own route and keeps their
 * reports (unlinked); this one is for a deleted account and removes them.
 */

import type { Context, Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { log as rootLog } from '../../_shared/logger.ts';
import { errorForLog } from '../../_shared/log-error.ts';
import { loadIdentitySecret, verifyHs256 } from '../../_shared/end-user-identity.ts';
import { deleteStoredObject, exportSubjectData } from '../../_shared/report-objects.ts';
import { type EraseDeps, type EraseSubjectResult, fail, runSubjectErasure } from '../../_shared/run-subject-erasure.ts';
import {
  checkEraseClaims,
  ERASE_SUBJECT_PURPOSE,
  ERASE_TOKEN_HEADER,
  type EraseClaims,
  EXPORT_SUBJECT_PURPOSE,
  EXPORT_TOKEN_HEADER,
  peekProjectId,
} from '../../_shared/subject-erasure.ts';

const log = rootLog.child('erase-subject');

const ERASE_MAX_PER_MINUTE = 30;

type Db = ReturnType<typeof getServiceClient>;

export interface EraseSubjectDeps extends EraseDeps {
  db: Db;
  nowSecs: () => number;
  loadSecret: (db: Db, projectId: string) => Promise<string | null>;
  verify: (token: string, secret: string) => Promise<EraseClaims | null>;
}

type SubjectTokenUse = {
  purpose: typeof ERASE_SUBJECT_PURPOSE | typeof EXPORT_SUBJECT_PURPOSE;
  header: string;
  scope: string;
  word: 'erase' | 'export';
};

const ERASE_USE: SubjectTokenUse = { purpose: ERASE_SUBJECT_PURPOSE, header: ERASE_TOKEN_HEADER, scope: 'sdk_erase_subject', word: 'erase' };
const EXPORT_USE: SubjectTokenUse = { purpose: EXPORT_SUBJECT_PURPOSE, header: EXPORT_TOKEN_HEADER, scope: 'sdk_export_subject', word: 'export' };

/** @internal Exported for tests (src/__tests__/erase-subject-route.test.ts). */
export async function eraseSubject(
  token: string | null | undefined,
  deps: EraseSubjectDeps,
): Promise<EraseSubjectResult> {
  const auth = await verifySubjectToken(token, deps, ERASE_USE);
  if ('status' in auth) return auth;
  return runSubjectErasure(deps.db, auth.projectId, auth.sub, auth.eraseIdentity, deps, { source: 'app_backend' });
}

export type ExportSubjectResult =
  | { status: 200; body: { ok: true; data: Record<string, unknown> } }
  | EraseSubjectResult;

/**
 * POST /v1/sdk/export-subject (G-07): everything the project holds about one
 * of the host's users, for an access or portability request. Same token as
 * erase-subject but purpose "export-subject", sent in X-Mushi-Export-Token.
 * @internal Exported for tests.
 */
export async function exportSubject(
  token: string | null | undefined,
  deps: Omit<EraseSubjectDeps, 'deleteObject'> & { exportSubject?: typeof exportSubjectData },
): Promise<ExportSubjectResult> {
  const auth = await verifySubjectToken(token, deps, EXPORT_USE);
  if ('status' in auth) return auth;
  try {
    const data = await (deps.exportSubject ?? exportSubjectData)(deps.db, auth.projectId, auth.sub);
    return { status: 200, body: { ok: true, data } };
  } catch (err) {
    log.error('export_subject_failed', { projectId: auth.projectId, err: errorForLog(err) });
    return fail(500, 'EXPORT_FAILED', 'Export failed. Retry shortly.');
  }
}

async function verifySubjectToken(
  token: string | null | undefined,
  deps: Pick<EraseSubjectDeps, 'db' | 'nowSecs' | 'loadSecret' | 'verify'>,
  use: SubjectTokenUse,
): Promise<{ projectId: string; sub: string; eraseIdentity: boolean } | EraseSubjectResult> {
  const unauthorized = fail(
    401,
    'ERASE_TOKEN_INVALID',
    `Send a signed ${use.word} token in ${use.header}.`,
  );
  if (!token)
    return fail(401, 'ERASE_TOKEN_REQUIRED', `Send a signed ${use.word} token in ${use.header}.`);

  const projectId = peekProjectId(token);
  if (!projectId) return unauthorized;

  const { db } = deps;
  const { error: rateErr } = await db.rpc('scoped_rate_limit_claim', {
    p_user_id: projectId,
    p_scope: use.scope,
    p_max_per_window: ERASE_MAX_PER_MINUTE,
    p_window: '1 minute',
  });
  if (rateErr) {
    // Only `rate_limit_exceeded` (P0001) is a breach. Any other error is a
    // fault in the claim itself: fail closed, but say so and log it instead
    // of reporting throttling.
    if ((rateErr.message ?? '').includes('rate_limit_exceeded')) {
      return fail(429, 'RATE_LIMITED', `Too many ${use.word} requests. Retry in 60 seconds.`);
    }
    log.error('erase_rate_limit_failed', { projectId, error: errorForLog(rateErr) });
    return fail(500, 'ERASE_FAILED', `Could not check the ${use.word} rate limit. Retry shortly.`);
  }

  // Same answer for "no secret configured" and "bad signature".
  const secret = await deps.loadSecret(db, projectId);
  if (!secret) return unauthorized;
  const claims = await deps.verify(token, secret);
  if (!claims) return unauthorized;

  const check = checkEraseClaims(claims, projectId, deps.nowSecs(), use.purpose);
  if (!check.ok) return fail(check.status, check.code, check.message);
  return { projectId, sub: check.sub, eraseIdentity: check.eraseIdentity };
}

export function registerEraseSubjectRoutes(app: Hono<{ Variables: Variables }>): void {
  app.post('/v1/sdk/erase-subject', async (c: Context) => {
    const result = await eraseSubject(c.req.header(ERASE_TOKEN_HEADER), {
      db: getServiceClient(),
      nowSecs: () => Math.floor(Date.now() / 1000),
      loadSecret: loadIdentitySecret,
      verify: (token, secret) => verifyHs256<EraseClaims>(token, secret),
      deleteObject: deleteStoredObject,
    });
    return c.json(result.body, result.status);
  });

  // Host-backend export of one user's data (G-07). Export-token auth, same
  // secret; X-Mushi-Export-Token is not in the /v1/sdk/* CORS allowHeaders,
  // so only host servers can call it.
  app.post('/v1/sdk/export-subject', async (c: Context) => {
    const result = await exportSubject(c.req.header(EXPORT_TOKEN_HEADER), {
      db: getServiceClient(),
      nowSecs: () => Math.floor(Date.now() / 1000),
      loadSecret: loadIdentitySecret,
      verify: (token, secret) => verifyHs256<EraseClaims>(token, secret),
    });
    return c.json(result.body, result.status);
  });
}
