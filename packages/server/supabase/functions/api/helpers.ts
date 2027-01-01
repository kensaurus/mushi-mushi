import type { Context } from 'npm:hono@4';

import { getServiceClient } from '../_shared/db.ts';
import { propagateRequestId } from '../_shared/internal-headers.ts';
import { log } from '../_shared/logger.ts';
import { errorForLog } from '../_shared/log-error.ts';
import { checkIngestQuota } from '../_shared/quota.ts';
import { getStorageAdapter } from '../_shared/storage.ts';
import { APP_VERSION_MAX, cutLabel, reportProjectFromKey, reportSubmissionSchema } from '../_shared/schemas.ts';
import { rejectionIssues, rejectionReason, rejectionSdkPackage } from '../_shared/report-rejection.ts';
import { normalizeReportCategory } from '../_shared/report-category.ts';
import { insertReportRow, senderValueRefused } from '../_shared/report-insert.ts';
import { checkAntiGaming } from '../_shared/anti-gaming.ts';
import { logAntiGamingEvent } from '../_shared/telemetry.ts';
import { awardPoints, awardPointsForEndUser } from '../_shared/reputation.ts';
import { resolveEndUser } from '../_shared/end-user-resolver.ts';
import { verifyEndUserToken } from '../_shared/end-user-identity.ts';
import { createNotification, buildNotificationMessage } from '../_shared/notifications.ts';
import { dispatchPluginEventDetached } from '../_shared/plugins.ts';
import { dbError, userCanAccessProject } from './shared.ts';
import { isUuid } from './migration-progress-helpers.ts';
import { childTraceparent } from '../_shared/trace.ts';
// SEC (Wave 5 Gap-A): PII is now scrubbed at ingest so the at-rest copy in
// Postgres is already redacted. Previously scrubReport() only ran in
// classify-report before the LLM call — meaning raw emails, IPs, JWTs, and
// API keys were stored unmasked and visible to MCP mcp:read clients and any
// future data export. Scrubbing at insert time closes that gap.
import { scrubParams, scrubPii } from '../_shared/pii-scrubber.ts';
import { scrubEnvironment, scrubHostFields, scrubText, scrubTrail, scrubUrl } from '../_shared/scrub-url.ts';
import { cleanSenderMetadata, scrubSenderMetadata, senderSentryUrl } from '../_shared/sender-metadata.ts';
import { cutText, cutTexts, PICTURE_ONLY, REPORT_LIMITS } from '../_shared/report-limits.ts';
import { slackText } from '../_shared/chat-text.ts';
import { sendBotMessage, sendSlackText } from '../_shared/slack.ts';
import { upsertProjectSdkObservationAsync } from '../_shared/sdk-observation.ts';
import { emitProductEvent } from '../_shared/product-events.ts';
import { runInBackground } from '../_shared/background.ts';
import { reporterKey } from '../_shared/reporter-token.ts';
import { isAgentAccount } from '../_shared/fix-decisions.ts';
import { reporterKindOf } from '../_shared/reporter-kind.ts';
import {
  isFirstRealReport,
  canBeFirstReport,
  type OldestReportRow,
} from '../_shared/first-report.ts';
import {
  isActivationCandidate,
  isFirstActivationCandidate,
  type ActivationCandidateRow,
} from '../_shared/activation.ts';
import { reportOriginFilter } from '../_shared/report-origin.ts';
import { dbDetail } from '../_shared/error-codes.ts';
import { emitFunnelStep, funnelStepMemo } from '../_shared/funnel-steps.ts';
import { projectOrgRow } from '../_shared/project-org.ts';

// Company funnel: projects whose first_report_received check already ran in
// this isolate. Bounds the lookups to once per project per isolate; the
// (project_id, dedup_key) unique constraint on product_events is the real
// once-per-project guarantee across isolates and retries.
const firstReportEmitted = new Set<string>();

// Fixed namespace for deriving deterministic report ids from non-UUID client
// ids (RFC 4122 §4.3 name-based v5). Arbitrary but stable — it only has to be
// constant so the same client id always maps to the same uuid.
const REPORT_ID_NAMESPACE = '7b2f0e1a-2c4d-4e6b-9f81-1d5a6c8e0f93';

