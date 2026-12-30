import { scrubDiscovery, scrubReport } from './report-scrub';
import type {
  MushiApiClient,
  MushiApiResponse,
  MushiAssistantReply,
  MushiCrossAppReport,
  MushiLeaderboardEntry,
  MushiPageContext,
  MushiReport,
  MushiReportStatus,
  MushiReporterComment,
  MushiReporterReport,
  MushiRewardsConsentProof,
  MushiRuntimeSdkConfig,
  MushiSdkVersionInfo,
  MushiTesterReputation,
  MushiTierResult,
  MushiSessionEventPayload,
  MushiProductEventPayload,
} from './types';
import { checkReportPayloadSize } from './payload-guard';
import { sha256Hex, hmacSha256Hex } from './digest';
import { isPageUnloading, sendOnUnload } from './unload-transport';
import { createLogger } from './logger';
import { canEncode, encodeBody, notUnderstood, ENCODED_BODY_TYPE, REFUSED_BY_HOST, refusedByHost } from './encoded-body';

const apiLog = createLogger({ scope: 'mushi:api', level: 'warn' });

type Outbound = { url: string; headers: Record<string, string>; body: string; path: string };

// The POST still waiting on a response (or on a retry). Cleared when the
// request settles, so a pagehide long after a delivered report sends nothing.
let lastOutbound: Outbound | null = null;

/** Replay the in-flight POST via keepalive/beacon during pagehide. */
export function flushLastOutboundOnUnload(): boolean {
  const outbound = lastOutbound;
  lastOutbound = null;
  return !!outbound && sendOnUnload(outbound);
}

// One-time credential-failure warning gate — emitted at most once per JS
// process so it's visible without flooding the console on every queued retry.
let _credWarningEmitted = false;
let _hostWarningEmitted = false;
let _personWarningEmitted = false;

/** Codes that refuse the person's proof. The project ID and key were accepted before it was checked. */
const PERSON_NOT_CONFIRMED = /^(IDENTITY|HOST_JWT)_/;

/** Header carrying the signed end-user identity token (verified server-side). */
export const MUSHI_USER_TOKEN_HEADER = 'X-Mushi-User-Token';
/** Project scope header — paired with the API key on every SDK request. */
export const MUSHI_PROJECT_HEADER = 'X-Mushi-Project';
/** Build-time SDK package identity — recorded on every authenticated heartbeat. */
export const MUSHI_SDK_PACKAGE_HEADER = 'X-Mushi-SDK-Package';
export const MUSHI_SDK_VERSION_HEADER = 'X-Mushi-SDK-Version';

/** Build the standard authenticated SDK ingest headers (shared by api-client + offline flush). */
export function buildSdkIngestHeaders(opts: {
  apiKey: string;
  projectId: string;
  sdkPackage?: string;
  sdkVersion?: string;
  userToken?: string | null;
  internalKind?: MushiInternalRequestKind;
}): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Mushi-Api-Key': opts.apiKey,
    [MUSHI_PROJECT_HEADER]: opts.projectId,
  };
  if (opts.sdkPackage) headers[MUSHI_SDK_PACKAGE_HEADER] = opts.sdkPackage;
  if (opts.sdkVersion) headers[MUSHI_SDK_VERSION_HEADER] = opts.sdkVersion;
  if (opts.userToken) headers[MUSHI_USER_TOKEN_HEADER] = opts.userToken;
  if (opts.internalKind) headers[MUSHI_INTERNAL_HEADER] = opts.internalKind;
  return headers;
}

