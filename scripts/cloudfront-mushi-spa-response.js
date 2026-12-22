/**
 * FILE: cloudfront-mushi-spa-response.js
 * PURPOSE: CloudFront Function (viewer-response) that injects security headers
 *          and redirects page-route 403/404 errors to the admin SPA root.
 *
 * OVERVIEW:
 * - Injects security headers (CSP, HSTS, X-Frame-Options, etc.) on every response
 * - On 403/404 for page routes: redirects to /mushi-mushi/admin/ so React Router
 *   renders the appropriate page (or a 404 component)
 * - Static asset 403/404s pass through unchanged
 *
 * ASSOCIATIONS (E246VQ1C9QYZVB; kensaurus/kensaur.us infra/edge owns them):
 * - Viewer-response on the `/mushi-mushi/*`, `/mushi-mushi/assets/*` and
 *   `/mushi-mushi/admin/assets/*` behaviors. `/mushi-mushi/*` serves far more
 *   than the old console: the product landing (`/mushi-mushi/` is rewritten to
 *   the docs export's home page) and the testers site (`/mushi-mushi/testers/`).
 * - The docs behaviors use cloudfront-mushi-docs-response.js instead.
 * - deploy-admin.yml publishes this code.
 *
 * TWO POLICIES:
 * - `/mushi-mushi/admin` and everything under it: script-src 'self' only.
 *   Since ADR 0091 the console runs on https://mushi.kensaur.us (headers from
 *   cloudfront-mushi-console-headers.js); this path serves
 *   apps/admin/legacy-origin/, a page that clears the console's keys on this
 *   shared origin and forwards, plus the old hashed assets open tabs load.
 *   Both load every script from a file (guarded in cloudfront-functions.test.mjs).
 * - Every other path: the docs header policy, byte for byte (PAGE_CSP, compared
 *   with buildSecurityHeaders() in cloudfront-functions.test.mjs). The landing
 *   and testers pages are Next.js static exports whose page data is inline
 *   script, so script-src 'self' alone blocked every script and nothing
 *   hydrated. Each of their pages carries a <meta> policy with the sha256 of
 *   its own inline scripts (scripts/docs-csp-hashes.mjs, run by both builds);
 *   the browser enforces both policies, so only those hashed scripts run.
 * - Viewer-response sees either the viewer's path or the router's rewrite;
 *   the admin prefix test gives the same answer for both.
 */

// `*.kensaur.us` + github.com cover the KENSAURUS sibling-app icons in the
// "More from KENSAURUS" footer, which PublicIntegrationsPage renders via
// <MarketingFooter />. Without them those icons are blocked and render as
// broken images. github.com/<org>.png redirects to the avatars host, so
// both origins must be listed.
//
// `*.gstatic.com`: the integrations page loads brand favicons from
// www.google.com/s2/favicons (allowed) — but that endpoint 301s to
// t{0..3}.gstatic.com and CSP re-checks the redirect target, so every
// integration card icon was blocked (9 console errors per visit).
//
// `*.mzstatic.com`: App Store app icons (projects.icon_url, resolved by
// _shared/app-icon.ts) on Portfolio cards and the project switcher.
// Google Play icons are already covered by *.googleusercontent.com.
var ADMIN_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https://dxptnwrhwsqckaftyymj.supabase.co https://www.google.com https://*.gstatic.com https://*.googleusercontent.com https://avatars.githubusercontent.com https://kensaur.us https://*.kensaur.us https://github.com https://*.mzstatic.com; media-src 'self' blob: https://dxptnwrhwsqckaftyymj.supabase.co; connect-src 'self' https://*.supabase.co wss://*.supabase.co https://kensaur.us https://*.sentry.io https://*.cloud.langfuse.com; frame-src 'none'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'";

// Same string as cloudfront-mushi-docs-response.js buildSecurityHeaders().
var PAGE_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https://dxptnwrhwsqckaftyymj.supabase.co https://*.kensaur.us https://github.com https://avatars.githubusercontent.com; connect-src 'self' https://*.supabase.co; frame-src 'none'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'";

function isAdminPath(uri) {
  return uri === '/mushi-mushi/admin' || uri.indexOf('/mushi-mushi/admin/') === 0;
}

function handler(event) {
  var response = event.response;
  var request = event.request;
  var status = parseInt(response.statusCode);

  response.headers = response.headers || {};
  response.headers['x-content-type-options'] = { value: 'nosniff' };
  response.headers['x-frame-options'] = { value: 'SAMEORIGIN' };
  response.headers['referrer-policy'] = { value: 'strict-origin-when-cross-origin' };
  response.headers['permissions-policy'] = { value: 'camera=(), microphone=(), geolocation=()' };
  response.headers['strict-transport-security'] = {
    value: 'max-age=63072000; includeSubDomains; preload',
  };
  response.headers['content-security-policy'] = {
    value: isAdminPath(request.uri) ? ADMIN_CSP : PAGE_CSP,
  };

  if (status !== 403 && status !== 404) {
    return response;
  }

  // Static assets: pass error through unchanged so browsers handle correctly.
  if (/\.[a-zA-Z0-9]+$/.test(request.uri)) {
    return response;
  }

  // Page routes: redirect to admin SPA root so React Router handles navigation.
  // Avoid redirect loops when the SPA root itself 403/404s.
  var uri = request.uri;
  if (uri === '/mushi-mushi/admin/' || uri === '/mushi-mushi/admin') {
    return response;
  }

  response.statusCode = 302;
  response.statusDescription = 'Found';
  response.headers['location'] = { value: '/mushi-mushi/admin/' };
  response.headers['cache-control'] = { value: 'no-cache' };
  delete response.body;

  return response;
}