function uuidToBytes(uuid: string): Uint8Array {
  const hex = uuid.replace(/-/g, '');
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * Deterministic RFC 4122 v5 (name-based, SHA-1) UUID from an arbitrary string.
 * Same input → same output, so an SDK retry that resends the same non-UUID
 * client id collapses onto the existing `reports` row via the PK (23505)
 * idempotency path instead of failing the uuid cast (22P02).
 */
async function uuidV5FromName(name: string): Promise<string> {
  const ns = uuidToBytes(REPORT_ID_NAMESPACE);
  const nameBytes = new TextEncoder().encode(name);
  const input = new Uint8Array(ns.length + nameBytes.length);
  input.set(ns, 0);
  input.set(nameBytes, ns.length);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-1', input)).slice(0, 16);
  hash[6] = (hash[6] & 0x0f) | 0x50; // version 5
  hash[8] = (hash[8] & 0x3f) | 0x80; // variant 10xx
  const hex = Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Resolve the canonical `reports.id` (a Postgres `uuid`) from the client's
 * supplied report id. Valid UUIDs pass through unchanged. Legacy/native SDKs
 * that mint ad-hoc ids — React Native `rn-<ts>-<rand>`, the web insecure-
 * context `mushi_<hex>` fallback, or any non-TS SDK — are mapped
 * deterministically so the insert never throws 22P02 and drops the report
 * (Sentry MUSHI-MUSHI-SERVER-D). Absent ids get a fresh random uuid.
 */
async function resolveReportId(rawId: unknown): Promise<string> {
  if (typeof rawId === 'string' && rawId.length > 0) {
    return isUuid(rawId) ? rawId : await uuidV5FromName(rawId);
  }
  return crypto.randomUUID();
}

/** Window for collapsing identical rapid resubmits (double-click / SDK retry). */
const INGEST_CONTENT_DEDUP_WINDOW_MS = 60_000;

/**
 * Content-hash dedup: the SDK mints a fresh UUID per submit, so PK-only
 * idempotency (23505) never fires on double-click. Same reporter + same
 * scrubbed description + category within the window → return the existing row.
 */
async function findRecentDuplicateReport(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  tokenHash: string,
  description: string,
  category: string,
): Promise<string | null> {
  const since = new Date(Date.now() - INGEST_CONTENT_DEDUP_WINDOW_MS).toISOString();
  const { data } = await db
    .from('reports')
    .select('id')
    .eq('project_id', projectId)
    .eq('reporter_token_hash', tokenHash)
    .eq('description', description)
    .eq('user_category', category)
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as { id?: string } | null)?.id ?? null;
}

// normalizeSdkConfig / coerceSdkConfigUpdate / SdkConfigRow live in a pure,
// dependency-free module so they're unit-testable without a Deno/network
// dependency graph, and so there's exactly one place to change the SDK
// config shape. Do not redefine these here or in any route file.
export { normalizeSdkConfig, coerceSdkConfigUpdate, type SdkConfigRow } from '../_shared/sdk-config.ts';

export async function canManageProjectSdkConfig(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  userId: string,
): Promise<boolean> {
  // Write gate for SDK config. Three paths to "yes":
  //   1. Direct project owner.
  //   2. Org owner/admin (Teams v1) — they implicitly own all projects.
  //   3. Per-project owner/admin (project_members rows), for a team member above viewer (or an
  //      app with no team).
  // Member/viewer roles intentionally excluded — they can read but not
  // mutate the SDK config.
  const { data: project } = await db
    .from('projects')
    .select('owner_id, organization_id')
    .eq('id', projectId)
    .maybeSingle();
  if (!project) return false;

  if ((project as { owner_id?: string | null }).owner_id === userId) return true;

  if ((project as { organization_id?: string | null }).organization_id) {
    const { data: orgMember } = await db
      .from('organization_members')
      .select('role')
      .eq('organization_id', (project as { organization_id: string }).organization_id)
      .eq('user_id', userId)
      .in('role', ['owner', 'admin'])
      .maybeSingle();
    if (orgMember) return true;
    // An owner/admin app row counts for a team member above viewer only: someone not on the team
    // (a guest) or a team viewer changes nothing, whatever the row says (security review r5).
    const { data: onTeam } = await db
      .from('organization_members')
      .select('role')
      .eq('organization_id', (project as { organization_id: string }).organization_id)
      .eq('user_id', userId)
      .maybeSingle();
    const teamRole = (onTeam as { role?: string } | null)?.role;
    if (!teamRole || teamRole === 'viewer') return false;
  }

  const { data: member } = await db
    .from('project_members')
    .select('role')
    .eq('project_id', projectId)
    .eq('user_id', userId)
    .in('role', ['owner', 'admin'])
    .maybeSingle();

  return Boolean(member);
}

/**
 * Gate for the owner/admin-only project config routes (SDK config, assistant,
 * identity secret). Returns null when the caller may manage the project.
 * A caller who can see the project but not manage it gets a plain-English
 * 403, not "Project not found" (QA #128: members saw "Project not found" for
 * the project they were looking at, a spinner that never ended, and "Not
 * configured" for a configured secret). No access at all stays a 404 so the
 * project's existence is not revealed.
 */
export async function projectConfigDenied(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  userId: string,
  what: string,
): Promise<Response | null> {
  if (await canManageProjectSdkConfig(db, projectId, userId)) return null;
  const access = await userCanAccessProject(db, userId, projectId);
  if (access.allowed) {
    return c.json(
      {
        ok: false,
        error: {
          code: 'FORBIDDEN',
          message: `Only project owners and admins can ${what}. Ask an owner or admin of this project.`,
        },
      },
      403,
    );
  }
  return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404);
}

// ============================================================
// Shared: ingest a single report and trigger pipeline
// ============================================================
/**
 * Reporter identity supplied by the host app via `Mushi.identify()`.
 * The web SDK nests it as `metadata.user = { id, email, name, provider }`.
 * Older / divergent SDK builds (e.g. React Native <= 0.16) flattened it to
 * `metadata.userId / userEmail / userName / userProvider`. Sentry's scope
 * `user` is a third source. We read all three so a real signed-in user is
 * never dropped to an anonymous token hash on the report detail page.
 */
export function resolveReporterIdentity(
  metadata: Record<string, unknown> | undefined,
  sentryUser?: { id?: string; email?: string; name?: string } | undefined,
): { id?: string; email?: string; name?: string; provider?: string } {
  const meta = metadata ?? {};
  const nested = (meta.user as { id?: string; email?: string; name?: string; provider?: string } | undefined) ?? undefined;
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);
  return {
    id: nested?.id ?? str(meta.userId) ?? sentryUser?.id,
    email: nested?.email ?? str(meta.userEmail) ?? sentryUser?.email,
    name: nested?.name ?? str(meta.userName) ?? sentryUser?.name,
    provider: nested?.provider ?? str(meta.userProvider),
  };
}

/**
 * Log a report the API refused, with field paths and codes only (no values,
 * no payload body), so a drop is never silent: on 2026-10-26 every React
 * Native report had been failing since June with nothing in the logs.
 */
export function logReportRejected(
  projectId: string,
  stage: 'body' | 'submission' | 'screenshot' | 'batch',
  issues: ReadonlyArray<{ path: ReadonlyArray<string | number>; code: string }>,
  /** The rejected payload, read only for the SDK's name (one of ours, else ''). */
  body?: unknown,
): void {
  log.warn('report rejected', { projectId, stage, issues: rejectionIssues(issues) });
  countReportRejected(projectId, stage, rejectionReason(issues), rejectionSdkPackage(body));
}

let rejectionCounterWarned = false;

/**
 * +1 on the app's daily `report_ingest_rejections` row, for the console's
 * pipeline view. Fire-and-forget: a failed or missing counter never breaks
 * or slows ingest, and warns once per instance, not per request.
 */
function countReportRejected(projectId: string, stage: string, reason: string, sdkPackage: string): void {
  const warnOnce = (err: unknown) => {
    if (rejectionCounterWarned) return;
    rejectionCounterWarned = true;
    log.warn('report rejection counter failed', { err: errorForLog(err) });
  };
  try {
    runInBackground(
      Promise.resolve(
        getServiceClient().rpc('count_report_ingest_rejection', {
          p_project_id: projectId,
          p_stage: stage,
          p_reason: reason,
          p_sdk_package: sdkPackage,
        }),
      ).then(
        (res: { error?: unknown } | null) => {
          if (res?.error) warnOnce(res.error);
        },
        warnOnce,
      ),
      'report-rejection-count',
    );
  } catch (err) {
    warnOnce(err);
  }
}

/** `retry`: it was not stored because of us. The same report, sent again later, can still arrive. */
export type IngestResult = { ok: boolean; reportId?: string; error?: string; deduplicated?: boolean; retry?: true };