export interface ApiClientOptions {
  projectId: string;
  apiKey: string;
  /**
   * Override the API endpoint. Defaults to the canonical Cloud URL
   * (DEFAULT_API_ENDPOINT). Self-hosted users MUST set this.
   */
  apiEndpoint?: string;
  timeout?: number;
  maxRetries?: number;
  /**
   * Circuit breaker for the endpoint. After `threshold` consecutive
   * unreachable failures (network errors / exhausted 5xx) the client
   * fast-fails for `cooldownMs` instead of hammering a down endpoint, then
   * half-opens (one trial request). Fast-failed requests return a transient
   * error so the offline queue still captures the report. Set
   * `enabled: false` to opt out. Defaults: enabled, threshold 4, cooldown 30s.
   */
  circuitBreaker?: { enabled?: boolean; threshold?: number; cooldownMs?: number };
  /** When set, sent on every request so heartbeats record the running SDK version. */
  sdkPackage?: string;
  sdkVersion?: string;
  /**
   * Returns the current signed end-user identity JWT, or null when the user is
   * anonymous. When present it is sent on the X-Mushi-User-Token header so the
   * backend can verify it and scope identity-bound features to that user.
   */
  getUserToken?: () => string | null | undefined;
  /** The id of the person signed in now: a saved report by someone else goes without their token. */
  getUserId?: () => string | null | undefined;
  /**
   * Same-origin (or absolute) proxy. When set, replaces `apiEndpoint` as the
   * request base so browser calls stay first-party. See `MushiConfig.tunnel`.
   */
  tunnel?: string;
  /**
   * The app's "Count visits" switch as last known on this device. The client
   * follows `countVisits` of every config it reads after that.
   */
  countVisits?: boolean;
}

// V5.3 (M-cross-cutting): canonical Cloud URL — the older `api.mushimushi.dev`
// hostname was never wired up. Self-hosted users MUST override `apiEndpoint`.
export const DEFAULT_API_ENDPOINT = 'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api';
export const MUSHI_INTERNAL_HEADER = 'X-Mushi-Internal';
export const MUSHI_INTERNAL_INIT_MARKER = '__mushiInternal';

export type MushiInternalRequestKind = 'sdk-config' | 'report-submit' | 'report-status' | 'reporter-poll' | 'diagnose' | 'discovery' | 'community';

/** Resolve the HTTP base: tunnel wins so ingest stays first-party. */
export function resolveRequestBaseUrl(apiEndpoint: string | undefined, tunnel?: string): string {
  const trimmedTunnel = tunnel?.trim();
  if (trimmedTunnel) return trimmedTunnel.replace(/\/$/, '');
  return (apiEndpoint ?? DEFAULT_API_ENDPOINT).replace(/\/$/, '');
}

export const DEFAULT_TIMEOUT = 10_000;
export const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_CIRCUIT_THRESHOLD = 4;
const DEFAULT_CIRCUIT_COOLDOWN_MS = 30_000;
// Longest Retry-After window we will sit out inside a single request. Anything
// beyond this is left to the offline queue, whose flush ticks are the right
// place for a multi-minute wait — parking the caller on that sleep would stall
// the SDK (and, on the direct-submit path, the user's report) for minutes.
// Matches the ceiling of getBackoffDelay below.
const MAX_INLINE_RETRY_WAIT_MS = 10_000;

/** Who wrote a report: the id its sender put in `metadata.user`, or null. */
export function reportAuthorId(report: unknown): string | null {
  return (report as { metadata?: { user?: { id?: string } } } | undefined)?.metadata?.user?.id ?? null;
}

function consentBody(proof?: MushiRewardsConsentProof): { text_version: string; how: string } | undefined {
  return proof && { text_version: proof.textVersion, how: proof.how };
}

