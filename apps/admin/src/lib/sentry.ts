/**
 * FILE: apps/admin/src/lib/sentry.ts
 * PURPOSE: Single chokepoint for Sentry browser SDK init in the admin console.
 *          No-op when VITE_SENTRY_DSN is unset (local dev without secrets, or
 *          self-hosted forks that don't want to send telemetry to our org).
 *
 * PRIVACY:
 *   - sendDefaultPii: false — never auto-attach IPs, cookies, or request bodies
 *   - replays disabled — org free-tier quota (errors-only capture retained)
 *   - beforeSend and beforeBreadcrumb keep the names of query parameters and drop
 *     their values (safePath.ts): some pages carry a one-time token there
 *
 * INSTRUMENTATION:
 *   - reactRouterV7BrowserTracingIntegration gives transaction names that match
 *     route patterns (`/reports/:id`) instead of opaque URLs (`/reports/uuid…`),
 *     which is what makes performance dashboards usable. Pair with EXACTLY ONE
 *     `Sentry.withSentryReactRouterV7Routing(Routes)` in App.tsx — wrapping
 *     nested Routes will collapse parametrized transactions into the parent's
 *     splat (`/reports/:id` → `/reports/*`) because React commits child
 *     effects before parent effects.
 */

import { useEffect } from 'react'
import {
  createRoutesFromChildren,
  matchRoutes,
  useLocation,
  useNavigationType,
} from 'react-router-dom'
import * as Sentry from '@sentry/react'
import { safePath } from './safePath'
import { makeFetchTransport } from '@sentry/react'

// Sentry's transport-related types (Transport, Envelope, BrowserTransportOptions,
// TransportMakeRequestResponse) live inside @sentry/core and are NOT re-exported
// from @sentry/react's public surface (verified against @sentry/react@10.49.0
// and @sentry/browser@10.49.0). Rather than reach into an internal subpath
// that could move between minor versions, derive the few we need from the
// public function signatures.
type BrowserTransportOptions = Parameters<typeof makeFetchTransport>[0]
type Transport = ReturnType<typeof makeFetchTransport>
type SendArg = Parameters<Transport['send']>[0]
type SendResult = Awaited<ReturnType<Transport['send']>>


// ─── Self-disabling transport ───────────────────────────────────────────────
//
// Why: a rotated / disabled DSN returns 403 from the ingest endpoint forever.
// With Sentry's default transport, every captured event triggers another POST
// that fails the same way, polluting devtools, wasting battery, and making
// the real app's network panel unreadable. The transport-level circuit
// breaker trips after a small number of consecutive auth failures
// (403 / 401) and short-circuits subsequent sends to a no-op until the page
// reloads. Rate-limit (429) is handled separately by the SDK and must keep
// flowing to the upstream rate-limit logic.
const AUTH_FAIL_THRESHOLD = 3

/**
 * Wraps the SDK's own fetch transport at the envelope level: `send(envelope)`
 * goes straight to the fetch transport, which serializes it, applies rate
 * limits and records dropped events. Never nest it inside a second
 * `createTransport`: that hands `send` an already-serialized `{ body }`
 * request instead of an envelope, and every event is dropped before any
 * network call.
 * @internal exported for tests
 */
export function makeCircuitBreakingTransport(
  options: BrowserTransportOptions,
  fetchImpl?: Parameters<typeof makeFetchTransport>[1],
): Transport {
  const upstream = makeFetchTransport(options, fetchImpl)
  let consecutiveAuthFails = 0
  let transportDisabled = false
  return {
    ...upstream,
    async send(envelope: SendArg): Promise<SendResult> {
      if (transportDisabled) return {} as SendResult
      // Network-level failures propagate unchanged so the SDK's own retry
      // policy handles transient issues; only auth rejections (401/403) trip
      // the breaker.
      const response = await upstream.send(envelope)
      const status = response?.statusCode
      if (status === 401 || status === 403) {
        consecutiveAuthFails += 1
        if (consecutiveAuthFails >= AUTH_FAIL_THRESHOLD) {
          transportDisabled = true
          console.warn(
            `[mushi:sentry] Sentry transport disabled — DSN rejected ${consecutiveAuthFails} envelopes (HTTP ${status}). ` +
              'Rotate VITE_SENTRY_DSN or unset it to silence this warning.',
          )
        }
      } else if (status && status >= 200 && status < 300) {
        consecutiveAuthFails = 0
      }
      return response
    },
    flush: (timeout?: number) => upstream.flush(timeout),
  }
}

