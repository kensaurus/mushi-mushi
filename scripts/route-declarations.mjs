/**
 * Hand declarations for the route manifest (scripts/lib/route-manifest.mjs): what the code
 * cannot say for itself. Keyed by `METHOD /path` as the manifest lists it.
 *
 *   auth       'public' | 'apiKey' | 'jwt' | 'adminOrApiKey' | 'service'. Only where no
 *              middleware names it: a route with no auth middleware is refused by the build
 *              until it is declared here.
 *   ownership  how the route keeps a caller to what is theirs, where the code shows no shared
 *              check: 'none' (nothing tenant-owned is read or changed), 'account' (only the
 *              caller's own rows), 'token' (a one-time or signed secret names the row),
 *              'signature' (a provider's signature over the request), 'key' (the API key's
 *              own project or host), 'operator' (the Mushi Mushi operator only), 'delegated'
 *              (it runs other routes with the caller's own credentials; they check).
 *   reason     one sentence: what the route is and why that is enough. Required.
 *
 * A declaration for a route that no longer exists fails the build too.
 */

const PUBLIC_DOC = (what) => ({ auth: 'public', ownership: 'none', reason: `${what}; the same document for every caller, no tenant data` })
const SIGNED = (provider, how) => ({ auth: 'public', ownership: 'signature', reason: `${provider} calls it; ${how} before anything is read or written` })

