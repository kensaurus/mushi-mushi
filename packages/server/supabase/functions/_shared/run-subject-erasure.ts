/**
 * FILE: packages/server/supabase/functions/_shared/run-subject-erasure.ts
 * PURPOSE: Erase one person from one app: files first, then rows. Used by the
 *          host backend's erase token (api/routes/erase-subject.ts), the
 *          console (dsar-actions.ts) and the erasures that waited for a legal
 *          hold (legal-hold-finish.ts, daily in retention-sweep).
 */

import type { getServiceClient } from './db.ts';
import { anotherAppOnHold, IDENTITY_KEPT, isLegalHoldError, LEGAL_HOLD_MESSAGE, legalHoldFor, queueErasureForHold } from './legal-hold.ts';
import { log as rootLog } from './logger.ts';
import { errorForLog } from './log-error.ts';
import { removeStoredFiles } from './storage-remove.ts';
import { deleteQueuedTraces, type DeleteTraces, type TraceOutcome, tracesWaitingText, traceQueueReady } from './trace-deletions.ts';

const log = rootLog.child('erase-subject');

/** Private bucket of voice-inbox audio (retention-sweep VOICE_INTAKE_BUCKET). */
const VOICE_AUDIO_BUCKET = 'voice-intake';

type Db = ReturnType<typeof getServiceClient>;

export interface EraseDeps {
  deleteObject: (db: Db, projectId: string, storagePath: string) => Promise<boolean | void>;
  /** Langfuse trace delete; the shared helper when omitted. */
  deleteTraces?: DeleteTraces;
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
          traces: TraceOutcome;
          /** False while a trace waits, or while another app's hold keeps the identity. */
          complete: boolean;
          message?: string;
        };
      };
    }
  | {
      status: 401 | 403 | 409 | 429 | 500 | 502;
      body: { ok: false; error: { code: string; message: string } };
    };

export function fail(
  status: 401 | 403 | 409 | 429 | 500 | 502,
  code: string,
  message: string,
): EraseSubjectResult {
  return { status, body: { ok: false, error: { code, message } } };
}

/**
 * The erasure itself, after the caller has proved it may erase this subject
 * (a signed erase token here; an owner or admin in the console, dsar-actions.ts).
 * A legal hold on the app stops it before anything is touched: the request is
 * kept as waiting (data_subject_requests) and the answer is 409 LEGAL_HOLD.
 * `despiteHold` is the console's "erase anyway", with a typed reason; the
 * caller has audited it and checked the person's role. erase_subject checks
 * the hold again inside the transaction (migration 20261212600000).
 * Order matters: a failure at any step leaves something a retry can finish.
 *   0. the list of waiting traces can be reached, or nothing is deleted;
 *   1. screenshots (Supabase or the project's own bucket) and
 *   2. voice-inbox audio: files before rows, because the rows are the only
 *      record of where they are. A failure stops before a row is touched;
 *   3. erase_subject_queue_traces(): the rows go and the trace ids are queued,
 *      in one transaction;
 *   4. Langfuse traces of model calls about those reports. Refused or no
 *      answer: they wait in the list, the sweep retries, and `complete` is false.
 */
