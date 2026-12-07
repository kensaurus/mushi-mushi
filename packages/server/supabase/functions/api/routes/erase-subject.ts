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
import { loadIdentitySecret, verifyHs256 } from '../../_shared/end-user-identity.ts';
import { deleteStoredObject, exportSubjectData } from '../../_shared/report-objects.ts';
import { deleteLangfuseTraces, type LangfuseDeleteResult } from '../../_shared/langfuse-delete.ts';
import { anotherAppOnHold, IDENTITY_KEPT, isLegalHoldError, LEGAL_HOLD_MESSAGE, legalHoldFor, queueErasureForHold } from '../../_shared/legal-hold.ts';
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

/** Private bucket of voice-inbox audio (retention-sweep VOICE_INTAKE_BUCKET). */
const VOICE_AUDIO_BUCKET = 'voice-intake';

type Db = ReturnType<typeof getServiceClient>;

export interface EraseSubjectDeps {
  db: Db;
  nowSecs: () => number;
  loadSecret: (db: Db, projectId: string) => Promise<string | null>;
  verify: (token: string, secret: string) => Promise<EraseClaims | null>;
  deleteObject: (db: Db, projectId: string, storagePath: string) => Promise<void>;
  /** Langfuse trace delete; the shared helper when omitted. */
  deleteTraces?: (traceIds: readonly string[]) => Promise<LangfuseDeleteResult>;
}

export type EraseSubjectResult =
  | {
      status: 200;
      body: {
        ok: true;
        data: {
          erased: Record<string, unknown>;
          screenshots_deleted: number;
          voice_audio_deleted: number;
          traces: { submitted: number; status: LangfuseDeleteResult['status'] };
        };
      };
    }
  | {
      status: 401 | 403 | 409 | 429 | 500 | 502;
      body: { ok: false; error: { code: string; message: string } };
    };

