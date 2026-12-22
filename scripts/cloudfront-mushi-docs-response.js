/**
 * FILE: cloudfront-mushi-docs-response.js
 * PURPOSE: CloudFront Function (viewer-response) for the docs site at
 *          /mushi-mushi/docs/*. Adds security headers, tags the `.txt`
 *          RSC payloads noindex, and gives each llm-md Markdown twin a
 *          canonical Link header pointing at its HTML page.
 *
 * WHAT THIS FUNCTION CANNOT DO: CloudFront never invokes viewer-response
 * functions when the origin answers 400 or higher
 * (https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/edge-function-restrictions-all.html#function-restrictions-status-codes).
 * An earlier version synthesized an editorial 404 body here; it never ran,
 * and missing pages kept serving the S3 website endpoint's NoSuchKey page
 * with no security headers. Missing pages are handled at the origin and the
 * cache behavior instead, by scripts/aws-configure-docs-errors.mjs:
 *   - the bucket's website ErrorDocument is the export's own 404.html;
 *   - a response headers policy (which CloudFront applies to every status)
 *     carries the headers from buildSecurityHeaders() below, read from this
 *     file so the two cannot drift.
 * deploy-docs.yml smoke-checks both after every deploy.
 *
 * ASSOCIATIONS:
 * - Attached to the `/mushi-mushi/docs/*` cache behavior (S3 origin) on
 *   viewer-response. Republished by deploy-docs.yml on every docs deploy.
 */

function buildSecurityHeaders() {
  return {
    'x-content-type-options': { value: 'nosniff' },
    'x-frame-options': { value: 'SAMEORIGIN' },
    'referrer-policy': { value: 'strict-origin-when-cross-origin' },
    'permissions-policy': { value: 'camera=(), microphone=(), geolocation=()' },
    'strict-transport-security': { value: 'max-age=63072000; includeSubDomains; preload' },
    'content-security-policy': {
      // img-src carries the sibling-app icons rendered by the
      // "More apps from the same maker" footer (packages/marketing-ui). Those icons are
      // hosted on each app's own origin, so without them the footer showed
      // four broken-image placeholders (Cooler Heads, Solo Boss, Tsumagoi,
      // kenji skills) while the kensaur.us-hosted ones rendered fine.
      // `*.kensaur.us` is a wildcard so a new sibling subdomain does not have
      // to come back here; github.com AND avatars.githubusercontent.com are
      // both listed because github.com/<org>.png redirects to the avatars
      // host and CSP checks every URL in the redirect chain.
      //
      // 'wasm-unsafe-eval' lets the Pagefind search index (a WebAssembly
      // module from /_pagefind/) compile. Without it every search sat on
      // "Loading..." forever. It allows WebAssembly compilation only, not
      // eval() of JavaScript.
      //
      // 'unsafe-inline' stays here only because every page carries its own
      // stricter policy: scripts/docs-csp-hashes.mjs (run by the docs build)
      // writes a <meta> script-src 'self' plus the sha256 of each inline
      // script on that page. Browsers enforce both policies, so only those
      // hashed scripts run. One header cannot list them: Next.js page data
      // differs on every page.
      value: "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https://dxptnwrhwsqckaftyymj.supabase.co https://*.kensaur.us https://github.com https://avatars.githubusercontent.com; connect-src 'self' https://*.supabase.co; frame-src 'none'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'"
    },
  };
}

// llm-md twins of noindex pages (see the twin branch in handler).
var NOINDEX_TWINS = {
  'operating': 1,
  'operating/ci-runners': 1,
  'operating/cost-importer': 1,
  'operating/deployment': 1,
  'operating/status': 1,
  'admin/ci': 1,
  'admin/credits': 1,
  'admin/design': 1,
  'admin/experiments': 1,
  'admin/fullstack-audit': 1,
  'admin/health': 1,
  'admin/iterate': 1,
  'admin/judge': 1,
  'admin/prompt-lab': 1,
  'admin/providers': 1,
  'admin/query': 1,
  'admin/queue': 1,
  'admin/research': 1,
  'admin/skill-pipelines': 1,
  'admin/timeline': 1,
  'admin/ux-runs': 1
};

function handler(event) {
  var response = event.response;
  var request = event.request;

  response.headers = response.headers || {};
  var security = buildSecurityHeaders();
  for (var key in security) {
    response.headers[key] = security[key];
  }

  // Tag Nextra's `.txt` mirror files (e.g. /mushi-mushi/docs/admin.txt,
  // /mushi-mushi/docs/quickstart/react.txt) as `noindex, nofollow`. Each
  // `.txt` file is the React Server Component payload Next.js emits next
  // to the `.html` page so client-side navigation can hydrate without a
  // full page fetch. The payload embeds the entire `pageMap` with raw
  // unprefixed routes — `{"name":"fine-tuning","route":"/admin/fine-tuning"}`
  // and so on — because Next.js prepends `basePath` at runtime. Googlebot
  // fetches these `.txt` files (their MIME type is text/plain, they're
  // linked from the HTML for hydration) and parses the embedded route
  // strings as URLs to crawl, ending up at https://kensaur.us/admin/...,
  // https://kensaur.us/v1/reports, https://kensaur.us/quickstart/svelte,
  // etc. — none of which exist. That accounts for the 33 "Not found (404)"
  // entries Google Search Console flagged for kensaur.us on 2026-05-07.
  //
  // X-Robots-Tag is the right lever here (not robots.txt) because:
  //   1. We still WANT the LLM-friendly `.txt` mirrors served — they're
  //      Nextra's "copy as markdown" feature for ChatGPT/Claude users.
  //      robots.txt would also stop AI crawlers from fetching them.
  //   2. X-Robots-Tag works on non-HTML responses where a `<meta robots>`
  //      tag has no effect (per Google's documentation).
  //   3. Already-indexed URLs get dropped on the next recrawl, which
  //      robots.txt alone cannot do (it stops crawling, not indexing).
  // https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag#xrobotstag
  if (/\.txt$/.test(request.uri)) {
    response.headers['x-robots-tag'] = { value: 'noindex, nofollow' };
  }

  // The llm-md twins (/mushi-mushi/docs/llm-md/<path>.md, written by
  // scripts/generate-llms-full.mjs) repeat every page as Markdown. A
  // `Link: <…>; rel="canonical"` header names the HTML page the content
  // belongs to, so search engines fold the twin into it instead of treating
  // it as a duplicate. The URL matches each page's own canonical
  // (app/[[...mdxPath]]/page.tsx): `<path>/index.md` is the slashless folder
  // page, and the landing's twin points at the product root.
  var twin = /^\/mushi-mushi\/docs\/llm-md\/(.+)\.md$/.exec(request.uri);
  if (twin) {
    var path = twin[1].replace(/(^|\/)index$/, '');
    var page = path
      ? 'https://kensaur.us/mushi-mushi/docs/' + path
      : 'https://kensaur.us/mushi-mushi/';
    response.headers['link'] = { value: '<' + page + '>; rel="canonical"' };
    // A page whose front matter sets `robots: { index: false }` (operator-only
    // pages, apps/docs/lib/noindex.ts) is noindex as HTML; its twin must not
    // be the copy that gets indexed instead. A CloudFront Function cannot read
    // front matter, so the paths are listed here; cloudfront-functions.test.mjs
    // compares this list with every page's front matter.
    if (NOINDEX_TWINS[path] === 1) {
      response.headers['x-robots-tag'] = { value: 'noindex, follow' };
    }
  }

  return response;
}

