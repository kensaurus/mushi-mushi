/**
 * Contract test: every Edge Function that is intended for *internal*
 * server-to-server calls must gate entry with `requireServiceRoleAuth` from
 * `_shared/auth.ts`.
 *
 * Why this test exists (Wave S, 2026-04-23):
 *   - `usage-aggregator` shipped with zero auth before a public URL; anyone
 *     who guessed the slug could burn Stripe metering.
 *   - `prompt-auto-tune` and `library-modernizer` had hand-rolled checks
 *     that only accepted `SUPABASE_SERVICE_ROLE_KEY`. pg_cron (our actual
 *     caller) can't read that env var — the Supabase CLI refuses to set
 *     secrets starting with `SUPABASE_` — so cron requests were silently
 *     dropped as 401 and the weekly loops never ran.
 *
 * Both failure modes share a root cause: no compile-time enforcement that
 * internal functions use the shared auth helper. This test reads the
 * function source verbatim (no Deno runtime, no live HTTP) and asserts
 * either:
 *   - The source imports `requireServiceRoleAuth` and calls it, OR
 *   - The function is explicitly allow-listed as "user-facing by design".
 *
 * Fail-closed: adding a new function without either an import or an
 * allow-list entry triggers a loud failure in CI. Adding a public endpoint
 * requires a one-line acknowledgement.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { resolve, join } from 'node:path'

const functionsRoot = resolve(
  __dirname,
  '../../supabase/functions',
)
const sharedAuthSource = readFileSync(join(functionsRoot, '_shared', 'auth.ts'), 'utf-8')

/**
 * Allow-list of functions that are publicly reachable by design and must
 * NOT gate with `requireServiceRoleAuth`. Each entry documents why the
 * function is safe without the shared helper.
 */
const PUBLIC_BY_DESIGN: Record<string, string> = {
  // Main HTTP API — uses `adminOrApiKey` / `apiKeyAuth` / `jwtAuth` per
  // route, which is the correct auth surface for user-facing endpoints.
  api: 'Per-route JWT / API-key auth via _shared/auth middlewares',
  // The overflow half of `api` (deploy size limit, 2026-10-21): `api` forwards
  // CI runner, inventory and Ask Mushi paths here, and every route keeps its
  // own adminOrApiKey / apiKeyAuth / jwtAuth gate on the forwarded headers.
  'api-ext': 'Per-route JWT / API-key auth via _shared/auth middlewares (routes forwarded from api)',
  // The second overflow half (api-ext over the deployment size limit, 2026-11-27):
  // UX runs, fresh-eyes, scorecard, timeline, captures, personas, security proof,
  // release kits, each route with its own gate on the forwarded headers.
  'api-loop': 'Per-route JWT / API-key auth via _shared/auth middlewares (routes forwarded from api)',
  // The third overflow half (2026-12-04 r2): the Security page's security check, AI and agents
  // scan and endpoint probes, each route with its own gate on the forwarded headers.
  'api-more': 'Per-route JWT / API-key auth via _shared/auth middlewares (routes forwarded from api)',
  // The fourth overflow half (2026-12-09): the Codebase Atlas, the codebase diagram and digest,
  // and SDK upgrade PRs, each route with its own gate on the forwarded headers.
  'api-repo': 'Per-route JWT / API-key auth via _shared/auth middlewares (routes forwarded from api)',
  // The fifth overflow half (2026-12-25): local workers and upkeep, each route with its own gate on
  // the forwarded headers.
  'api-work': 'Per-route JWT / API-key auth via _shared/auth middlewares (routes forwarded from api)',
  // Health check — verify_jwt=false by design so external monitors, load
  // balancers, and synthetic checks can reach it without credentials. Exposes
  // no user data (only {status, db, version}); DB probe is a no-table
  // get_db_epoch_ms RPC. Gating it would defeat its purpose.
  healthz: 'Public health endpoint — verify_jwt=false, exposes no user data',
  // Webhook receivers — verify provider HMAC/signature in-handler.
  'stripe-webhooks': 'Stripe signature verified in handler',
  'webhooks-github-indexer': 'GitHub HMAC verified in handler',
  'slack-interactions': 'Slack signing secret verified in handler',
  // Telegram Bot API webhook for the voice inbox — Telegram cannot carry a
  // Supabase JWT. Each update carries X-Telegram-Bot-Api-Secret-Token (set via
  // setWebhook) which handler.ts compares (sha256, constant-time) against
  // project_settings.telegram_webhook_secret_hash before any work.
  'telegram-webhook': 'Telegram setWebhook secret_token verified in handler',
  // Linear integration — public endpoints authenticated in-handler.
  // linear-oauth-callback: OAuth2 redirect target from Linear (user browser,
  //   no Supabase JWT); CSRF enforced via state nonce in linear_oauth_states.
  // webhooks-linear: receives Linear push events; HMAC-SHA256 signature
  //   verified per-project before processing.
  // webhooks-linear-agent: receives Linear AppUserNotification events;
  //   HMAC-SHA256 signature verified before any dispatch.
  'linear-oauth-callback': 'OAuth2 redirect — state nonce CSRF + Linear token exchange',
  'webhooks-linear': 'Linear HMAC-SHA256 webhook signature verified in handler',
  'webhooks-linear-agent': 'Linear HMAC-SHA256 agent webhook signature verified in handler',
  // cursor-webhook: Cursor Cloud Agents v0 statusChange receiver. Cursor
  //   cannot send a Supabase JWT; the handler verifies X-Webhook-Signature
  //   (HMAC-SHA256 over the raw body with the per-project derived secret)
  //   constant-time before reading anything from the payload.
  'cursor-webhook': 'Cursor v0 webhook HMAC (X-Webhook-Signature) verified in handler',
  // webhooks-cloudwatch: Amazon SNS HTTPS deliveries (ADR 0061). SNS cannot
  //   send a Supabase JWT; _shared/sns-verify.ts checks the bound TopicArn,
  //   pins SigningCertURL to sns.<region>.amazonaws.com and verifies the
  //   SignatureVersion 1/2 RSA signature before anything is read or fetched.
  'webhooks-cloudwatch': 'Amazon SNS message signature (bound topic, pinned cert host) verified in handler',
  // Deliberately unauthenticated liveness/readiness surface. It returns only
  // process/DB health and a version, never tenant data.
  healthz: 'Public liveness probe — exposes only status, DB health, and version',
  // MCP Streamable HTTP transport — public by design (external orchestrators
  // like Cursor remote MCP / Claude Agent SDK / OpenAI Agents SDK must
  // connect). The transport itself authenticates with the same dual JWT /
  // X-Mushi-Api-Key surface as `api`, validated per tool call rather than
  // at the transport boundary.
  mcp: 'Per-tool JWT / X-Mushi-Api-Key auth — see MCP transport docstring',
}