export async function ingestReport(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  body: Record<string, any>,
  options?: {
    ipAddress?: string
    userAgent?: string
    /**
     * Do not start the LLM pipeline: the caller stores a classification itself
     * (the console test report's precomputed diagnosis, demo-report-fixtures.ts).
     */
    skipClassification?: boolean
    /**
     * Skip the anti-gaming device checks. Only for a report the server itself
     * made for an authenticated console user (the console test report): its
     * reporter token is per admin, not a reporter identity to police.
     */
    skipAntiGaming?: boolean
    /**
     * Sent with the project's own private key (an `mcp:*` scope, read from the
     * key row by apiKeyAuth): the owner's script, never an app user, so the
     * device checks never flag it (anti-gaming.ts isOwnAutomationKey).
     */
    ownAutomationKey?: boolean
    /** Mushi Bounties: link the ingested report back to the tester and submission row. */
    testerId?: string
    testerSubmissionId?: string
    /**
     * Signed identity JWT from the SDK's X-Mushi-User-Token header.
     * When present and the project has an identity secret configured the JWT is
     * verified and the report is linked to a verified end_user row
     * (jwt_verified_at set). Fail-open: a missing secret or invalid token
     * falls back to unsigned resolveEndUser without blocking ingest.
     */
    userToken?: string
  },
): Promise<IngestResult> {
  // User-only categories ('feedback' | 'question' | 'feature') are kept in
  // userCategory and mapped onto the classifier vocabulary so the schema
  // below (classifier enum) agrees with the route-level union.
  const normalizedBody: Record<string, any> = normalizeReportCategory({ ...body });
  // Only the console's own test report (the one caller with skipAntiGaming) may
  // mark a report as the test sample: the mark lifts the low-confidence brake
  // (autofix-brakes.ts), and any holder of a public key could otherwise set it.
  const meta = normalizedBody.metadata;
  if (!options?.skipAntiGaming && meta && typeof meta === 'object' && meta.source === 'admin_test_report') {
    const { source: _sample, ...rest } = meta as Record<string, unknown>;
    normalizedBody.metadata = rest;
  }
  if (typeof normalizedBody.description === 'string') {
    const trimmed = normalizedBody.description.trim();
    // A few words are a report too. Spaces take it past the schema's minimum and are cut again below.
    if (trimmed) normalizedBody.description = trimmed.padEnd(20, ' ');
    // The phone form lets a person send a picture alone, with an empty text. The picture says it.
    if (!trimmed && normalizedBody.screenshotDataUrl) normalizedBody.description = PICTURE_ONLY;
  }

  // The key decides the project: fill projectId in when the body leaves it
  // out, refuse a different one (reportProjectFromKey).
  const project = reportProjectFromKey(projectId, normalizedBody.projectId);
  if (!project.ok) {
    logReportRejected(projectId, 'submission', [{ path: ['projectId'], code: 'project_mismatch' }], normalizedBody);
    return { ok: false, error: project.error };
  }
  normalizedBody.projectId = project.projectId;

  const parsed = reportSubmissionSchema.safeParse(normalizedBody);
  if (!parsed.success) {
    logReportRejected(projectId, 'submission', parsed.error.issues, normalizedBody);
    // Name the field: a bare "Required" left SDK and script authors guessing.
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? `${issue.path.join('.')}: ` : '';
    return { ok: false, error: issue ? `${where}${issue.message}` : 'Invalid payload' };
  }

  const report = scrubHostFields(parsed.data);
  report.description = report.description.trimEnd();
  // custom_metadata also holds the server's own notes (a replay's path, a hold): never the sender's.
  // Its text is scrubbed like the description; who the report is about stays as sent.
  if (report.metadata) report.metadata = scrubSenderMetadata(cleanSenderMetadata(report.metadata), scrubText);
  // The console links to this address, so it must be Sentry's, not any the sender picks.
  if (report.sentryContext?.issueUrl && !senderSentryUrl(report.sentryContext.issueUrl)) {
    const { data: own } = await db.from('project_settings').select('sentry_dsn').eq('project_id', projectId).maybeSingle();
    if (!senderSentryUrl(report.sentryContext.issueUrl, (own as { sentry_dsn?: string | null } | null)?.sentry_dsn)) {
      delete report.sentryContext.issueUrl;
    }
  }
  // Page addresses can carry a sign-in code, a token or an email. Older SDKs send them as they are.
  // Every text is cut after it is cleaned, so a cut never hides half a key (report-limits.ts).
  const { field } = REPORT_LIMITS;
  report.metadata = cutTexts(report.metadata, REPORT_LIMITS.metadata);
  report.environment = cutTexts(scrubEnvironment(report.environment), field);
  // `mushi test` in a CLI older than 0.57 sends no mark: without one, that canned report would use
  // up the full diagnosis kept for the app's first real report (first-report.ts).
  if (report.environment.url === 'cli://test' && report.metadata?.source === undefined) {
    report.metadata = { ...report.metadata, source: 'cli_wizard' };
  }
  report.selectedElement = cutTexts(report.selectedElement, field);
  report.sentryContext = cutTexts(report.sentryContext, field);
  report.timeline = report.timeline?.map((e) => ({ ...e, payload: cutTexts(scrubTrail(e.payload), field) }));
  report.breadcrumbs = report.breadcrumbs?.map((b) => ({
    ...b,
    message: cutText(scrubText(b.message), REPORT_LIMITS.message),
    ...(b.data ? { data: cutTexts(scrubTrail(b.data), field) } : {}),
  }));

  const encoder = new TextEncoder();
  // The one-way key every reporter table stores; the reporter-thread routes
  // derive the same key from what the SDK presents (_shared/reporter-token.ts).
  const tokenHash = await reporterKey(report.reporterToken);

  // Build a weak device fingerprint from IP + User-Agent. This is intentionally
  // coarse: it is meant to surface the obvious case of the same browser on the
  // same network registering many reporter tokens. A stronger fingerprint would
  // need to come from the SDK (e.g. FingerprintJS) and be added to the schema.
  let deviceFingerprint: string | null = null;
  if (options?.ipAddress || options?.userAgent) {
    const fpInput = encoder.encode(`${options?.ipAddress ?? ''}|${options?.userAgent ?? ''}`);
    const fpBuffer = await crypto.subtle.digest('SHA-256', fpInput);
    deviceFingerprint = Array.from(new Uint8Array(fpBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  const antiGaming = options?.skipAntiGaming
    ? { allowed: true, flagged: false, reason: undefined as string | undefined }
    : await checkAntiGaming(
        db,
        projectId,
        tokenHash,
        deviceFingerprint || report.fingerprintHash
          ? {
              // Synthesize a placeholder when only the SDK hash is available so the
              // legacy multi-account/velocity checks still have something to key on.
              fingerprint: deviceFingerprint ?? `sdk:${report.fingerprintHash}`,
              ipAddress: options?.ipAddress,
              fingerprintHash: report.fingerprintHash,
              userAgent: options?.userAgent,
            }
          : null,
        { ownAutomationKey: options?.ownAutomationKey === true },
      );
  if (antiGaming.flagged) {
    log.warn('Anti-gaming flagged report', { reporterToken: tokenHash, reason: antiGaming.reason });
    const eventType = antiGaming.reason?.toLowerCase().startsWith('velocity')
      ? ('velocity_anomaly' as const)
      : ('multi_account' as const);
    await logAntiGamingEvent(db, {
      projectId,
      reporterTokenHash: tokenHash,
      deviceFingerprint,
      ipAddress: options?.ipAddress ?? null,
      userAgent: options?.userAgent ?? null,
      eventType,
      reason: antiGaming.reason ?? null,
    });
  }

  let screenshotPath: string | null = null;
  let replayPath: string | null = null;
  // Files stored for this report: taken back when the report itself is not stored.
  const takeBack: Array<() => Promise<void>> = [];

  if (report.screenshotDataUrl) {
    const screenshotBytes = new TextEncoder().encode(report.screenshotDataUrl).length;
    const MAX_SCREENSHOT_DATA_URL_BYTES = 1_500_000 * 4 / 3 + 100; // align with client 1.5 MB decoded cap
    if (screenshotBytes > MAX_SCREENSHOT_DATA_URL_BYTES) {
      logReportRejected(projectId, 'screenshot', [{ path: ['screenshotDataUrl'], code: 'too_big' }], report);
      return { ok: false, error: 'Screenshot exceeds maximum allowed size' };
    }
    try {
      const base64Data = report.screenshotDataUrl.split(',')[1];
      if (base64Data) {
        const binaryStr = atob(base64Data);
        const bytes = new Uint8Array(binaryStr.length);
        for (let i = 0; i < binaryStr.length; i++) bytes[i] = binaryStr.charCodeAt(i);

        const mimeMatch = report.screenshotDataUrl.match(/data:([^;]+);/);
        const contentType = mimeMatch?.[1] ?? 'image/jpeg';
        const ext = contentType === 'image/png' ? 'png' : 'jpg';
        const key = `${projectId}/${crypto.randomUUID()}.${ext}`;

        // C8: route through BYO storage adapter so customer-pinned
        // S3/R2/GCS/MinIO buckets receive screenshots directly. Falls back
        // to the cluster default Supabase bucket on misconfiguration.
        const adapter = await getStorageAdapter(projectId);
        const result = await adapter.upload({ key, body: bytes, contentType });
        screenshotPath = result.storagePath;
        takeBack.push(() => adapter.delete(key));
      }
    } catch (err) {
      log.error('Screenshot upload failed', { err: errorForLog(err) });
    }
  }

  const replayEvents = (report as { replayEvents?: unknown[] }).replayEvents;
  const replayMeta: Record<string, unknown> = {};
  if (Array.isArray(replayEvents) && replayEvents.length > 0) {
    // Enforce the per-project replay-capture gate server-side. Replay events can
    // carry DOM/PII, so never persist them unless the project explicitly opted in
    // via `project_settings.sdk_capture_replay` — even if a stale or tampered SDK
    // attaches them to the payload.
    const { data: replaySetting } = await db
      .from('project_settings')
      .select('sdk_capture_replay')
      .eq('project_id', projectId)
      .maybeSingle();
    if (replaySetting?.sdk_capture_replay === true) {
      replayMeta.replayEventCount = replayEvents.length;
      // Keep a capped inline copy for console playback when object storage is unavailable.
      if (replayEvents.length <= 120) {
        replayMeta.replayEvents = replayEvents;
      }
      try {
        const json = JSON.stringify(replayEvents);
        const bytes = new TextEncoder().encode(json);
        if (bytes.byteLength <= 1_500_000) {
          const key = `${projectId}/replays/${crypto.randomUUID()}.json`;
          const adapter = await getStorageAdapter(projectId);
          const result = await adapter.upload({
            key,
            body: bytes,
            contentType: 'application/json',
          });
          replayPath = result.storagePath;
          takeBack.push(() => adapter.delete(key));
        }
      } catch (err) {
        log.error('Replay upload failed', { err: errorForLog(err) });
      }
    }
  }

  const reportId = await resolveReportId(report.id);

  // Strip null bytes (`\u0000`) from user-supplied TEXT fields: Postgres
  // TEXT columns reject them with 22P05 (invalid_text_representation → 400),
  // which is the most plausible root-cause of the rare `reports` insert 400s
  // we see when clients paste HTML/binary-ish content into the description
  // (Sentry scrubs the server-side error, so we also rename the log field
  // from `error` → `errMsg` below so it survives default scrubbers).
  const sanitizeText = (s: string | undefined | null): string | null =>
    typeof s === 'string' ? s.replace(/\u0000/g, '') : (s ?? null);

  // 2026-05-07 SDK boost: breadcrumbs / tags / sentryContext arrived as
  // top-level fields on the report shape. As of migration
  // `20260507120000_sdk_observability_columns` they get promoted to
  // first-class jsonb / text columns so the admin /reports UI can
  // filter "tags @> '{feature: checkout-v2}'" via the GIN index and
  // correlate to Sentry distributed traces by `sentry_trace_id`.
  //
  // We ALSO keep them inside `custom_metadata` for ~1 release cycle so
  // older API consumers (scripts, MCP tools) that haven't been updated
  // to read the dedicated columns don't suddenly stop seeing the data.
  // After GA we'll drop the duplicate write.
  const richSentryContext = (report as { sentryContext?: Record<string, unknown> }).sentryContext;
  const sentryEventId =
    sanitizeText(report.sentryEventId) ??
    (typeof richSentryContext?.eventId === 'string' ? richSentryContext.eventId : null);
  const sentryReplayId =
    sanitizeText(report.sentryReplayId) ??
    (typeof richSentryContext?.replayId === 'string' ? richSentryContext.replayId : null);
  const sentryTraceId =
    typeof richSentryContext?.traceId === 'string' ? richSentryContext.traceId : null;
  const sentryRelease =
    typeof richSentryContext?.release === 'string' ? richSentryContext.release : null;
  const sentryEnvironment =
    typeof richSentryContext?.environment === 'string' ? richSentryContext.environment : null;

  const rawBreadcrumbs = (report as { breadcrumbs?: unknown }).breadcrumbs;
  const rawTags = (report as { tags?: unknown }).tags;
  const breadcrumbsCol = Array.isArray(rawBreadcrumbs) ? rawBreadcrumbs : null;
  const tagsCol =
    rawTags && typeof rawTags === 'object' && !Array.isArray(rawTags)
      ? (rawTags as Record<string, unknown>)
      : null;
  const enrichedMetadata: Record<string, unknown> = {
    ...(report.metadata ?? {}),
    ...(breadcrumbsCol ? { breadcrumbs: breadcrumbsCol } : {}),
    ...(tagsCol ? { tags: tagsCol } : {}),
    ...(richSentryContext ? { sentry: richSentryContext } : {}),
    ...(replayPath ? { replayPath, ...replayMeta } : replayMeta),
  };

  // Normalise reporter identity across SDK shapes (nested metadata.user, flat
  // metadata.userId/*, or Sentry scope) so the same logic drives both the
  // reports.reporter_user_id column and the end_users linkage below.
  const reporterIdentity = resolveReporterIdentity(
    report.metadata as Record<string, unknown> | undefined,
    richSentryContext?.user as { id?: string; email?: string; name?: string } | undefined,
  );

  // If the SDK included a W3C traceparent (either from the page's APM or
  // self-generated by the SDK), mint a child span and store it so downstream
  // Edge Functions (classify-report, fix-worker) can propagate it forward.
  const inboundTraceparent =
    typeof (report.metadata as Record<string, unknown> | undefined)?.traceparent === 'string'
      ? (report.metadata as Record<string, unknown>).traceparent as string
      : null
  const reportTraceparent = childTraceparent(inboundTraceparent)
  enrichedMetadata.traceparent = reportTraceparent


  // SEC (Wave 5 Gap-A): scrub PII from text fields before writing to Postgres.
  // This ensures the at-rest copy is already redacted — not just the pre-LLM copy.
  const safeDescription = scrubText(sanitizeText(report.description) ?? '');
  const safeUserIntent = cutText(scrubText(sanitizeText(report.userIntent) ?? ''), REPORT_LIMITS.intent) || null;

  // Two pictures without words read the same and are not: the second one stays.
  const recentDuplicateId = safeDescription === PICTURE_ONLY ? null : await findRecentDuplicateReport(
    db,
    projectId,
    tokenHash,
    safeDescription,
    report.userCategory ?? report.category ?? 'other',
  );
  if (recentDuplicateId) {
    log.info('Content-deduped report ingest', {
      reportId: recentDuplicateId,
      projectId,
      windowMs: INGEST_CONTENT_DEDUP_WINDOW_MS,
    });
    return { ok: true, reportId: recentDuplicateId, deduplicated: true };
  }
  const safeConsoleLogs = Array.isArray(report.consoleLogs)
    ? report.consoleLogs.map((entry: Record<string, unknown>) => ({
        ...entry,
        message: typeof entry.message === 'string' ? cutText(scrubText(entry.message), REPORT_LIMITS.message) : entry.message,
        ...(typeof entry.stack === 'string' ? { stack: cutText(entry.stack, REPORT_LIMITS.stack) } : {}),
      }))
    : report.consoleLogs;
  const safeNetworkLogs = Array.isArray(report.networkLogs)
    ? report.networkLogs.map((sent: Record<string, unknown>) => {
        const entry: Record<string, unknown> = {
          ...sent,
          method: cutText(String(sent.method), REPORT_LIMITS.field),
          ...(typeof sent.error === 'string' ? { error: cutText(sent.error, REPORT_LIMITS.requestError) } : {}),
        };
        const scrubHeaders = (raw: unknown): unknown => {
          if (!raw || typeof raw !== 'object') return raw;
          const out: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
            // Always redact Authorization / Cookie headers — they carry bearer tokens.
            const lower = k.toLowerCase();
            if (lower === 'authorization' || lower === 'cookie' || lower === 'set-cookie') {
              out[k] = '[redacted]';
            } else {
              out[k] = typeof v === 'string' ? scrubPii(v) : v;
            }
          }
          return out;
        };
        const sentUrl = typeof sent.url === 'string' ? cutText(scrubUrl(sent.url), REPORT_LIMITS.address) : null;
        if (sentUrl === null) return {
          ...entry,
          requestHeaders: scrubHeaders(entry.requestHeaders),
          responseHeaders: scrubHeaders(entry.responseHeaders),
        };
        try {
          const u = new URL(sentUrl);
          scrubParams(u);
          return {
            ...entry,
            url: scrubPii(u.toString()),
            requestHeaders: scrubHeaders(entry.requestHeaders),
            responseHeaders: scrubHeaders(entry.responseHeaders),
          };
        } catch {
          return {
            ...entry,
            url: scrubPii(sentUrl),
            requestHeaders: scrubHeaders(entry.requestHeaders),
            responseHeaders: scrubHeaders(entry.responseHeaders),
          };
        }
      })
    : report.networkLogs;

  const { error: insertError, droppedFeeling } = await insertReportRow(db, {
    id: reportId,
    project_id: projectId,
    description: safeDescription,
    user_category: report.userCategory ?? report.category,
    user_intent: safeUserIntent,
    // ADR 0131: only a known choice reaches here (reportSubmissionSchema drops the rest).
    ...(report.feeling ? { reporter_feeling: report.feeling } : {}),
    screenshot_path: screenshotPath,
    environment: report.environment ?? {},
    console_logs: safeConsoleLogs,
    network_logs: safeNetworkLogs,
    performance_metrics: report.performanceMetrics,
    repro_timeline: report.timeline,
    selected_element: report.selectedElement,
    custom_metadata: Object.keys(enrichedMetadata).length > 0 ? enrichedMetadata : null,
    breadcrumbs: breadcrumbsCol,
    tags: tagsCol,
    sentry_trace_id: sentryTraceId,
    sentry_release: sentryRelease,
    sentry_environment: sentryEnvironment,
    proactive_trigger: sanitizeText(report.proactiveTrigger),
    category: report.category ?? 'other',
    status: 'new',
    reporter_token_hash: tokenHash,
    reporter_user_id: reporterIdentity.id,
    // reporter-kind.ts rule 6: an AI agent's own account is decided here, at insert; the
    // database cannot read MUSHI_AGENT_USER_IDS. Otherwise the fill trigger decides.
    ...(isAgentAccount(reporterIdentity.id == null ? null : String(reporterIdentity.id))
      ? {
          reporter_kind: reporterKindOf({
            source: 'widget',
            metadata_source: typeof enrichedMetadata.source === 'string' ? enrichedMetadata.source : null,
            filed_via: typeof enrichedMetadata.filed_via === 'string' ? enrichedMetadata.filed_via : null,
            platform: typeof report.environment?.platform === 'string' ? report.environment.platform : null,
            proactive_trigger: sanitizeText(report.proactiveTrigger),
            reporter_is_agent: true,
            // Rule 7 comes first: a report linked to a paid tester is the tester's.
            tester_linked: Boolean(options?.testerId),
          }),
        }
      : {}),
    session_id: sanitizeText(report.sessionId),
    app_version: sanitizeText(
      report.appVersion ??
        (typeof (report.metadata as Record<string, unknown> | undefined)?.appVersion === 'string'
          ? cutLabel((report.metadata as Record<string, unknown>).appVersion as string, APP_VERSION_MAX)
          : null),
    ),
    sdk_package: sanitizeText(report.sdkPackage),
    sdk_version: sanitizeText(report.sdkVersion),
    sentry_event_id: sentryEventId,
    sentry_replay_id: sentryReplayId,
    queued_at: report.queuedAt,
    synced_at: new Date().toISOString(),
    created_at: report.createdAt,
    // Mushi Bounties tester linkage (Wave 6)
    ...(options?.testerId ? { tester_id: options.testerId } : {}),
    ...(options?.testerSubmissionId ? { tester_submission_id: options.testerSubmissionId } : {}),
  });
  if (droppedFeeling) {
    log.warn('reports.reporter_feeling missing; stored the report without the reporter feeling', { reportId });
  }

  if (insertError) {
    const errCode = (insertError as { code?: string }).code;
    // 23505 = unique_violation on the PK (reports.id). The SDK sends a stable
    // UUID per logical attempt and retries on network failure — so a 23505 means
    // the report was already stored on a previous attempt. Treat it as success
    // (idempotent semantics) and return the existing reportId to the SDK so it
    // stops retrying. Before returning, ensure the processing_queue row exists:
    // the first attempt may have crashed after the reports insert but before
    // the queue insert, leaving the report permanently un-classified.
    if (errCode === '23505') {
      log.info('Duplicate report id — already stored, returning existing', { reportId });
      const { count: qCount } = await db
        .from('processing_queue')
        .select('id', { count: 'exact', head: true })
        .eq('report_id', reportId)
        .eq('stage', 'stage1')
        .in('status', ['pending', 'processing']);
      if ((qCount ?? 0) === 0) {
        // Queue row missing — re-insert to unblock classification on the retry.
        const { error: reQueueErr } = await db.from('processing_queue').insert({
          report_id: reportId,
          project_id: projectId,
          stage: 'stage1',
          status: 'pending',
        });
        if (reQueueErr && (reQueueErr as { code?: string }).code !== '23505') {
          log.warn('Re-queue after duplicate report failed', { reportId, errMsg: errorForLog(reQueueErr) });
        }
      }
      return { ok: true, reportId };
    }
    log.error('Report insert failed', {
      reportId,
      // Renamed from `error` → `errMsg` so Sentry's default data scrubbers
      // don't mask the actual Postgres failure. Without this we only see
      // `"[Filtered]"` in Sentry and can't triage the root cause.
      errMsg: errorForLog(insertError),
      errCode,
      errDetails: dbDetail((insertError as { details?: string }).details),
      errHint: dbDetail((insertError as { hint?: string }).hint),
    });
    // The sender tries again with the same files, so these would stay behind each time. Only when the
    // database itself said no: after a lost answer the report may be stored after all, picture included.
    // Each try has its own random file name, so this never takes the file of a stored report.
    if (/^(?!08)[0-9A-Z]{5}$/.test(errCode ?? '')) {
      for (const remove of takeBack) {
        await remove().catch((err: unknown) => log.warn('File of an unstored report left behind', { projectId, err: errorForLog(err) }));
      }
    }
    return { ok: false, error: 'Failed to store report', ...(senderValueRefused(errCode) ? {} : { retry: true as const }) };
  }

  // Company funnel (mushi-self): the project's first real report = "activated".
  // Test reports, the demo seed, hand-filed reports and what the builder typed
  // in the setup wizard never count. Background work kept alive past the response (runInBackground);
  // repeat emits are no-ops on the dedup constraint.
  {
    const reportSource = typeof enrichedMetadata.source === 'string' ? enrichedMetadata.source : null;
    if (!firstReportEmitted.has(projectId) && canBeFirstReport(enrichedMetadata)) {
      firstReportEmitted.add(projectId);
      runInBackground((async () => {
        // Only the project's genuinely first real report counts. The dedup key
        // alone would stamp a "first report" on the first report after deploy
        // for projects that already had reports. (created_at, id) ordering
        // makes concurrent first reports agree on one winner. 50 is plenty: a
        // project has at most a handful of test reports before a real one.
        const { data: oldest, error: oldestErr } = await db
          .from('reports')
          .select('id, custom_metadata')
          .eq('project_id', projectId)
          .order('created_at', { ascending: true })
          .order('id', { ascending: true })
          .limit(50);
        if (oldestErr) throw oldestErr;
        if (!isFirstRealReport((oldest ?? []) as OldestReportRow[], reportId)) return;

        const { data: proj } = await db
          .from('projects')
          .select('owner_id')
          .eq('id', projectId)
          .maybeSingle();
        // Company funnel row: product_events.project_id is the self project
        // (no projectId on purpose); the host project is properties.project_id.
        // See ProductEventPayload.projectId.
        await emitProductEvent(db, {
          userId: ((proj as { owner_id?: string | null } | null)?.owner_id) ?? null,
          eventName: 'first_report_received',
          surface: 'server',
          properties: {
            project_id: projectId,
            source: reportSource,
            sdk_package: report.sdkPackage ?? null,
          },
          dedupKey: `first_report_received:${projectId}`,
        });
      })().catch((err: unknown) =>
        log.warn('first_report_received emit failed (non-fatal)', { projectId, err: errorForLog(err) }),
      ), 'first_report_received');
    }
  }

  // New-user path (plan-simplicity Phase 0): `first_real_report` = the
  // project's first end-user report from a deployed app, the rule activation.ts
  // uses (not a localhost test bug, not a console fixture or a hand-filed
  // report). first_report_received above stays as it is: it also counts a
  // test bug from a dev server, which is the step this one separates.
  // The pure check runs first, so most reports never reach the database.
  {
    const candidate: ActivationCandidateRow = {
      id: reportId,
      source: null, // reports.source defaults to 'widget' on this path
      custom_metadata: enrichedMetadata,
      url: typeof report.environment?.url === 'string' ? report.environment.url : null,
    };
    if (isActivationCandidate(candidate) && funnelStepMemo.claim('first_real_report', projectId)) {
      runInBackground((async () => {
        // Only end-user reports from a deployed app are read, so 50 rows of
        // localhost test bugs cannot push the first live one out of the window.
        const deployed = reportOriginFilter('deployed');
        let query = db
          .from('reports')
          .select('id, source, custom_metadata, url:environment->>url')
          .eq('project_id', projectId)
          .in('source', ['widget', 'sdk']);
        if (deployed?.kind === 'or') query = query.or(deployed.clause);
        const { data: earliest, error: earliestErr } = await query
          .order('created_at', { ascending: true })
          .order('id', { ascending: true })
          .limit(50);
        if (earliestErr) {
          funnelStepMemo.release('first_real_report', projectId);
          throw new Error(`first_real_report lookup failed: ${earliestErr.message}`);
        }
        if (!isFirstActivationCandidate((earliest ?? []) as ActivationCandidateRow[], reportId)) return;
        await emitFunnelStep(db, {
          step: 'first_real_report',
          projectId,
          properties: { report_id: reportId, sdk_package: report.sdkPackage ?? null },
        });
      })(), 'first_real_report');
    }
  }

  if (report.sdkPackage && report.sdkVersion) {
    upsertProjectSdkObservationAsync(db, {
      projectId,
      sdkPackage: report.sdkPackage,
      sdkVersion: report.sdkVersion,
      source: 'report',
      observedAt: report.createdAt ?? new Date().toISOString(),
    });
  }

  // Link the report to an end_user. Two paths:
  //
  // 1. Verified path (preferred): when the SDK forwards X-Mushi-User-Token and
  //    the project has an identity secret, verifyEndUserToken() authenticates the
  //    JWT and upserts an end_users row with jwt_verified_at set. The verified
  //    external_user_id / display_name / email_hash take precedence over the
  //    unsigned identify() metadata.
  //
  // 2. Unsigned path (fallback): unsigned identify() metadata from the report
  //    payload is resolved via resolveEndUser as before. jwt_verified_at stays
  //    null. Used when no token is present or verification fails.
  //
  // Both paths run in the background — linkage must never block ingest, and
  // runInBackground keeps the isolate alive until the link is written.
  runInBackground((async () => {
    try {
      // Attempt verified path first.
      if (options?.userToken) {
        const verified = await verifyEndUserToken(db, projectId, options.userToken).catch(
          (err: unknown) => {
            log.warn('verifyEndUserToken threw (fail-open)', { reportId, err: errorForLog(err) });
            return null;
          },
        );
        // An older SDK sends a report saved offline with the token of whoever is signed in
        // now. When the report itself names another person, it is theirs: linked as unsigned below.
        const author = (report.metadata?.user as { id?: unknown } | undefined)?.id;
        const sameAuthor = typeof author !== 'string' || author === verified?.externalUserId;
        if (verified?.endUserId && sameAuthor) {
          await db
            .from('reports')
            .update({ end_user_id: verified.endUserId, reporter_user_id: verified.externalUserId })
            .eq('id', reportId);
          log.info('Report linked to verified end_user', {
            reportId,
            endUserId: verified.endUserId,
            externalUserId: verified.externalUserId,
          });
          await awardPointsForEndUser(db, {
            projectId,
            organizationId: verified.organizationId,
            endUserId: verified.endUserId,
            action: 'report.submitted',
            reporterTokenHash: tokenHash,
            reportId,
            metadata: { source: 'sdk_report_verified' },
          }).catch((err: unknown) =>
            log.warn('report.submitted award failed (verified)', { reportId, err: errorForLog(err) }),
          );
          return; // Verified path done — skip unsigned fallback.
        }
      }

      // Unsigned fallback: use identity from the report payload's metadata.
      const reporterUserId = reporterIdentity.id ? reporterIdentity : undefined;
      if (!reporterUserId?.id) return;
      const { data: proj } = await projectOrgRow(db, projectId);
      const organizationId = proj?.organization_id;
      if (!organizationId) return;
      const endUser = await resolveEndUser(db, {
        organizationId,
        externalUserId: reporterUserId.id!,
        traits: {
          email: reporterUserId.email ?? null,
          name: reporterUserId.name ?? null,
          provider: reporterUserId.provider ?? null,
        },
        reporterTokenHash: tokenHash,
      });
      if (endUser?.id) {
        await db
          .from('reports')
          .update({ end_user_id: endUser.id })
          .eq('id', reportId);
        log.info('Report linked to end_user (unsigned)', { reportId, endUserId: endUser.id });

        // D1: award report.submitted points.
        await awardPointsForEndUser(db, {
          projectId,
          organizationId,
          endUserId: endUser.id,
          action: 'report.submitted',
          reporterTokenHash: tokenHash,
          reportId,
          metadata: { source: 'sdk_report' },
        }).catch((err: unknown) =>
          log.warn('report.submitted award failed', { reportId, err: errorForLog(err) }),
        );
      }
    } catch (err) {
      log.warn('end_user linkage failed', { reportId, err: errorForLog(err) });
    }
  })(), 'end_user linkage');

  // Insert into processing queue. Uses upsert with ignoreDuplicates so
  // a retry (after a crash between the reports insert and this line) doesn't
  // create a duplicate stage1 entry. The unique constraint on (report_id, stage)
  // enforces idempotency; if neither the DB constraint nor the ignoreDuplicates
  // flag exist yet (legacy schema), the 23505 error is logged as a warning so
  // the duplicate entry is visible but doesn't fail the ingest.
  const { error: queueError } = await db.from('processing_queue').upsert(
    { report_id: reportId, project_id: projectId, stage: 'stage1', status: 'pending' },
    { onConflict: 'report_id,stage', ignoreDuplicates: true },
  );
  if (queueError) {
    const qErrCode = (queueError as { code?: string }).code;
    if (qErrCode === '23505') {
      // Duplicate queue entry — report was already queued on a prior attempt; safe to ignore.
      log.info('Queue entry already exists (idempotent retry)', { reportId });
    } else {
      // Real failure: the report is stored but will not be classified unless the
      // scheduled reconciler picks it up. Elevated to error so monitoring alerts fire.
      log.error('Queue insert failed — report stored but not queued for classification', {
        reportId,
        errMsg: errorForLog(queueError),
        errCode: qErrCode,
      });
    }
  }

  // D5: meter the ingest. In the background — billing must never
  // block ingest, but a dropped row is an unbilled report, so the insert is
  // kept alive past the response. The hourly `usage-aggregator` cron rolls
  // these up and pushes a Stripe Meter Event per (project, day_utc).
  runInBackground(
    Promise.resolve(
      db
        .from('usage_events')
        .insert({
          project_id: projectId,
          event_name: 'reports_ingested',
          quantity: 1,
          metadata: { report_id: reportId },
        }),
    ).then(({ error }) => {
      if (error) log.warn('Usage event insert failed', { reportId, error: errorForLog(error) });
    }),
    'usage_events insert',
  );

  // D1: fire `report.created` to all webhook plugins. Fully async —
  // plugin failures must not impact ingest latency or block the pipeline.
  // try/catch guards against synchronous throws (e.g. ReferenceError during a
  // deploy gap) that would otherwise escape through the async call chain and
  // surface as a 500 on the ingest endpoint even though the report was saved.
  try {
    dispatchPluginEventDetached(db, projectId, 'report.created', {
      report: {
        id: reportId,
        status: 'new',
        category: report.category,
        title: safeDescription.slice(0, 80),
      },
      source: (report.metadata as Record<string, unknown> | undefined)?.source ?? null,
    }).then(undefined, (err: unknown) =>
      log.warn('Plugin dispatch failed', { event: 'report.created', err: errorForLog(err) }),
    );
  } catch (err) {
    log.warn('Plugin dispatch failed (sync)', { event: 'report.created', err: errorForLog(err) });
  }

  // The caller classifies this report itself (precomputed test diagnosis).
  if (options?.skipClassification) {
    return { ok: true, reportId };
  }

  // Check circuit breaker before invoking classification
  const shouldProcess = await checkCircuitBreaker(db);

  if (shouldProcess) {
    triggerClassification(reportId, projectId);
  } else {
    await db.from('reports').update({ status: 'queued' }).eq('id', reportId);
    log.warn('Circuit breaker open — report queued', { reportId });
    // Notify Slack so a queued-but-unclassified report is never silent.
    // In the background; channel/webhook fetched from project_settings.
    runInBackground((async () => {
      try {
        const { data: ps } = await db
          .from('project_settings')
          .select('slack_webhook_url, slack_channel_id, slack_bot_token_ref')
          .eq('project_id', projectId)
          .maybeSingle();
        const text = `⚠️ New report queued (classification paused — circuit breaker open)\n• Report: \`${reportId}\`\n• Category: ${slackText(String(report?.category ?? 'unknown'), 60)}\nCheck the Mushi Mushi console to re-enable classification.`;
        if (ps?.slack_webhook_url) {
          await sendSlackText(ps.slack_webhook_url, text);
        } else if (ps?.slack_channel_id) {
          await sendBotMessage({ channel: ps.slack_channel_id, text, db, projectId });
        }
      } catch (err) {
        log.warn('Circuit-breaker Slack notify failed', { reportId, err: errorForLog(err) });
      }
    })(), 'circuit-breaker slack notify');
  }

  return { ok: true, reportId };
}

async function checkCircuitBreaker(db: ReturnType<typeof getServiceClient>): Promise<boolean> {
  try {
    const { count: failedCount } = await db
      .from('processing_queue')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'failed')
      .gte('completed_at', new Date(Date.now() - 5 * 60 * 1000).toISOString());

    const { count: totalCount } = await db
      .from('processing_queue')
      .select('id', { count: 'exact', head: true })
      .gte('created_at', new Date(Date.now() - 5 * 60 * 1000).toISOString());

    if (!totalCount || totalCount < 5) return true;
    return (failedCount ?? 0) / totalCount < 0.5;
  } catch (err) {
    log.warn('circuit_breaker_check_failed', {
      err: errorForLog(err),
      action: 'fail_open',
    });
    return true;
  }
}

export function triggerClassification(reportId: string, projectId: string, requestId?: string) {
  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    const classifyPromise = fetch(`${supabaseUrl}/functions/v1/fast-filter`, {
      method: 'POST',
      headers: propagateRequestId(
        {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${serviceKey}`,
        },
        requestId,
      ),
      body: JSON.stringify({ reportId, projectId }),
    })
      .then(async (res) => {
        const db = getServiceClient();
        if (res.ok) {
          await db
            .from('processing_queue')
            .update({ status: 'completed', completed_at: new Date().toISOString() })
            .eq('report_id', reportId)
            .eq('status', 'pending');
        } else {
          const body = await res.text();
          await handleQueueFailure(db, reportId, `Stage 1 failed: ${res.status} ${body}`);
        }
      })
      .catch(async (err) => {
        const db = getServiceClient();
        await handleQueueFailure(db, reportId, String(err));
      });

    if (typeof (globalThis as unknown as Record<string, unknown>).EdgeRuntime !== 'undefined') {
      (globalThis as unknown as Record<string, unknown> & { EdgeRuntime: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime.waitUntil(classifyPromise);
    }
  } catch (err) {
    log.error('Failed to invoke fast-filter', { reportId, err: errorForLog(err) });
  }
}

async function handleQueueFailure(
  db: ReturnType<typeof getServiceClient>,
  reportId: string,
  error: string,
) {
  const { data: item } = await db
    .from('processing_queue')
    .select('id, attempts, max_attempts')
    .eq('report_id', reportId)
    .eq('status', 'pending')
    .single();

  if (!item) return;

  const attempts = (item.attempts ?? 0) + 1;
  const isDead = attempts >= (item.max_attempts ?? 3);

  await db
    .from('processing_queue')
    .update({
      attempts,
      last_error: error,
      status: isDead ? 'dead_letter' : 'failed',
      completed_at: new Date().toISOString(),
    })
    .eq('id', item.id);

  if (isDead) {
    log.error('Report moved to dead letter queue', { reportId, attempts });
  }
}

export async function invokeFixWorker(dispatchId: string, requestId?: string): Promise<void> {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) return;

  // Local dev: the functions endpoint sits on localhost:54321/functions/v1.
  // Production: <project>.supabase.co/functions/v1. SUPABASE_URL is the
  // base of either. We never await this — the worker reports back via the
  // fix_dispatch_jobs row that the SSE endpoint subscribes to.
  await fetch(`${supabaseUrl}/functions/v1/fix-worker`, {
    method: 'POST',
    headers: propagateRequestId(
      {
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json',
      },
      requestId,
    ),
    body: JSON.stringify({ dispatchId }),
    // Don't block the dispatch response on the worker booting.
    signal: AbortSignal.timeout(2_000),
  }).catch(() => {
    /* worker is fire-and-forget */
  });
}