export function initSentry(): void {
  const dsn = import.meta.env.VITE_SENTRY_DSN
  if (!dsn) return

  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    release: import.meta.env.VITE_RELEASE,
    // Sentry 11 removed `sendDefaultPii` and now collects user info, cookies,
    // headers, bodies and query strings unless `dataCollection` says otherwise.
    // Keep the v10 `sendDefaultPii: false` posture: none of it is sent.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
    },
    // v11 turned this on by default; v10 did not attach stacks to captureMessage.
    attachStacktrace: false,
    tracesSampleRate: 0.05,
    transport: makeCircuitBreakingTransport,
    integrations: [
      Sentry.reactRouterV7BrowserTracingIntegration({
        useEffect,
        useLocation,
        useNavigationType,
        createRoutesFromChildren,
        matchRoutes,
        enableInp: true,
      }),
    ],
    denyUrls: [
      /extension:\/\//i,
      /chrome-extension:\/\//i,
      /moz-extension:\/\//i,
      /safari-extension:\/\//i,
    ],
    ignoreErrors: [
      // Browser extension noise we have zero leverage over
      /^Script error\.?$/,
      'ResizeObserver loop limit exceeded',
      'ResizeObserver loop completed with undelivered notifications',
      'Non-Error promise rejection captured',
      // User-cancelled requests — not a bug, expected control-flow signal
      'AbortError',
      'The operation was aborted',
      'cancelled',
      // Deploy-race or CDN blip: a page's chunk failed to download. The
      // route boundary reloads once by itself and then offers "Try again"
      // (lib/chunkReload.ts); nothing for us to fix.
      'ChunkLoadError',
      'Loading chunk',
      'Failed to fetch dynamically imported module',
      // Network blips users can't act on
      'Failed to fetch',
      'NetworkError when attempting to fetch resource',
      'Load failed',
    ],
    beforeBreadcrumb(crumb) {
      for (const key of ['url', 'from', 'to']) {
        if (typeof crumb.data?.[key] === 'string') crumb.data[key] = safePath(crumb.data[key] as string)
      }
      return crumb
    },
    beforeSend(event) {
      if (event.request?.url) {
        event.request.url = safePath(event.request.url)
      }
      if (event.request?.query_string && typeof event.request.query_string === 'string') {
        event.request.query_string = safePath(`?${event.request.query_string.replace(/^\?/, '')}`).slice(1)
      }
      // Drop React Fast Refresh re-registration artifacts. When a dev edits a
      // component during HMR, React Refresh briefly re-runs render with
      // partially-registered closures, throwing ReferenceErrors like
      // "SectionHeader is not defined" from inside `@react-refresh` frames.
      // These never reach the user (next render hoists correctly) and are pure
      // dev noise — see MUSHI-MUSHI-ADMIN-3 in Sentry. Filter at the SDK
      // boundary so the noise never costs an issue slot.
      const frames = event.exception?.values?.[0]?.stacktrace?.frames ?? []
      const isHmrArtifact = frames.some(f =>
        /@react-refresh|performReactRefresh/i.test(f.filename ?? '') ||
        /performReactRefresh/i.test(f.function ?? ''),
      )
      if (isHmrArtifact) return null
      return event
    },
  })
}

export { Sentry }