/**
 * Internal functions that accept exactly one more credential besides the
 * service-role bearer: a cryptographically verified token, never a header
 * flag. They still import requireServiceRoleAuth and hand it to a combined
 * gate whose 401 is returned unconditionally. Each entry is the exact gate
 * the source must contain.
 */
const SECOND_CREDENTIAL_BY_DESIGN: Record<string, { why: string; gate: RegExp }> = {
  // release.yml's catalog-sync job holds no Supabase key; it sends a GitHub
  // Actions OIDC token pinned to release.yml on master in this repo by
  // numeric repository/owner id, audience and event (_shared/github-oidc.ts).
  'sdk-versions-cron': {
    why: 'GitHub Actions OIDC token verified (RS256 + pinned claims) in _shared/github-oidc.ts',
    gate: /authorizeServiceRoleOrGithubOidc\(\s*c\.req\.raw,\s*\{\s*serviceRoleCheck:\s*requireServiceRoleAuth,?\s*\}\s*\)\s*\n\s*if \(!auth\.ok\) \{[\s\S]{0,200}?return auth\.response\s*\}/,
  },
  // e2e-realworld.yml's robot-pages job brings the text of pages only a browser can read (ADR 0175).
  // Its token leaves for that entry at once: no scheduled and no manual run is within its reach.
  'qa-story-runner': {
    why: 'GitHub Actions OIDC token verified (RS256 + pinned claims) in _shared/github-oidc.ts, for browser-pages.ts only',
    gate: /authorizeServiceRoleOrGithubOidc\(req, \{ serviceRoleCheck: requireServiceRoleAuth, policy: ROBOT_PAGES_OIDC_POLICY \}\)\s*\n\s*if \(!auth\.ok\) return auth\.response\s*\n\s*const db = getServiceClient\(\)\s*\n(?:\s*\/\/[^\n]*\n)*\s*if \(auth\.via === 'github_oidc'\) return await answerBrowserPages\(/,
  },
}

function listFunctionDirs(): string[] {
  return readdirSync(functionsRoot)
    .filter((name) => {
      if (name.startsWith('_')) return false
      const full = join(functionsRoot, name)
      if (!statSync(full).isDirectory()) return false
      const indexTs = join(full, 'index.ts')
      try {
        statSync(indexTs)
        return true
      } catch {
        return false
      }
    })
    .sort()
}

function readIndex(fn: string): string {
  return readFileSync(join(functionsRoot, fn, 'index.ts'), 'utf-8')
}

/** `[functions.<name>] verify_jwt = …` from supabase/config.toml. */
function verifyJwtByFunction(): Map<string, boolean> {
  const toml = readFileSync(resolve(functionsRoot, '../config.toml'), 'utf-8')
  const out = new Map<string, boolean>()
  for (const [, name, value] of toml.matchAll(/^\[functions\.([a-z0-9-]+)\]\s*\n\s*verify_jwt\s*=\s*(true|false)/gm)) {
    out.set(name, value === 'true')
  }
  return out
}

describe('internal-auth contract', () => {
  const fns = listFunctionDirs()

  it('finds at least a dozen functions (sanity check the scanner)', () => {
    expect(fns.length).toBeGreaterThan(10)
  })

  for (const fn of fns) {
    const isAllowlisted = Object.prototype.hasOwnProperty.call(PUBLIC_BY_DESIGN, fn)

    if (isAllowlisted) {
      it(`${fn} is allow-listed as public by design`, () => {
        // Allow-list is a conscious choice, not a skip; assert the source
        // is still readable so removals fail loud instead of silently
        // disabling the check.
        const source = readIndex(fn)
        expect(source.length).toBeGreaterThan(0)
      })
      continue
    }

    it(`${fn} gates entry with requireServiceRoleAuth`, () => {
      const source = readIndex(fn)

      // Import must exist — this catches copy-paste of a new cron function
      // that forgets the helper entirely.
      expect(
        source,
        `expected ${fn}/index.ts to import requireServiceRoleAuth from ../_shared/auth`,
      ).toMatch(/requireServiceRoleAuth[^\n]*from\s+['"]\.\.\/\_shared\/auth\.ts['"]/)

      // Helper must be *called* before doing work. We look for the usage
      // pattern `requireServiceRoleAuth(` anywhere after the import or, for a
      // documented second-credential function, its exact combined gate.
      const secondCredential = SECOND_CREDENTIAL_BY_DESIGN[fn]
      expect(
        source,
        secondCredential
          ? `expected ${fn}/index.ts to gate with the combined call (${secondCredential.why}) and return its 401`
          : `expected ${fn}/index.ts to call requireServiceRoleAuth(req) before handler work`,
      ).toMatch(secondCredential ? secondCredential.gate : /requireServiceRoleAuth\s*\(/)

      // Hand-rolled `authorized()` that only accepts SUPABASE_SERVICE_ROLE_KEY
      // is banned — it rejects pg_cron callers that must use
      // MUSHI_INTERNAL_CALLER_SECRET.
      expect(
        source,
        `${fn}/index.ts uses a hand-rolled auth check; replace with requireServiceRoleAuth`,
      ).not.toMatch(/function\s+authorized\s*\(\s*req\s*:\s*Request\s*\)\s*:\s*boolean/)

      // Calling the helper is not enough: its 401 must be returned
      // unconditionally. Until 2026-09-21 eight functions did
      // `if (authErr && req.headers.get('x-mushi-admin') !== '1') return authErr`,
      // so anyone holding the public anon key could skip auth by sending one
      // header, and this test still passed because the helper was called.
      for (const [, name] of source.matchAll(/const\s+(\w+)\s*=\s*requireServiceRoleAuth\s*\(/g)) {
        expect(
          source,
          `${fn}/index.ts lets a condition waive requireServiceRoleAuth (\`${name} && …\`); return ${name} unconditionally`,
        ).not.toMatch(new RegExp(`\\b${name}\\s*&&|&&\\s*${name}\\b`))
      }

      // No request header may carry trust into an internal function. The same
      // day's audit found two more bypass shapes the rule above cannot see:
      // `if (authErr && req.headers.get('x-mushi-trigger') !== 'manual')` and
      // `if (!isManual) { requireServiceRoleAuth(...) }` keyed on that header.
      // Any header a caller sets, an attacker sets too; the Authorization
      // bearer checked by requireServiceRoleAuth is the only credential.
      expect(
        source,
        `${fn}/index.ts reads an x-mushi-* request header; internal functions must authenticate with requireServiceRoleAuth alone`,
      ).not.toMatch(/headers\.get\(\s*['"`]x-mushi-/i)
    })

    // pg_cron and the api call internal functions with the internal caller
    // token, which is not a JWT. With the platform default verify_jwt = true
    // the gateway 401s before requireServiceRoleAuth runs, and pg_cron still
    // records 'succeeded' because net.http_post only enqueues. Until
    // 2026-09-22 thirteen functions were deployed that way, including three
    // cron jobs that never once reached their handler.
    it(`${fn} is pinned to verify_jwt = false in config.toml`, () => {
      expect(
        verifyJwtByFunction().get(fn),
        `add [functions.${fn}] verify_jwt = false to packages/server/supabase/config.toml (auth is requireServiceRoleAuth inside the handler)`,
      ).toBe(false)
    })
  }
})

describe('adminOrApiKey response contract', () => {
  it('returns the JWT middleware response for missing or invalid credentials', () => {
    expect(sharedAuthSource).toMatch(
      /\/\/ Fall through to JWT[\s\S]{0,120}return await jwtAuth\(c, next\)/,
    )
  })
})