export async function runSubjectErasure(
  db: Db,
  projectId: string,
  sub: string,
  eraseIdentity: boolean,
  deps: EraseDeps,
  opts: { source: 'console' | 'app_backend'; requestId?: string; despiteHold?: { reason: string } } = { source: 'app_backend' },
): Promise<EraseSubjectResult> {
  if (!opts.despiteHold && (await legalHoldFor(db, projectId)).held) {
    await queueErasureForHold(db, { projectId, subjectId: sub, source: opts.source, requestId: opts.requestId, eraseIdentity }).catch((err) =>
      log.error('erase_subject_hold_queue_failed', { projectId, err: errorForLog(err) }),
    );
    log.info('erase_subject_waiting_legal_hold', { projectId });
    return fail(409, 'LEGAL_HOLD', LEGAL_HOLD_MESSAGE);
  }
  // Another app on hold keeps the organization-wide identity; this app's data still goes.
  const keepIdentity = eraseIdentity && (await anotherAppOnHold(db, projectId));
  if (!(await traceQueueReady(db))) return fail(500, 'ERASE_FAILED', 'Could not start the erasure; nothing was erased. Retry shortly.');
  const [{ data: targets, error: targetsErr }, { data: extras, error: extrasErr }] = await Promise.all([
    db.rpc('erase_subject_targets', { p_project_id: projectId, p_external_user_id: sub }),
    db.rpc('erase_subject_extras', { p_project_id: projectId, p_external_user_id: sub }),
  ]);
  if (targetsErr || extrasErr) {
    log.error('erase_subject_targets_failed', { projectId, error: errorForLog(targetsErr ?? extrasErr) });
    return fail(500, 'ERASE_FAILED', "Could not list the subject's stored files.");
  }

  const x = (extras ?? {}) as {
    voice_audio_paths?: string[] | null;
    replay_paths?: string[] | null;
  };
  // Screenshots and session replays (custom_metadata.replayPath).
  const paths = [
    ...new Set(
      [...((targets ?? []) as { screenshot_path: string | null }[]).map((t) => t.screenshot_path), ...(x.replay_paths ?? [])]
        .filter((p): p is string => typeof p === 'string' && p.length > 0),
    ),
  ];
  let failed = 0;
  let removed = 0;
  for (const path of paths) {
    try {
      // false: the path is not this app's, so nothing was touched (report-objects.ts).
      if ((await deps.deleteObject(db, projectId, path)) !== false) removed++;
    } catch (err) {
      failed++;
      log.warn('erase_subject_object_delete_failed', { projectId, err: errorForLog(err) });
    }
  }
  const audio = (x.voice_audio_paths ?? []).filter((p) => typeof p === 'string' && p.length > 0);
  if (audio.length > 0) {
    const { error: audioErr } = await removeStoredFiles(db, VOICE_AUDIO_BUCKET, audio);
    if (audioErr) {
      failed += audio.length;
      log.warn('erase_subject_voice_audio_delete_failed', { projectId, err: errorForLog(audioErr) });
    }
  }
  if (failed > 0) {
    return fail(
      502,
      'STORAGE_DELETE_FAILED',
      `${failed} of ${paths.length + audio.length} stored files could not be deleted; nothing else was erased. Retry.`,
    );
  }

  const { data: out, error } = await db.rpc('erase_subject_queue_traces', {
    p_project_id: projectId,
    p_external_user_id: sub,
    p_erase_identity: eraseIdentity && !keepIdentity,
    p_hold_reason: opts.despiteHold?.reason ?? null,
  });
  if (isLegalHoldError(error)) {
    // A hold set after the first check: the database refused; nothing was committed.
    await queueErasureForHold(db, { projectId, subjectId: sub, source: opts.source, requestId: opts.requestId, eraseIdentity }).catch(() => {});
    return fail(409, 'LEGAL_HOLD', LEGAL_HOLD_MESSAGE);
  }
  if (error) {
    log.error('erase_subject_failed', { projectId, error: errorForLog(error) });
    return fail(500, 'ERASE_FAILED', 'Stored files are deleted, but the rest could not be erased. Retry to finish.');
  }

  const { erased, trace_ids } = (out ?? {}) as { erased?: Record<string, unknown>; trace_ids?: string[] };
  const result = erased ?? {};
  if (keepIdentity || result.identity === IDENTITY_KEPT) {
    result.identity = IDENTITY_KEPT;
    await queueErasureForHold(db, { projectId, subjectId: sub, source: opts.source, eraseIdentity: true }).catch((err) =>
      log.error('erase_subject_hold_queue_failed', { projectId, err: errorForLog(err) }),
    );
  }

  const traces = await deleteQueuedTraces(db, trace_ids ?? [], deps.deleteTraces);
  log.info('erase_subject_done', { projectId, screenshots: removed, voiceAudio: audio.length, traces: traces.submitted, tracesPending: traces.pending, eraseIdentity });
  return {
    status: 200,
    body: {
      ok: true,
      data: {
        erased: result,
        screenshots_deleted: paths.length,
        voice_audio_deleted: audio.length,
        // Langfuse deletes asynchronously, usually within 15 minutes.
        traces,
        complete: traces.pending === 0 && result.identity !== IDENTITY_KEPT,
        ...(traces.pending > 0 ? { message: `Deleted; ${tracesWaitingText(traces.pending)}` } : {}),
      },
    },
  };
}
