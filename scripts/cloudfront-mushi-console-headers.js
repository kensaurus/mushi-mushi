/**
 * FILE: scripts/cloudfront-mushi-console-headers.js
 * PURPOSE: CloudFront Function (viewer-response) that sets the security
 *          headers of the console's own origin, https://mushi.kensaur.us
 *          (ADR 0091; attached by scripts/aws-setup-console-origin.mjs).
 *
 * - CSP: scripts only from this origin (no inline script, no eval), no
 *   plugins, no framing by anyone (frame-ancestors 'none'), no <base>
 *   rewrite, forms post only here. Styles keep 'unsafe-inline' for React
 *   style attributes. connect/img lists match the console's real calls.
 *   Pictures and clips name our own storage host, never every Supabase
 *   project: anyone can open one.
 * - X-Frame-Options DENY for browsers without frame-ancestors.
 * - No Cross-Origin-Opener-Policy: /docs-bridge is opened as a popup BY the
 *   docs site and must keep its window.opener to answer it, and this
 *   function cannot tell that route apart (the viewer-request function has
 *   already rewritten every route to /index.html).
 * - Origin-Agent-Cluster keeps this origin in its own agent cluster, so no
 *   kensaur.us page can share it through document.domain.
 * - Cross-Origin-Resource-Policy same-site: other origins cannot load the
 *   console's files; sibling kensaur.us apps can still show its icon.
 */

var CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob: https://dxptnwrhwsqckaftyymj.supabase.co https://www.google.com https://*.gstatic.com https://*.googleusercontent.com https://avatars.githubusercontent.com https://kensaur.us https://*.kensaur.us https://github.com https://*.mzstatic.com",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://kensaur.us https://*.sentry.io https://*.cloud.langfuse.com",
  "media-src 'self' blob: https://dxptnwrhwsqckaftyymj.supabase.co",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  'upgrade-insecure-requests',
].join('; ');

function handler(event) {
  var response = event.response;
  var h = response.headers || {};
  h['content-security-policy'] = { value: CSP };
  h['strict-transport-security'] = { value: 'max-age=63072000; includeSubDomains; preload' };
  h['x-content-type-options'] = { value: 'nosniff' };
  h['x-frame-options'] = { value: 'DENY' };
  h['referrer-policy'] = { value: 'strict-origin-when-cross-origin' };
  h['permissions-policy'] = {
    value: 'camera=(), microphone=(self), geolocation=(), payment=(), usb=(), interest-cohort=()',
  };
  h['origin-agent-cluster'] = { value: '?1' };
  h['cross-origin-resource-policy'] = { value: 'same-site' };
  h['x-permitted-cross-domain-policies'] = { value: 'none' };
  response.headers = h;
  return response;
}
