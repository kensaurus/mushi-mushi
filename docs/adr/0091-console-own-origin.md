# 0091. The console runs on its own origin, mushi.kensaur.us

Status: Accepted 2026-12-02 by team-lead (Claude), security release track S5.
Date: 2026-12-02

Related: ADR [0083](0083-proof-for-every-agent-kind.md) (proof before merge).
Code: `apps/admin/legacy-origin/` (the old address), `scripts/cloudfront-mushi-console-router.js`
and `scripts/cloudfront-mushi-console-headers.js` (the new origin's edge),
`scripts/aws-setup-console-origin.mjs` (infra, plan by default),
`scripts/supabase-auth-console-origin.mjs` (auth redirect list, plan by default),
`packages/server/supabase/functions/api/cors-origins.ts` (API origins),
`_shared/console-page-url.ts` (links the server builds),
`_shared/docs-sync-token.ts` (what the docs site gets). Tests:
`apps/admin/src/lib/legacyOrigin.test.ts`, `apps/admin/src/pages/DocsBridgePage.test.tsx`,
`api/cors-origins.test.ts` (deno), `packages/server/src/__tests__/console-page-url.test.ts`,
`packages/server/src/__tests__/docs-sync-token.test.ts`,
`scripts/cloudfront-functions.test.mjs`, `scripts/aws-setup-console-origin.test.mjs`,
`scripts/supabase-auth-console-origin.test.mjs`,
`packages/cli/src/console-url.test.ts`.

## Context

The hosted console was served at `https://kensaur.us/mushi-mushi/admin/`. That
origin also serves the docs, the marketing pages and other apps. Browsers scope
`localStorage`, service workers and Cache Storage to the origin, so every page
on `https://kensaur.us` shared the storage where the console keeps its Supabase
session (`sb-<ref>-auth-token`) and saved accounts (`mushi:accounts`). The
console's safety depended on every script on every page of that origin.

The API's console routes allowed `https://kensaur.us` and, in production, a set
of `http://localhost` dev ports. The docs sign-in relay (`/docs-bridge`) handed
the console's own access token to the docs site.

## Decision

1. **The console has its own origin, `https://mushi.kensaur.us`.** Nothing else
   is ever served there: no docs, no marketing page, no other app, no
   user-supplied HTML. The build uses `VITE_BASE_PATH=/`; self-hosters may still
   serve it under a sub-path.
2. **Its own CloudFront distribution**, not a behaviour on the shared kensaur.us
   one: bucket `kensaur.us-mushi-mushi` under `console/` through the existing
   OAC, the issued `*.kensaur.us` certificate, a viewer-request function for SPA
   routes and the canonical host (never CustomErrorResponses), and a
   viewer-response function for the headers: CSP with `script-src 'self'`,
   `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'none'`;
   X-Frame-Options DENY, HSTS, nosniff, Referrer-Policy, Permissions-Policy,
   Origin-Agent-Cluster, CORP same-site. No COOP: `/docs-bridge` must keep its
   opener, and the response function cannot tell that route apart.
   `scripts/aws-setup-console-origin.mjs` creates and checks all of it; it plans
   by default and changes AWS only with `--apply`.
3. **The old address clears and forwards.** `deploy-admin.yml` replaces
   `index.html`, `sw.js` and `legacy-redirect.js` under the old prefix only
   after the new origin serves the same build. The page removes the console's
   own keys from the shared origin (an explicit list plus
   `sb-<console project ref>-auth-token*`; other apps' keys and the SDK's keys
   stay), retires the old service worker and its caches, and forwards to the
   same path and query on the new origin. It never forwards a URL fragment that
   carries tokens, nor a PKCE `code` whose verifier stayed behind; those people
   sign in again. Old hashed assets and icons stay, so open tabs keep working
   until they are forwarded. The old path's CSP also drops inline script
   (`script-src 'self'`): neither the console build nor the forwarding page has
   an inline script or event handler, and `scripts/cloudfront-functions.test.mjs`
   fails if one is added. The docs site (a Next.js static export whose page
   data is inline script that differs per page) gets a per-page
   `<meta http-equiv="Content-Security-Policy">` from
   `scripts/docs-csp-hashes.mjs` in the docs build: `script-src 'self'` plus
   the sha256 of each inline script on that page. Its CloudFront header keeps
   `'unsafe-inline'`, but browsers enforce both policies, so only the build's
   own inline scripts run. The build fails if a page ships an inline script
   without its hash, an inline event handler or a `javascript:` URL.
4. **Cookies are site-wide, not origin-wide.** `mushi.kensaur.us` and
   `kensaur.us` are the same site, so a cookie with `Domain=kensaur.us` would be
   shared again. The console keeps its sign-in in its origin's storage. It sets
   one cookie, `mushi_signed_in=1` (`Domain=kensaur.us`, `Path=/mushi-mushi`,
   `SameSite=Lax`, `Secure`, sliding 30 days), a display hint so the landing
   shows "Open console" (`apps/admin/src/lib/signedInHint.ts`). It is never used
   for auth. Any kensaur.us app can set or clear it, so readers accept only the
   exact value `1` and read nothing else from it. No token, user id or session
   data may ever go in a `Domain=kensaur.us` cookie.
5. **The API trusts only the console origin for console routes.** Defaults:
   `https://mushi.kensaur.us`. `https://kensaur.us` is no longer trusted there.
   Localhost dev origins need `MUSHI_ALLOW_LOCALHOST_ORIGINS=1`, which no
   production project sets. Extra origins come from
   `MUSHI_ADMIN_ORIGIN_ALLOWLIST` / `MUSHI_DOCS_ORIGIN_ALLOWLIST`; `*` is
   ignored. The docs site (`https://kensaur.us`) is allowed only on
   `/v1/admin/migrations/*`.
6. **The docs site gets a docs token, not the console session.** After Allow,
   the bridge asks `POST /v1/admin/migrations/docs-token` for an HMAC token
   (`mdt_…`, one hour, `aud=mushi-docs-migrations`, signed with
   `MUSHI_DOCS_SYNC_SECRET` or a key derived from the service-role key). Only the
   migration-progress routes accept it; every other route refuses it.
7. **Links follow one source.** `console-page-url.ts` defaults to the new origin
   and reads a stale `https://kensaur.us/mushi-mushi/admin` setting as the new
   origin; the CLI does the same for a saved `consoleUrl`. Brand, CLI, MCP,
   SDKs, docs and emails link `https://mushi.kensaur.us`.
8. **Passkeys.** Supabase passkeys are off today. If they are turned on, the
   WebAuthn RP ID is `mushi.kensaur.us`, never `kensaur.us`, which any
   `*.kensaur.us` page could also use.

## Consequences

- People signed in at the old address sign in once on the new origin. Saved
  accounts do not move across origins by design.
- Release order: infra and DNS (`scripts/aws-setup-console-origin.mjs --apply`);
  add `https://mushi.kensaur.us/**` to the auth redirect list
  (`scripts/supabase-auth-console-origin.mjs --apply`, Management API
  `PATCH /v1/projects/{ref}/config/auth`); deploy the console (the old address
  changes only once the new one is live); deploy the API with the new CORS
  defaults; then set `site_url` and drop the old redirect entries
  (`scripts/supabase-auth-console-origin.mjs --finalize`) and update
  `ADMIN_BASE_URL` and the other console URL secrets. Both scripts plan by
  default and change nothing without a flag. localhost entries in the hosted
  project's redirect list are left as they are: removing them is an owner
  call, because it stops local console development against that project. Until then, server links that use `ADMIN_BASE_URL`
  directly take one extra hop through the old address.
- The shared kensaur.us distribution (owned by `kensaurus/kensaur.us`
  `infra/edge/`) needs no change: its router keeps sending
  `/mushi-mushi/admin/*` to the old `index.html`, which is now the forwarding
  page.
- A self-hosted console on another origin must be listed in
  `MUSHI_ADMIN_ORIGIN_ALLOWLIST`, as before.