export const DECLARATIONS = {
  // ── Discovery and health: public documents, no tenant data ─────────────────────────────
  'GET /health': PUBLIC_DOC('Liveness probe'),
  'GET /v1/health': PUBLIC_DOC('Liveness probe (versioned alias)'),
  'GET /health/ready': PUBLIC_DOC('Readiness probe: whether the database answers'),
  'GET /.well-known/agent-card.json': PUBLIC_DOC('A2A agent card'),
  'GET /.well-known/agent-card': PUBLIC_DOC('A2A agent card (0.3 alias)'),
  'GET /v1/agent-card': PUBLIC_DOC('A2A agent card (alias for proxies that strip dotfiles)'),
  'GET /.well-known/mcp/server-card.json': PUBLIC_DOC('MCP server card'),
  'GET /v1/admin/auth/manifest': PUBLIC_DOC('How an agent signs in (RFC 8414-style metadata)'),
  'GET /openapi.json': PUBLIC_DOC('The public OpenAPI contract'),
  'GET /v1/openapi.json': PUBLIC_DOC('The public OpenAPI contract (versioned alias)'),
  'GET /v1/schemas': PUBLIC_DOC('Index of the published JSON Schemas'),
  'GET /v1/schemas/:name': PUBLIC_DOC('One published JSON Schema'),
  'GET /v1/sdk/latest-version': PUBLIC_DOC('Latest published SDK versions (npm catalog)'),
  'GET /v1/push/vapid-public-key': PUBLIC_DOC("The server's public Web Push (VAPID) key"),
  'GET /v1/region/resolve': {
    auth: 'public',
    ownership: 'none',
    reason: 'Which region serves a project id: a region name and its public endpoint, nothing of the project itself',
  },
  'GET /v1/marketplace/plugins': PUBLIC_DOC('The plugin marketplace catalog'),
  'GET /v1/public/scoreboard': PUBLIC_DOC('Public scoreboard of aggregate counts (public_scoreboard rpc)'),
  'GET /v1/public/tester-leaderboard': PUBLIC_DOC('Public tester leaderboard (the tester_leaderboard_30d_public view: handles and points)'),
  'GET /v1/public/marketplace/apps': PUBLIC_DOC("Apps whose owners published them to the testers' marketplace (visibility = public)"),
  'GET /v1/public/marketplace/apps/:slug': PUBLIC_DOC('One published marketplace app (visibility = public)'),
  'GET /v1/public/marketplace/leaderboard': PUBLIC_DOC('Public marketplace leaderboard view'),
  'GET /v1/public/roadmap/:projectSlug': {
    auth: 'public',
    ownership: 'none',
    reason: 'The roadmap of a marketplace app its owner published (visibility public): feature ideas and vote counts, no reporter identities; any other slug is a 404',
  },
  'POST /v1/public/roadmap/:projectSlug/:id/vote': {
    auth: 'public',
    ownership: 'none',
    reason: 'An anonymous vote on a published app\'s roadmap, one per visitor hash; the request must belong to that app\'s project',
  },
  'GET /v1/public/diagrams/:owner/:repo': {
    auth: 'public',
    ownership: 'none',
    reason: 'A codebase diagram its owner published; per-IP rate limited',
  },
  'GET /v1/tester/wallet/catalog': {
    auth: 'jwt',
    ownership: 'none',
    reason: 'The fixed redemption catalog (REDEMPTION_CATALOG); the same for every signed-in tester',
  },

  // ── Signed callbacks from providers ─────────────────────────────────────────────────────
  'POST /v1/webhooks/github': SIGNED('GitHub', 'the X-Hub-Signature-256 HMAC is verified'),
  'POST /v1/webhooks/sentry': SIGNED('Sentry', 'the Sentry-Hook-Signature is verified (sentry-webhook-verify.ts)'),
  'POST /v1/webhooks/sentry/seer': SIGNED('Sentry Seer', 'the Sentry-Hook-Signature is verified (sentry-webhook-verify.ts)'),
  'POST /v1/webhooks/slack/events': SIGNED('Slack', 'the Slack v0 HMAC over the raw body is verified (slack-verify.ts)'),
  'POST /v1/webhooks/slack/commands': SIGNED('Slack', 'the Slack v0 HMAC over the raw body is verified (slack-verify.ts)'),
  'POST /v1/ops/slack/commands': SIGNED('Slack', "the raw body is verified with the signing secret of the team it names (ops.ts verifyFromTeam)"),
  'POST /v1/ops/slack/interactions': SIGNED('Slack', "the raw body is verified with the signing secret of the team it names (ops.ts verifyFromTeam)"),
  'POST /v1/webhooks/tremendous': SIGNED('Tremendous', 'the Tremendous-Signature HMAC is verified; no secret configured means refused'),
  'POST /v1/webhooks/fine-tuning/openai': SIGNED('OpenAI', 'the shared secret header is compared in constant time; no secret configured means refused'),
  'POST /v1/content-quality/callback': SIGNED('A project\'s content-regeneration hook', "the callback HMAC is verified with that project's own webhook secret; no secret means refused"),
  'GET /v1/webhooks/slack/oauth-callback': {
    auth: 'public',
    ownership: 'token',
    reason: "Slack's OAuth redirect; the HMAC-signed state names the project, so a forged state binds nothing",
  },
  'GET /v1/webhooks/github/app-authorize': {
    auth: 'public',
    ownership: 'token',
    reason: "GitHub's App authorization redirect; the signed connect state (openConnectState) names the project",
  },
  'GET /v1/webhooks/github/app-installation': {
    auth: 'public',
    ownership: 'token',
    reason: "GitHub's App installation redirect; the signed connect state (openConnectState) names the project",
  },
  'GET /v1/design-assets/:projectId': {
    auth: 'public',
    ownership: 'token',
    reason: 'A design asset by a signed, expiring URL (verifyAssetSignature over project, path and expiry); the path must be listed in that project',
  },

  // ── One-time links and tokens ───────────────────────────────────────────────────────────
  'GET /v1/public/email/unsubscribe': { auth: 'public', ownership: 'token', reason: 'Email unsubscribe link; the HMAC-signed token names the account' },
  'POST /v1/public/email/unsubscribe': { auth: 'public', ownership: 'token', reason: 'RFC 8058 one-click unsubscribe; the HMAC-signed token names the account' },
  'GET /v1/public/reporter/email/verify': { auth: 'public', ownership: 'none', reason: "Redirects a browser to the console's verify page with the token; reads nothing" },
  'GET /v1/public/reporter/email/unsubscribe': { auth: 'public', ownership: 'none', reason: "Redirects a browser to the console's unsubscribe page with the token; reads nothing" },
  'POST /v1/public/reporter/email/verify': { auth: 'public', ownership: 'token', reason: "Confirms a reporter's email; the one-time token names the row" },
  'POST /v1/public/reporter/email/unsubscribe': { auth: 'public', ownership: 'token', reason: "Stops a reporter's emails; the one-time token names the row" },
  'GET /v1/invitations/preview': {
    auth: 'public',
    ownership: 'token',
    reason: 'What a team invitation is for; the unguessable invitation token names it, unknown tokens get one uniform 404',
  },
  'POST /v1/sdk/erase-subject': {
    auth: 'public',
    ownership: 'token',
    reason: "A host backend erases one user's data; an HS256 erase token signed with that project's identity secret names project and user",
  },
  'POST /v1/sdk/export-subject': {
    auth: 'public',
    ownership: 'token',
    reason: "A host backend exports one user's data; an HS256 export token signed with that project's identity secret names project and user",
  },

  // ── Sign-in flows (the caller has no session yet) ───────────────────────────────────────
  'POST /v1/admin/auth/token': {
    auth: 'public',
    ownership: 'token',
    reason: 'Exchanges a refresh token for a session (A2A token endpoint); per-IP rate limited',
  },
  'POST /v1/cli/auth/device/start': {
    auth: 'public',
    ownership: 'none',
    reason: 'Starts a CLI device sign-in: mints a device code and user code; per-IP rate limited',
  },
  'POST /v1/cli/auth/device/token': {
    auth: 'public',
    ownership: 'token',
    reason: 'The CLI polls with its 128-bit device code; only an approved code returns its token; per-IP rate limited',
  },
  'POST /v1/cli/funnel': {
    auth: 'apiKey',
    authVia: 'the API key in the request, looked up by hash in the handler (as apiKeyAuth)',
    ownership: 'key',
    reason: "Records a CLI setup step against the key's own project",
  },
  'POST /v1/mcp-oauth/register': {
    auth: 'public',
    ownership: 'none',
    reason: 'OAuth dynamic client registration for MCP clients (RFC 7591); per-IP rate limited',
  },
  'GET /v1/mcp-oauth/authorize': {
    auth: 'public',
    ownership: 'none',
    reason: "The OAuth authorization step: checks the client and its redirect URI, then hands over to the console's consent page, where the person signs in; per-IP rate limited",
  },
  'POST /v1/mcp-oauth/token': {
    auth: 'public',
    ownership: 'token',
    reason: 'OAuth token endpoint; a one-time authorization code with PKCE, or a refresh token, names the grant; rate limited',
  },
  'POST /v1/tester/magic-link': {
    auth: 'public',
    ownership: 'none',
    reason: 'Answers that email sign-in is not available (410)',
  },

  // ── Public tools with their own limits ──────────────────────────────────────────────────
  'POST /v1/public/production-check': {
    auth: 'public',
    ownership: 'none',
    reason: 'The free production check of a public URL; limited per visitor hash; reads no tenant data',
  },
  'GET /v1/public/production-check': {
    auth: 'public',
    ownership: 'none',
    reason: 'Whether the free production check can run right now: one yes or no, no tenant data',
  },
  'GET /v1/public/production-check/:id': {
    auth: 'public',
    ownership: 'token',
    reason: 'One production check by its random UUID; named fields only (no email, IP hash or source)',
  },

  // ── Signed-in routes that read or change only the caller's own things ───────────────────
  'GET /v1/admin/support/info': { ownership: 'none', reason: 'The support address and whether operator alerts are configured; no tenant data' },
  'POST /v1/admin/ask-mushi/feedback': { ownership: 'none', reason: 'Scores a Langfuse trace helpful or not; writes no tenant row' },
  'POST /v1/cli/auth/device/approve': { ownership: 'account', reason: "The signed-in person approves a pending CLI sign-in by its user code; the token minted is their own" },
  'POST /v1/cli/auth/device/reject': { ownership: 'account', reason: 'The signed-in person rejects a pending CLI sign-in by its user code' },
  'GET /v1/cli/auth/device/status': { ownership: 'none', reason: "A pending CLI sign-in's status by user code: status and times only" },
  'GET /v1/admin/console-knowledge/status': { ownership: 'none', reason: "Size and age of the console's own help corpus; the same for everyone" },
  'GET /v1/admin/health/cron': {
    ownership: 'operator',
    reason: "Scheduled jobs' health; run rows and messages go to the operator only (isOperatorUser), others get per-job status",
  },
  'GET /v1/admin/growth/funnel': { ownership: 'operator', reason: 'Operator-only company funnel (requireOperator)' },
  'GET /v1/admin/kensaurus/ops': { ownership: 'operator', reason: 'Operator-only ops dashboard (deps.requireOperator)' },
  'GET /v1/admin/kensaurus/revenue': { ownership: 'operator', reason: 'Operator-only payments and revenue (deps.requireOperator)' },
  'POST /v1/admin/kensaurus/ops': { ownership: 'operator', reason: 'Operator-only ops change (deps.requireOperator)' },
  'GET /v1/admin/growth/daily': {
    ownership: 'operator',
    reason: 'The company growth scorecard; refused to project-bound keys and to keys or requests that name a project',
  },
  'DELETE /v1/admin/migrations/progress/:guide_slug': {
    ownership: 'account',
    reason: "Deletes the caller's own migration-guide progress (user_id = the caller), optionally for one project id",
  },
  'GET /v1/admin/workspace/shell': {
    ownership: 'delegated',
    reason: "Runs up to 10 allow-listed console reads in-process with the caller's own headers; each read's route makes its own checks",
  },
  'GET /v1/admin/workspace/nav-meta': {
    ownership: 'delegated',
    reason: "Runs the sidebar's stats routes in-process with the caller's own headers; each route makes its own checks",
  },
  'POST /v1/internal/setting-guard': {
    ownership: 'account',
    reason: "Claims a fresh proof of the caller's own sign-in before a setting is loosened; reads and writes nothing of the app, and the function that saves the setting checks access",
  },
  'POST /v1/org': { ownership: 'account', reason: 'Creates a new team owned by the caller' },
  'POST /v1/admin/migrations/docs-token': {
    ownership: 'account',
    reason: "Mints the caller's own short-lived docs-sync token (console session only); it opens only the caller's progress routes",
  },
  'GET /v1/admin/me/person-proof': { ownership: 'account', reason: "The caller's own passkeys and authenticator apps" },
  'POST /v1/admin/me/person-proof/batch': { ownership: 'account', reason: "Claims a proof for the caller's own session (claimPersonProof)" },
  'POST /v1/admin/me/person-proof/confirm': { ownership: 'account', reason: "Confirms one of the caller's own factors by its emailed token" },
  'POST /v1/marketplace/submissions': { ownership: 'account', reason: 'Submits a plugin to the marketplace review queue as the caller' },
  'POST /v1/push/subscriptions': { ownership: 'account', reason: "Saves a push subscription under the caller's own user id" },
  'GET /v1/push/settings': { ownership: 'account', reason: "The caller's own notice settings, by user id" },
  'PUT /v1/push/settings': { ownership: 'account', reason: "Changes the caller's own notice settings, by user id" },
  'GET /v1/admin/slack/link': { ownership: 'token', reason: 'Preview of a Slack account link by its one-time token' },
  'GET /v1/admin/slack/links': { ownership: 'account', reason: "The caller's own Slack account links (listSlackLinks by user id)" },
  'POST /v1/tester/enroll': { ownership: 'account', reason: "Enrolls the caller as a tester (their own tester row)" },
  'POST /v1/worker/revoke': { ownership: 'key', reason: "A worker revokes its own key and the host bound to it (c.get('apiKeyId'))" },
}

/**
 * Checks a route file receives through its deps from another file, so the file itself never
 * names the shared check. `names` count as an ownership check in that file only.
 */
export const INJECTED_CHECKS = {
  'work-collapse.ts': { names: ['access'], reason: 'work.ts registers it with its deps: access = callerCanAccessProject' },
  'work-status.ts': { names: ['access'], reason: 'work.ts registers it with its deps: access = callerCanAccessProject' },
}