export function createApiClient(options: ApiClientOptions): MushiApiClient {
  const {
    projectId,
    apiKey,
    apiEndpoint = DEFAULT_API_ENDPOINT,
    tunnel,
    timeout = DEFAULT_TIMEOUT,
    maxRetries = DEFAULT_MAX_RETRIES,
    getUserToken,
    getUserId,
    sdkPackage,
    sdkVersion,
    circuitBreaker,
  } = options;
  // "Count visits" off in the console: visits, product events and found pages stay here. The
  // server refuses them too. Answered as sent, so a tracker drops them instead of keeping them.
  let countVisits = options.countVisits !== false;

  let baseUrl = resolveRequestBaseUrl(apiEndpoint, tunnel);

  // Circuit breaker state (per client). Trips after consecutive unreachable
  // failures so a down endpoint isn't hammered; half-opens after a cooldown.
  const cbEnabled = circuitBreaker?.enabled !== false;
  const cbThreshold = Math.max(1, circuitBreaker?.threshold ?? DEFAULT_CIRCUIT_THRESHOLD);
  const cbCooldownMs = Math.max(1_000, circuitBreaker?.cooldownMs ?? DEFAULT_CIRCUIT_COOLDOWN_MS);
  let cbFailures = 0;
  let cbOpenUntil = 0;
  const cbIsOpen = (): boolean => cbEnabled && cbOpenUntil > Date.now();
  const cbRecordReachable = (): void => { cbFailures = 0; cbOpenUntil = 0; };
  const cbRecordUnreachable = (): void => {
    if (!cbEnabled) return;
    cbFailures += 1;
    if (cbFailures >= cbThreshold) cbOpenUntil = Date.now() + cbCooldownMs;
  };

  /** From /v1/sdk/config. */
  let serverReadsEncoded: boolean | undefined;
  /**
   * Until the config answers, only a report goes out encoded: a server too old for the form refuses
   * it as a report, but some of its other routes would act without what was sent.
   */
  const mayEncode = (path: string) => canEncode() && (serverReadsEncoded ?? path === '/v1/reports');

  /**
   * The signed identity can hold a name and an email address, so it goes only where the server reads
   * it: reports, the person's own reports, notices and rewards, the assistant, and counted visits.
   */
  const identityFor = (path: string) => (/v1.(rep|not|sdk.(me|a|se))/.test(path) && getUserToken?.()) || null;

  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    retries = maxRetries,
    internalKind?: MushiInternalRequestKind,
    extraHeaders?: Record<string, string>,
    cache?: RequestCache,
    /** Whose request this is, read once: a second try never takes the person who signed in since. */
    userToken: string | null = identityFor(path),
    /** Send the body encoded, and why: the plain try was refused on the way, or got no answer. */
    encoded?: 'refused' | 'lost',
  ): Promise<MushiApiResponse<T>> {
    // Reporter-inbox reads/replies sit outside the breaker in both directions:
    // a flaky inbox route must never trip it and push real report submissions
    // into the offline queue, and an open breaker shouldn't block the inbox.
    const tracked = internalKind !== 'reporter-poll';
    // Fast-fail while the circuit is open (cooldown not elapsed). Returns a
    // transient error so callers (e.g. the offline queue) capture the report
    // instead of blocking on a known-down endpoint.
    if (tracked && cbIsOpen()) {
      return { ok: false, error: { code: 'CIRCUIT_OPEN', message: 'Endpoint temporarily unavailable; retrying later.' } };
    }
    const url = `${baseUrl}${path}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const headers = {
      ...buildSdkIngestHeaders({
        apiKey,
        projectId,
        sdkPackage,
        sdkVersion,
        userToken,
        internalKind,
      }),
      ...extraHeaders,
      ...(encoded ? { 'Content-Type': ENCODED_BODY_TYPE } : {}),
    };
    const json = body ? JSON.stringify(body) : undefined;
    const serialized = json && encoded ? encodeBody(json) : json;
    let outbound: Outbound | null = null;
    if (serialized && method !== 'GET' && internalKind !== 'reporter-poll') {
      outbound = { url, headers, body: serialized, path };
      lastOutbound = outbound;
    }

    try {
      const response = await fetch(url, {
        method,
        headers,
        body: serialized,
        keepalive: isPageUnloading(),
        signal: controller.signal,
        ...(cache ? { cache } : {}),
        ...(internalKind ? { [MUSHI_INTERNAL_INIT_MARKER]: internalKind } : {}),
      } as RequestInit & { [MUSHI_INTERNAL_INIT_MARKER]?: MushiInternalRequestKind });

      clearTimeout(timer);

      // C7: data residency — follow a one-shot redirect when the
      // gateway tells us the project lives in a different region. Cache the
      // new base URL so subsequent calls go straight to the right cluster.
      if (response.status === 307 || response.status === 308) {
        const target = response.headers.get('Location');
        if (target && retries > 0) {
          const targetBase = target.replace(/\/v1\/.*$/, '').replace(/\/$/, '');
          if (targetBase !== baseUrl) {
            baseUrl = targetBase;
            return request<T>(method, path, body, retries - 1, internalKind, extraHeaders, cache, userToken, encoded);
          }
        }
      }

      // Not accepted on the way to the API (ADR 0155): the same body once more, encoded. The code has no status, so every caller keeps the data and tries
      // again later, plain first.
      const hostRefused = refusedByHost(response);
      if (hostRefused && json && !encoded && mayEncode(path)) {
        return request<T>(method, path, body, retries, internalKind, extraHeaders, undefined, userToken, 'refused');
      }
      // Maybe a server too old to read the form, after a connection that was only lost.
      if (encoded === 'lost' && notUnderstood(response)) {
        if (retries > 0) return request<T>(method, path, body, retries - 1, internalKind, extraHeaders, undefined, userToken);
        if (tracked) cbRecordReachable();
        return { ok: false, error: { code: 'NETWORK_ERROR', message: 'The connection failed; retrying later.' } };
      }
      if (hostRefused || (encoded && notUnderstood(response))) {
        if (hostRefused && !_hostWarningEmitted) {
          _hostWarningEmitted = true;
          apiLog.warn(`${method} ${path} was ${REFUSED_BY_HOST}`);
        }
        if (tracked) cbRecordReachable();
        return { ok: false, error: { code: 'HOST_REFUSED', message: `The request was ${REFUSED_BY_HOST}` } };
      }

      if (!response.ok) {
        const errorBody = await response.json().catch(() => ({}));

        // Surface credential failures immediately — they'll never succeed on
        // retry and silently queuing them offline misleads the developer.
        const refusal = (errorBody as { error?: { code?: string; message?: string } }).error;
        if (PERSON_NOT_CONFIRMED.test(refusal?.code ?? '')) {
          if (!_personWarningEmitted) {
            _personWarningEmitted = true;
            console.error(
              `[Mushi] Could not confirm the signed-in person (${refusal!.code}). ` +
              `${refusal!.message ?? ''} The project ID and API key are fine.`,
            );
          }
        } else if ((response.status === 401 || response.status === 403) && !_credWarningEmitted) {
          _credWarningEmitted = true;
          // Only point to the hosted console when this client is actually using
          // the hosted Cloud endpoint — self-hosted deployments (custom
          // apiEndpoint) have their own console at an address we don't know.
          // Compare the slash-normalized `baseUrl`, not the raw `apiEndpoint`, so
          // a copy-pasted Cloud URL with a trailing slash still counts as Cloud.
          const where =
            baseUrl === DEFAULT_API_ENDPOINT
              ? 'Get the correct values at: https://mushi.kensaur.us/projects'
              : "Get the correct values from your Mushi console's Manage apps page.";
          console.error(
            `[Mushi] Credentials rejected (HTTP ${response.status}). ` +
            `Check your Project ID and API key scope (must be "report:write"). ` +
            where,
          );
        }

        // H17: 429 means "you are going too fast", not "your request is
        // wrong". It used to be returned as terminal — never retried — while
        // also counting as proof the endpoint was reachable, which reset the
        // circuit breaker on every response and left it unable to open under
        // sustained rate limiting. Treat it like a 5xx on both counts, and
        // honour Retry-After when the server sends one.
        const rateLimited = response.status === 429;
        const unusable = response.status >= 500 || rateLimited;
        const retryAfterMs = rateLimited
          ? parseRetryAfter(response.headers.get('Retry-After'))
          : null;

        // A server-supplied window wins over our backoff curve, but only while
        // it is short enough to wait out inline.
        const canWaitInline = retryAfterMs === null || retryAfterMs <= MAX_INLINE_RETRY_WAIT_MS;
        if (unusable && retries > 0 && canWaitInline) {
          await sleep(retryAfterMs ?? getBackoffDelay(maxRetries - retries));
          return request<T>(method, path, body, retries - 1, internalKind, extraHeaders, undefined, userToken, encoded);
        }
        // A 5xx or 429 that survived all retries means the endpoint is
        // effectively unusable; any other 4xx means it's reachable (app-level
        // error) — reset the circuit.
        if (tracked) {
          if (unusable) cbRecordUnreachable();
          else cbRecordReachable();
        }
        return {
          ok: false,
          error: {
            code:
              (errorBody as { error?: { code?: string } }).error?.code ||
              `HTTP_${response.status}`,
            message:
              (errorBody as { message?: string; error?: { message?: string } }).error?.message ||
              (errorBody as { message?: string }).message ||
              `HTTP ${response.status} error`,
            status: response.status,
          },
        };
      }

      const payload = await response.json();
      const data = payload && typeof payload === 'object' && 'ok' in payload && 'data' in payload
        ? (payload as { data: T }).data
        : payload as T;
      if (tracked) cbRecordReachable();
      return { ok: true, data };
    } catch (error) {
      clearTimeout(timer);

      if (retries > 0 && isRetryable(error)) {
        await sleep(getBackoffDelay(maxRetries - retries));
        // `extraHeaders` must ride along — dropping it here stripped the
        // Authorization header from every retried tester/community call.
        // A page can't read such a refusal (it has no CORS headers): fetch rejects as if the
        // connection failed. So there the next try sends the other form.
        const inPage = json && typeof document !== 'undefined' && error instanceof TypeError;
        const other = inPage ? (encoded || !mayEncode(path) ? undefined : 'lost') : encoded;
        return request<T>(method, path, body, retries - 1, internalKind, extraHeaders, undefined, userToken, other);
      }

      // Network error (timeout / DNS / refused) that exhausted retries —
      // count it toward tripping the circuit.
      if (tracked) cbRecordUnreachable();
      return {
        ok: false,
        error: {
          code: 'NETWORK_ERROR',
          message: error instanceof Error ? error.message : 'Unknown network error',
        },
      };
    } finally {
      // A retry replaces lastOutbound with its own entry, so only clear ours.
      if (lastOutbound === outbound) lastOutbound = null;
    }
  }

  /** A call the server takes only with proof of who the person is. Without any, it is not made. */
  async function provenRequest<T>(method: string, path: string, hostJwt?: string, body?: unknown): Promise<MushiApiResponse<T>> {
    if (!hostJwt && !getUserToken?.()) {
      return { ok: false, error: { code: 'NO_IDENTITY_PROOF', message: 'Nobody proved who this person is.' } };
    }
    return request<T>(method, path, body, 1, 'reporter-poll', hostJwt ? { 'X-Mushi-Host-Jwt': hostJwt } : undefined);
  }

  /**
   * Reporter-inbox calls ride request() — its timeout and retries, but outside
   * the circuit breaker (see `tracked`), so a flaky inbox can't degrade report
   * submission — adding only the signed digest headers. The hand-rolled fetch this
   * replaces had no timeout and could reject, which left the widget on
   * "Loading thread…" forever. Never rejects: crypto failures (e.g. no
   * SubtleCrypto on an insecure origin) resolve as a NETWORK_ERROR result.
   */
  async function requestForReporter<T>(
    method: string,
    path: string,
    reporterToken: string,
    body?: unknown,
  ): Promise<MushiApiResponse<T>> {
    try {
      const tokenHash = await sha256Hex(reporterToken);
      const ts = String(Date.now());
      return await request<T>(method, path, body, maxRetries, 'reporter-poll', {
        'X-Reporter-Token-Hash': tokenHash,
        'X-Reporter-Ts': ts,
        'X-Reporter-Hmac': await hmacSha256Hex(apiKey, `${projectId}.${ts}.${tokenHash}`),
      });
    } catch (error) {
      return { ok: false, error: { code: 'NETWORK_ERROR', message: error instanceof Error ? error.message : 'Unknown error' } };
    }
  }

  return {
    async submitReport(sent: MushiReport, saved?: boolean) {
      // The last scrub before a report leaves the SDK, whichever path built it (report-scrub.ts).
      const report = scrubReport(sent);
      const guard = checkReportPayloadSize(report);
      if (!guard.ok) {
        return {
          ok: false,
          error: {
            code: guard.serializeFailed ? 'SERIALIZE_FAILED' : 'PAYLOAD_TOO_LARGE',
            message: guard.reason ?? 'Report payload exceeds size limit',
          },
        };
      }
      return request<{ reportId: string }>('POST', '/v1/reports', report, maxRetries, 'report-submit', undefined, undefined,
        saved && reportAuthorId(report) !== (getUserId?.() ?? null) ? null : undefined);
    },

    async getReportStatus(reportId: string) {
      return request<{ status: MushiReportStatus }>('GET', `/v1/reports/${reportId}/status`, undefined, maxRetries, 'report-status');
    },

    async getSdkConfig(opts?: { fresh?: boolean }) {
      // fresh: skip the browser's HTTP cache (the route allows max-age=60 plus
      // stale-while-revalidate=300). trackSessions 'on-demand' needs it: a
      // stale copy kept a stopped Journeys recording window alive for up to
      // ~6 minutes (live test, 2026-11-13).
      const config = await request<MushiRuntimeSdkConfig>('GET', '/v1/sdk/config', undefined, maxRetries, 'sdk-config', undefined, opts?.fresh ? 'no-store' : undefined);
      if (config.ok && config.data) countVisits = config.data.countVisits !== false;
      if (config.ok) serverReadsEncoded = config.data?.encodedBody === true;
      return config;
    },

    async askAssistant(input: { message: string; threadId?: string | null; context?: MushiPageContext | null }) {
      return request<MushiAssistantReply>(
        'POST',
        '/v1/sdk/assistant',
        {
          message: input.message,
          threadId: input.threadId ?? null,
          context: input.context ?? null,
        },
        1,
        'community',
      );
    },

    async getLatestSdkVersion(packageName: string) {
      const query = new URLSearchParams({ package: packageName }).toString();
      return request<MushiSdkVersionInfo>('GET', `/v1/sdk/latest-version?${query}`, undefined, maxRetries, 'sdk-config');
    },

    async postDiscoveryEvent(event) {
      if (!countVisits) return { ok: true, data: { accepted: false } };
      // Discovery is best-effort — only one retry on transient failure
      // and a tighter timeout than report submission. We don't queue
      // these offline because a stale observation is more likely to
      // misinform the proposer than it is to be useful.
      return request<{ accepted: boolean }>(
        'POST',
        '/v1/sdk/discovery',
        scrubDiscovery(event),
        1,
        'discovery',
      );
    },

    async listReporterReports(reporterToken: string) {
      return requestForReporter<{ reports: MushiReporterReport[] }>('GET', '/v1/reporter/reports', reporterToken);
    },

    reporterRequest: requestForReporter,

    async listReporterComments(reportId: string, reporterToken: string) {
      return requestForReporter<{ comments: MushiReporterComment[] }>(
        'GET',
        `/v1/reporter/reports/${reportId}/comments`,
        reporterToken,
      );
    },

    async replyToReporterReport(
      reportId: string,
      reporterToken: string,
      body: string,
      feedbackSignal?: string,
    ) {
      return requestForReporter<{ comment: MushiReporterComment; feedback?: Record<string, unknown> }>(
        'POST',
        `/v1/reporter/reports/${reportId}/reply`,
        reporterToken,
        { body, ...(feedbackSignal ? { feedback_signal: feedbackSignal } : {}) },
      );
    },

    async reopenReporterReport(reportId: string, reporterToken: string, note?: string) {
      return requestForReporter<{ outcome: Record<string, unknown> }>(
        'POST',
        `/v1/reporter/reports/${reportId}/reopen`,
        reporterToken,
        { note: note ?? '' },
      );
    },

    async listNotifications(reporterToken: string, opts?: { since?: string; limit?: number }) {
      const qs = new URLSearchParams();
      if (opts?.since) qs.set('since', opts.since);
      if (opts?.limit) qs.set('limit', String(opts.limit));
      const suffix = qs.size ? `?${qs.toString()}` : '';
      return requestForReporter<{ notifications: Array<Record<string, unknown>> }>(
        'GET',
        `/v1/notifications${suffix}`,
        reporterToken,
      );
    },

    async markNotificationRead(notificationId: string, reporterToken: string) {
      return requestForReporter<{ ok: boolean }>(
        'POST',
        `/v1/notifications/${notificationId}/read`,
        reporterToken,
        {},
      );
    },

    async listReporterFeatureBoard(reporterToken: string) {
      return requestForReporter<{ tickets: Array<Record<string, unknown>> }>(
        'GET',
        '/v1/reporter/feature-board',
        reporterToken,
      );
    },

    async voteReporterFeatureBoard(requestId: string, reporterToken: string) {
      return requestForReporter<{ voted: boolean; action: string }>(
        'POST',
        `/v1/reporter/feature-board/${requestId}/vote`,
        reporterToken,
        {},
      );
    },

    async postSessionEvent(payload: MushiSessionEventPayload) {
      if (!countVisits) return { ok: true, data: { accepted: false } };
      return request<{ accepted: boolean }>(
        'POST',
        '/v1/sdk/session',
        payload,
        1,
        'discovery',
        undefined,
        undefined,
        // Only these two can tie a visit to its person.
        /start|view/.test(payload.kind) ? getUserToken?.() : null,
      );
    },

    async postProductEvents(payload: MushiProductEventPayload) {
      if (!countVisits) return { ok: true, data: { accepted: 0, dropped: 0 } };
      return request<{ accepted: number; dropped: number }>(
        'POST',
        '/v1/sdk/events',
        payload,
        1,
        'discovery',
      );
    },

    async sendRewardsConsent(userId, granted, opts) {
      return provenRequest<{ opted_in: boolean }>('POST', '/v1/sdk/me/consent', opts?.hostJwt, {
        user_id: userId,
        opted_in: granted,
        consent: consentBody(opts?.consent),
      });
    },

    async getRewardsConsent(userId, hostJwt) {
      return provenRequest<{ answer: 'yes' | 'no' | 'unasked'; text_version: string | null }>(
        'GET',
        `/v1/sdk/me/consent?userId=${encodeURIComponent(userId)}`,
        hostJwt,
      );
    },

    async submitActivity(userId, events, opts) {
      return request<{ accepted: number; total: number; reason?: string }>(
        'POST',
        '/v1/sdk/activity',
        {
          user_id: userId,
          user_traits: opts?.userTraits,
          opted_in: opts?.optedIn,
          consent: consentBody(opts?.consent),
          reporter_token_hash: opts?.reporterTokenHash,
          ...(opts?.hostJwt ? { host_jwt: opts.hostJwt } : {}),
          events,
        },
        1,
        'discovery',
      );
    },

    async getMyPoints(userId) {
      return request<{ total_points: number; points_30d: number; points_lifetime: number; tier: MushiTierResult | null }>(
        'GET',
        `/v1/sdk/me/points?userId=${encodeURIComponent(userId)}`,
        undefined,
        1,
        'reporter-poll',
      );
    },

    async getMyTier(userId) {
      const res = await request<MushiTierResult | null>(
        'GET',
        `/v1/sdk/me/tier?userId=${encodeURIComponent(userId)}`,
        undefined,
        1,
        'reporter-poll',
      );
      // The server sends the row as it is stored.
      const row = res.data as (MushiTierResult & { display_name?: string; points_threshold?: number }) | null | undefined;
      return row
        ? { ...res, data: { ...row, displayName: row.display_name ?? row.displayName, pointsThreshold: row.points_threshold ?? row.pointsThreshold } }
        : res;
    },

    async getMyHistory(userId, opts) {
      const qs = new URLSearchParams({ userId, ...(opts?.limit ? { limit: String(opts.limit) } : {}) });
      return request<{ items: unknown[]; total: number }>(
        'GET',
        `/v1/sdk/me/history?${qs}`,
        undefined,
        1,
        'reporter-poll',
      );
    },

    async getHallOfFame(limit = 10) {
      return request<{
        data: Array<{
          display_name: string;
          email_hash: string | null;
          tier_slug: string | null;
          tier_name: string | null;
          points_30d: number;
          total_points: number;
        }>;
        meta: { project_name: string };
      }>(
        'GET',
        `/v1/sdk/hall-of-fame?limit=${limit}`,
        undefined,
        1,
        'reporter-poll',
      );
    },


    async sendMagicLink(email: string) {
      return request<{ ok: boolean }>(
        'POST',
        '/v1/tester/magic-link',
        { email },
        1,
        'community',
      );
    },

    async linkReporterToken(reporterTokenHash: string, jwt: string) {
      return request<{ ok: boolean; linked: number }>(
        'POST',
        '/v1/tester/link-reporter',
        { reporter_token_hash: reporterTokenHash },
        1,
        'community',
        { Authorization: `Bearer ${jwt}` },
      );
    },

    async getCrossAppReports(jwt: string, opts?: { limit?: number; offset?: number }) {
      const qs = new URLSearchParams();
      if (opts?.limit)  qs.set('limit',  String(opts.limit));
      if (opts?.offset) qs.set('offset', String(opts.offset));
      const suffix = qs.size ? `?${qs.toString()}` : '';
      return request<{ reports: MushiCrossAppReport[] }>(
        'GET',
        `/v1/tester/cross-app-reports${suffix}`,
        undefined,
        1,
        'community',
        { Authorization: `Bearer ${jwt}` },
      );
    },

    async getMyReputation(jwt: string) {
      return request<{ reputation: MushiTesterReputation | null }>(
        'GET',
        '/v1/tester/reputation',
        undefined,
        1,
        'community',
        { Authorization: `Bearer ${jwt}` },
      );
    },

    async getPublicLeaderboard(limit = 20) {
      return request<{ leaderboard: MushiLeaderboardEntry[] }>(
        'GET',
        `/v1/public/tester-leaderboard?limit=${limit}`,
        undefined,
        1,
        'reporter-poll',
      );
    },

    async getTesterStatus(jwt: string) {
      return request<{ is_tester: boolean; tester_id: string | null; public_handle: string | null; display_name: string | null }>(
        'GET',
        '/v1/me/tester-status',
        undefined,
        1,
        'community',
        { Authorization: `Bearer ${jwt}` },
      );
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getBackoffDelay(attempt: number): number {
  return Math.min(1000 * 2 ** attempt + Math.random() * 500, 10_000);
}

/**
 * Parse a `Retry-After` header into a delay in milliseconds. The header comes
 * in two shapes (RFC 9110): delta-seconds, or an HTTP-date to wait until.
 * Returns null when the header is absent, malformed, or negative, so the
 * caller falls back to its own backoff curve.
 */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | null {
  if (!value) return null;
  const raw = value.trim();
  if (!raw) return null;

  // delta-seconds. Guard against '' / whitespace (Number('') === 0) above.
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return seconds < 0 ? null : seconds * 1000;

  // HTTP-date. A date already in the past means "retry now", not a negative delay.
  const at = Date.parse(raw);
  if (Number.isNaN(at)) return null;
  return Math.max(at - now, 0);
}

function isRetryable(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') return true;
  if (error instanceof TypeError) return true; // network failures
  return false;
}