function fail(
  status: 401 | 403 | 409 | 429 | 500 | 502,
  code: string,
  message: string,
): EraseSubjectResult {
  return { status, body: { ok: false, error: { code, message } } };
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
    log.error('export_subject_failed', { projectId: auth.projectId, err: String(err).slice(0, 200) });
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
    log.error('erase_rate_limit_failed', { projectId, error: rateErr.message });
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

/**
 * The erasure itself, after the caller has proved it may erase this subject
 * (a signed erase token here; an owner or admin in the console, dsar-actions.ts).
 * A legal hold on the app stops it before anything is touched: the request is
 * kept as waiting (data_subject_requests) and the answer is 409 LEGAL_HOLD.
 * `despiteHold` is the console's "erase anyway", with a typed reason; the
 * caller has audited it and checked the person's role. erase_subject checks
 * the hold again inside the transaction (migration 20261212600000).
 * Order matters: everything outside Postgres goes first, because the rows are
 * the only record of where it is. Any failure there stops before a row is
 * touched, so a retry finds everything again.
 *   1. screenshots (Supabase or the project's own bucket);
 *   2. voice-inbox audio linked to the subject's reports;
 *   3. Langfuse traces of model calls about those reports (when Langfuse is set up);
 *   4. erase_subject(): the rows.
 */
export async function runSubjectErasure(
  db: Db,
  projectId: string,
  sub: string,
  eraseIdentity: boolean,
  deps: Pick<EraseSubjectDeps, 'deleteObject' | 'deleteTraces'>,
  opts: { source: 'console' | 'app_backend'; requestId?: string; despiteHold?: { reason: string } } = { source: 'app_backend' },
): Promise<EraseSubjectResult> {
  if (!opts.despiteHold && (await legalHoldFor(db, projectId)).held) {
    await queueErasureForHold(db, { projectId, subjectId: sub, source: opts.source, requestId: opts.requestId, eraseIdentity }).catch((err) =>
      log.error('erase_subject_hold_queue_failed', { projectId, err: String(err).slice(0, 200) }),
    );
    log.info('erase_subject_waiting_legal_hold', { projectId });
    return fail(409, 'LEGAL_HOLD', LEGAL_HOLD_MESSAGE);
  }
  // Another app on hold keeps the organization-wide identity; this app's data still goes.
  const keepIdentity = eraseIdentity && (await anotherAppOnHold(db, projectId));
  const [{ data: targets, error: targetsErr }, { data: extras, error: extrasErr }] = await Promise.all([
    db.rpc('erase_subject_targets', { p_project_id: projectId, p_external_user_id: sub }),
    db.rpc('erase_subject_extras', { p_project_id: projectId, p_external_user_id: sub }),
  ]);
  if (targetsErr || extrasErr) {
    log.error('erase_subject_targets_failed', { projectId, error: (targetsErr ?? extrasErr)?.message });
    return fail(500, 'ERASE_FAILED', "Could not list the subject's stored files.");
  }

  const x = (extras ?? {}) as {
    voice_audio_paths?: string[] | null;
    replay_paths?: string[] | null;
    langfuse_trace_ids?: string[] | null;
  };
  // Screenshots and session replays (custom_metadata.replayPath).
  const paths = [
    ...new Set(
      [...((targets ?? []) as { screenshot_path: string | null }[]).map((t) => t.screenshot_path), ...(x.replay_paths ?? [])]
        .filter((p): p is string => typeof p === 'string' && p.length > 0),
    ),
  ];
  let failed = 0;
  for (const path of paths) {
    try {
      await deps.deleteObject(db, projectId, path);
    } catch (err) {
      failed++;
      log.warn('erase_subject_object_delete_failed', { projectId, err: String(err) });
    }
  }
  const audio = (x.voice_audio_paths ?? []).filter((p) => typeof p === 'string' && p.length > 0);
  if (audio.length > 0) {
    const { error: audioErr } = await db.storage.from(VOICE_AUDIO_BUCKET).remove(audio);
    if (audioErr) {
      failed += audio.length;
      log.warn('erase_subject_voice_audio_delete_failed', { projectId, err: audioErr.message });
    }
  }
  if (failed > 0) {
    return fail(
      502,
      'STORAGE_DELETE_FAILED',
      `${failed} of ${paths.length + audio.length} stored files could not be deleted; nothing else was erased. Retry.`,
    );
  }

  let traces: LangfuseDeleteResult;
  try {
    traces = await (deps.deleteTraces ?? deleteLangfuseTraces)(x.langfuse_trace_ids ?? []);
  } catch (err) {
    log.warn('erase_subject_langfuse_delete_failed', { projectId, err: String(err).slice(0, 200) });
    return fail(502, 'TRACE_DELETE_FAILED', 'Model-call traces could not be deleted; nothing else was erased. Retry.');
  }

  const { data: erased, error } = opts.despiteHold
    ? await db.rpc('erase_subject_despite_hold', {
        p_project_id: projectId,
        p_external_user_id: sub,
        p_erase_identity: eraseIdentity && !keepIdentity,
        p_reason: opts.despiteHold.reason,
      })
    : await db.rpc('erase_subject', {
        p_project_id: projectId,
        p_external_user_id: sub,
        p_erase_identity: eraseIdentity && !keepIdentity,
      });
  if (isLegalHoldError(error)) {
    // A hold set after the first check: the database refused; nothing was committed.
    await queueErasureForHold(db, { projectId, subjectId: sub, source: opts.source, requestId: opts.requestId, eraseIdentity }).catch(() => {});
    return fail(409, 'LEGAL_HOLD', LEGAL_HOLD_MESSAGE);
  }
  if (error) {
    log.error('erase_subject_failed', { projectId, error: error.message });
    return fail(500, 'ERASE_FAILED', 'Erasure failed; nothing was committed. Retry.');
  }

  const result = (erased ?? {}) as Record<string, unknown>;
  if (keepIdentity || result.identity === IDENTITY_KEPT) {
    result.identity = IDENTITY_KEPT;
    await queueErasureForHold(db, { projectId, subjectId: sub, source: opts.source, eraseIdentity: true }).catch((err) =>
      log.error('erase_subject_hold_queue_failed', { projectId, err: String(err).slice(0, 200) }),
    );
  }

  log.info('erase_subject_done', { projectId, screenshots: paths.length, voiceAudio: audio.length, traces: traces.submitted, eraseIdentity });
  return {
    status: 200,
    body: {
      ok: true,
      data: {
        erased: result,
        screenshots_deleted: paths.length,
        voice_audio_deleted: audio.length,
        // Langfuse deletes asynchronously, usually within 15 minutes.
        traces: { submitted: traces.submitted, status: traces.status },
      },
    },
  };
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
