/**
 * FILE: scripts/cloudfront-functions.test.mjs
 * PURPOSE: Unit tests for CloudFront viewer-request routing functions.
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';
import { stripSource, DEFAULT_MAX_BYTES, CF_HARD_LIMIT_BYTES } from './build-cf-function.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Load a CloudFront function's `handler` from disk — via the SAME
 * comment-stripping build (build-cf-function.mjs) that deploy workflows
 * publish, so every behavior test below exercises the deployable artifact,
 * not just the commented source.
 */
function loadHandler(filename) {
  const src = stripSource(readFileSync(join(__dirname, filename), 'utf8'));
  // CloudFront functions are plain scripts with a top-level `handler`.
  // eslint-disable-next-line no-new-func
  return new Function('event', `${src}\nreturn handler(event);`);
}

describe('CloudFront Function size gate', () => {
  // FunctionSizeLimitExceeded broke deploy-admin on 2026-07-03 when the
  // spa-router source crossed 10,240 bytes. Gate the BUILT artifact of every
  // cloudfront-*.js at DEFAULT_MAX_BYTES so growth fails CI, not the deploy.
  const REQUIRED_CLOUDFRONT_SOURCES = [
    'cloudfront-mushi-spa-response.js',
    'cloudfront-mushi-spa-router.js',
    'cloudfront-mushi-console-router.js',
    'cloudfront-mushi-console-headers.js',
  ];
  const files = readdirSync(__dirname).filter(
    (f) => f.startsWith('cloudfront-') && f.endsWith('.js'),
  );
  it('found CloudFront function sources', () => {
    assert.ok(files.length >= 1, `expected >= 1 cloudfront-*.js, found ${files.length}`);
    for (const required of REQUIRED_CLOUDFRONT_SOURCES) {
      assert.ok(files.includes(required), `missing required CloudFront source: ${required}`);
    }
  });
  for (const f of files) {
    it(`${f} builds under ${DEFAULT_MAX_BYTES} bytes`, () => {
      const built = stripSource(readFileSync(join(__dirname, f), 'utf8'));
      const size = Buffer.byteLength(built);
      assert.ok(
        size < DEFAULT_MAX_BYTES,
        `${f}: built artifact is ${size} bytes (gate ${DEFAULT_MAX_BYTES}, hard CloudFront limit ${CF_HARD_LIMIT_BYTES})`,
      );
    });
  }
});

function req(uri, querystring = '', method = 'GET', accept = '') {
  const headers = accept ? { accept: { value: accept } } : {};
  return { request: { uri, querystring, method, headers } };
}

function reqWithQs(uri, params, method = 'GET', accept = '') {
  const querystring = {};
  for (const [k, v] of Object.entries(params)) {
    querystring[k] = { value: v };
  }
  return req(uri, querystring, method, accept);
}

describe('cloudfront-mushi-apex-redirect', () => {
  const apex = loadHandler('cloudfront-mushi-apex-redirect.js');

  it('redirects /quickstart/incident-loop to docs', () => {
    const out = apex(req('/quickstart/incident-loop'));
    assert.equal(out.statusCode, 301);
    assert.equal(out.headers.location.value, '/mushi-mushi/docs/quickstart/incident-loop');
  });

  it('strips trailing slash on docs redirect targets (Nextra slashless)', () => {
    const out = apex(req('/quickstart/incident-loop/'));
    assert.equal(out.headers.location.value, '/mushi-mushi/docs/quickstart/incident-loop');
  });

  it('strips trailing slash on docs root leaks (/admin/ → …/docs/admin)', () => {
    const out = apex(req('/admin/'));
    assert.equal(out.statusCode, 301);
    assert.equal(out.headers.location.value, '/mushi-mushi/docs/admin');
  });

  it('redirects slashless /sdks to docs/sdks', () => {
    const out = apex(req('/sdks'));
    assert.equal(out.headers.location.value, '/mushi-mushi/docs/sdks');
  });

  it('301 www host to apex absolute URL', () => {
    const event = req('/glot-it/');
    event.request.headers = {
      ...event.request.headers,
      host: { value: 'www.kensaur.us' },
    };
    const out = apex(event);
    assert.equal(out.statusCode, 301);
    assert.equal(out.headers.location.value, 'https://kensaur.us/glot-it/');
  });

  it('does not host-redirect when Host is apex', () => {
    const event = req('/admin/');
    event.request.headers = {
      ...event.request.headers,
      host: { value: 'kensaur.us' },
    };
    const out = apex(event);
    assert.equal(out.headers.location.value, '/mushi-mushi/docs/admin');
  });

  it('preserves query string on docs redirect', () => {
    const out = apex(reqWithQs('/quickstart/mcp', { utm_source: 'test' }));
    assert.equal(out.headers.location.value, '/mushi-mushi/docs/quickstart/mcp?utm_source=test');
  });

  it('omits empty CloudFront querystring object', () => {
    const out = apex(req('/quickstart/mcp', {}));
    assert.equal(out.headers.location.value, '/mushi-mushi/docs/quickstart/mcp');
  });

  it('redirects /reports/uuid to admin (regression)', () => {
    const out = apex(req('/reports/a8054224-5d19-45e3-8c2b-1ad79182f761'));
    assert.equal(
      out.headers.location.value,
      '/mushi-mushi/admin/reports/a8054224-5d19-45e3-8c2b-1ad79182f761',
    );
  });

  it('redirects exact /integrations to admin (regression)', () => {
    const out = apex(req('/integrations'));
    assert.equal(out.headers.location.value, '/mushi-mushi/admin/integrations');
  });

  it('redirects /integrations/cursor to docs', () => {
    const out = apex(req('/integrations/cursor'));
    assert.equal(out.headers.location.value, '/mushi-mushi/docs/integrations/cursor');
  });

  it('redirects /use-cases and its child pages to docs (regression, #373)', () => {
    assert.equal(apex(req('/use-cases')).headers.location.value, '/mushi-mushi/docs/use-cases');
    assert.equal(
      apex(req('/use-cases/ai-code-bug-fixing')).headers.location.value,
      '/mushi-mushi/docs/use-cases/ai-code-bug-fixing',
    );
  });

  it('redirects the /analytics and /growth console routes to admin (regression, #394)', () => {
    assert.equal(apex(req('/analytics')).headers.location.value, '/mushi-mushi/admin/analytics');
    assert.equal(apex(req('/growth')).headers.location.value, '/mushi-mushi/admin/growth');
  });

  it('passes through static assets', () => {
    const event = req('/quickstart/app.js');
    const out = apex(event);
    assert.equal(out.uri, '/quickstart/app.js');
    assert.equal(out.statusCode, undefined);
  });

  it('301 /brand/* docs assets before extension early-return', () => {
    const out = apex(req('/brand/logo-mark.svg'));
    assert.equal(out.statusCode, 301);
    assert.equal(out.headers.location.value, '/mushi-mushi/docs/brand/logo-mark.svg');
  });

  // Slashless /mushi-mushi misses the `/mushi-mushi/*` behavior and lands on
  // Default, where S3's website endpoint answered with a 302. The product root
  // is canonical with the slash (structured-data.ts PRODUCT_ROOT).
  it('301 slashless /mushi-mushi to the canonical product root', () => {
    const out = apex(req('/mushi-mushi'));
    assert.equal(out.statusCode, 301);
    assert.equal(out.headers.location.value, '/mushi-mushi/');
  });

  it('keeps the query string on the /mushi-mushi redirect', () => {
    const out = apex(reqWithQs('/mushi-mushi', { utm_source: 'bsky' }));
    assert.equal(out.statusCode, 301);
    assert.equal(out.headers.location.value, '/mushi-mushi/?utm_source=bsky');
  });
});

describe('cloudfront-kensaur-default-viewer', () => {
  const combined = loadHandler('cloudfront-kensaur-default-viewer.js');

  it('keeps each composed source in its own scope (no shared top-level helpers)', () => {
    const src = stripSource(readFileSync(join(__dirname, 'cloudfront-kensaur-default-viewer.js'), 'utf8'));
    // eslint-disable-next-line no-new-func
    const topLevel = new Function(`${src}\nreturn typeof serializeQuerystring;`);
    assert.equal(topLevel(), 'undefined');
  });

  it('redirects mushi docs before glot SPA rewrite', () => {
    const out = combined(req('/quickstart/incident-loop'));
    assert.equal(out.statusCode, 301);
    assert.equal(out.headers.location.value, '/mushi-mushi/docs/quickstart/incident-loop');
  });

  it('still serves glot.it well-known via glot handler', () => {
    const out = combined(req('/.well-known/assetlinks.json'));
    assert.equal(out.statusCode, 200);
    assert.match(out.body, /com\.glotit\.app/);
  });

  it('301s slashless /mushi-mushi before the glot SPA handler sees it', () => {
    const out = combined(req('/mushi-mushi'));
    assert.equal(out.statusCode, 301);
    assert.equal(out.headers.location.value, '/mushi-mushi/');
  });
});

describe('cloudfront-mushi-spa-router', () => {
  const spa = loadHandler('cloudfront-mushi-spa-router.js');

  it('301 mis-prefixed docs path to /mushi-mushi/docs/…', () => {
    const out = spa(req('/mushi-mushi/quickstart/incident-loop'));
    assert.equal(out.statusCode, 301);
    assert.equal(out.headers.location.value, '/mushi-mushi/docs/quickstart/incident-loop');
  });

  it('preserves query string on mis-prefixed docs redirect (regression)', () => {
    const out = spa(reqWithQs('/mushi-mushi/quickstart/mcp', { utm_source: 'test' }));
    assert.equal(out.headers.location.value, '/mushi-mushi/docs/quickstart/mcp?utm_source=test');
  });

  it('301 mis-prefixed /use-cases paths to docs (regression, #373)', () => {
    const root = spa(req('/mushi-mushi/use-cases'));
    assert.equal(root.statusCode, 301);
    assert.equal(root.headers.location.value, '/mushi-mushi/docs/use-cases');
    const child = spa(req('/mushi-mushi/use-cases/ai-code-bug-fixing'));
    assert.equal(child.statusCode, 301);
    assert.equal(child.headers.location.value, '/mushi-mushi/docs/use-cases/ai-code-bug-fixing');
  });

  it('rewrites canonical docs path to .html', () => {
    const out = spa(req('/mushi-mushi/docs/quickstart/incident-loop'));
    assert.equal(out.uri, '/mushi-mushi/docs/quickstart/incident-loop.html');
  });

  it('301 docs sub-page trailing slash to slashless canonical', () => {
    const out = spa(req('/mushi-mushi/docs/admin/'));
    assert.equal(out.statusCode, 301);
    assert.equal(out.headers.location.value, '/mushi-mushi/docs/admin');
  });

  it('rewrites docs root trailing slash to index.html', () => {
    const out = spa(req('/mushi-mushi/docs/'));
    assert.equal(out.uri, '/mushi-mushi/docs/index.html');
  });

  it('302 unknown mushi path to admin SPA', () => {
    const out = spa(req('/mushi-mushi/login'));
    assert.equal(out.statusCode, 302);
    assert.equal(out.headers.location.value, '/mushi-mushi/admin/login');
  });

  it('302 to admin SPA keeps the query string', () => {
    // CloudFront passes values still percent-encoded, as the viewer sent them.
    const out = spa(reqWithQs('/mushi-mushi/login', { next: '%2Freports', utm_source: 'x' }));
    assert.equal(out.statusCode, 302);
    assert.equal(out.headers.location.value, '/mushi-mushi/admin/login?next=%2Freports&utm_source=x');
  });

  it('301 bare /mushi-mushi/testers to trailing-slash form', () => {
    const out = spa(req('/mushi-mushi/testers'));
    assert.equal(out.statusCode, 301);
    assert.equal(out.headers.location.value, '/mushi-mushi/testers/');
  });

  it('rewrites /mushi-mushi/testers/ to index.html', () => {
    const out = spa(req('/mushi-mushi/testers/'));
    assert.equal(out.uri, '/mushi-mushi/testers/index.html');
  });

  it('rewrites /mushi-mushi/testers/apps/ to index.html', () => {
    const out = spa(req('/mushi-mushi/testers/apps/'));
    assert.equal(out.uri, '/mushi-mushi/testers/apps/index.html');
  });

  it('301 nested testers path missing trailing slash', () => {
    const out = spa(req('/mushi-mushi/testers/apps'));
    assert.equal(out.statusCode, 301);
    assert.equal(out.headers.location.value, '/mushi-mushi/testers/apps/');
  });

  it('preserves query string when adding trailing slash', () => {
    const out = spa(reqWithQs('/mushi-mushi/testers/roadmap', { app: 'demo' }));
    assert.equal(out.statusCode, 301);
    assert.equal(out.headers.location.value, '/mushi-mushi/testers/roadmap/?app=demo');
  });

  it('rewrites any /apps/<slug>/ to the pre-rendered shell (regression)', () => {
    // apps/[slug]/page.tsx can only pre-render a fixed placeholder shell
    // under `output: export` — any real slug published after the last
    // build must still resolve, not 404 against a nonexistent S3 key.
    const out = spa(req('/mushi-mushi/testers/apps/some-real-app/'));
    assert.equal(out.uri, '/mushi-mushi/testers/apps/_shell/index.html');
  });

  it('rewrites /apps/<slug> without trailing slash to the shell too', () => {
    const out = spa(req('/mushi-mushi/testers/apps/some-real-app'));
    assert.equal(out.uri, '/mushi-mushi/testers/apps/_shell/index.html');
  });

  it('serves a public diagram page from its lowercase static file, dotted repo names included', () => {
    const cases = {
      '/mushi-mushi/r/kensaurus/mushi-mushi': '/mushi-mushi/r/kensaurus/mushi-mushi.html',
      '/mushi-mushi/r/Vercel/Next.js': '/mushi-mushi/r/vercel/next.js.html',
      '/mushi-mushi/r/acme/shop/': '/mushi-mushi/r/acme/shop.html',
    };
    for (const [uri, expected] of Object.entries(cases)) {
      assert.equal(spa(req(uri)).uri, expected, uri);
    }
  });

  it('serves the Markdown twin', () => {
    assert.equal(spa(req('/mushi-mushi/r/Acme/Shop.md')).uri, '/mushi-mushi/r/acme/shop.md');
    assert.equal(spa(req('/mushi-mushi/r/vercel/next.js.md')).uri, '/mushi-mushi/r/vercel/next.js.md');
  });

  it('serves the /r/ sitemap file as-is (not as a diagram page)', () => {
    assert.equal(spa(req('/mushi-mushi/r/sitemap.xml')).uri, '/mushi-mushi/r/sitemap.xml');
  });

  it('does not treat deeper /r/ paths as a diagram', () => {
    const out = spa(req('/mushi-mushi/r/acme/shop/extra'));
    assert.ok(!/^\/mushi-mushi\/r\/acme\/shop/.test(out.uri ?? ''), out.uri);
  });

  it('does not rewrite the /apps/ listing page itself to the shell', () => {
    const out = spa(req('/mushi-mushi/testers/apps/'));
    assert.equal(out.uri, '/mushi-mushi/testers/apps/index.html');
  });

  // llmstxt.org puts the file at the site root: /mushi-mushi/llms.txt 404'd
  // (NoSuchKey) because the files live under the docs export.
  for (const name of ['llms.txt', 'llms-full.txt', 'llms-ctx.txt']) {
    it(`serves /mushi-mushi/${name} from the docs export in place`, () => {
      const out = spa(req(`/mushi-mushi/${name}`));
      assert.equal(out.statusCode, undefined);
      assert.equal(out.uri, `/mushi-mushi/docs/${name}`);
    });
  }

  it('leaves the docs copy of llms.txt and other root .txt files alone', () => {
    assert.equal(spa(req('/mushi-mushi/docs/llms.txt')).uri, '/mushi-mushi/docs/llms.txt');
    assert.equal(spa(req('/mushi-mushi/robots.txt')).uri, '/mushi-mushi/robots.txt');
  });

  it('rewrites the product root with its slash to the landing export', () => {
    const out = spa(req('/mushi-mushi/'));
    assert.equal(out.uri, '/mushi-mushi/docs/index.html');
  });

  it('301s a slashless product root to the canonical slash form', () => {
    const out = spa(reqWithQs('/mushi-mushi', { ref: 'npm' }));
    assert.equal(out.statusCode, 301);
    assert.equal(out.headers.location.value, '/mushi-mushi/?ref=npm');
  });
});

describe('cloudfront-mushi-hosted-mcp', () => {
  const router = loadHandler('cloudfront-mushi-hosted-mcp-router.js');
  const wellknown = loadHandler('cloudfront-mushi-hosted-mcp-wellknown.js');

  it('sends the GitHub App OAuth callback on to the api function with its query', () => {
    const out = router(reqWithQs('/mushi-mushi/hosted-mcp/github/app-authorize', { code: 'abc', state: 'x.y' }));
    assert.equal(out.statusCode, 302);
    assert.equal(
      out.headers.location.value,
      'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api/v1/webhooks/github/app-authorize?code=abc&state=x.y',
    );
    assert.equal(out.headers['cache-control'].value, 'no-store');
  });

  it('forwards resource PRM GET to Supabase origin', () => {
    const out = router(req('/mushi-mushi/hosted-mcp/', '', 'GET'));
    assert.equal(out.uri, '/');
    assert.equal(out.statusCode, undefined);
  });

  it('forwards AS metadata GET to Supabase origin', () => {
    const out = router(
      req('/mushi-mushi/hosted-mcp/.well-known/oauth-authorization-server', '', 'GET'),
    );
    assert.equal(out.uri, '/.well-known/oauth-authorization-server');
    assert.equal(out.statusCode, undefined);
  });

  it('forwards AS metadata HEAD to Supabase (Smithery RFC 8414)', () => {
    const out = router(
      req('/mushi-mushi/hosted-mcp/.well-known/oauth-authorization-server', '', 'HEAD'),
    );
    assert.equal(out.uri, '/.well-known/oauth-authorization-server');
    assert.equal(out.statusCode, undefined);
  });

  it('rewrites POST to Supabase path prefix', () => {
    const out = router(
      req('/mushi-mushi/hosted-mcp', '', 'POST', 'application/json, text/event-stream'),
    );
    assert.equal(out.uri, '/');
    assert.equal(out.statusCode, undefined);
  });

  it('no longer serves a Smithery backlink page (Smithery shut down 2026-10-31)', () => {
    const out = router(req('/mushi-mushi/hosted-mcp/smithery-backlink', '', 'GET'));
    assert.equal(out.statusCode, undefined);
    assert.equal(out.body, undefined);
  });

  it('302 real-client OAuth authorize to Supabase api authorize with query intact', () => {
    const out = router(
      reqWithQs('/mushi-mushi/hosted-mcp/oauth/authorize', {
        client_id: '26e0c9ab-0346-44a4-a2bf-d0ec2310fd3b',
        redirect_uri: 'http%3A%2F%2Flocalhost%3A33418%2Fcallback',
        response_type: 'code',
        code_challenge: 'EjyELPJXx3kyT5w_Z6TVAoIRpkHBQEJ_yEEBrnE0lcw',
        code_challenge_method: 'S256',
        state: 'xyz',
      }),
    );
    assert.equal(out.statusCode, 302);
    assert.match(
      out.headers.location.value,
      /^https:\/\/dxptnwrhwsqckaftyymj\.supabase\.co\/functions\/v1\/api\/v1\/mcp-oauth\/authorize\?/,
    );
    assert.match(out.headers.location.value, /redirect_uri=http%3A%2F%2Flocalhost%3A33418%2Fcallback/);
    assert.match(out.headers.location.value, /code_challenge=EjyELPJXx3kyT5w_Z6TVAoIRpkHBQEJ_yEEBrnE0lcw/);
    assert.equal(out.headers['cache-control'].value, 'no-store');
  });

  it('302 authorize with no querystring still reaches api authorize (proper RFC errors)', () => {
    const out = router(req('/mushi-mushi/hosted-mcp/oauth/authorize', '', 'GET'));
    assert.equal(out.statusCode, 302);
    assert.equal(
      out.headers.location.value,
      'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api/v1/mcp-oauth/authorize',
    );
  });

  it('302 OAuth authorize to Smithery callback at edge', () => {
    const out = router(
      reqWithQs('/mushi-mushi/hosted-mcp/oauth/authorize', {
        response_type: 'code',
        redirect_uri: 'https%3A%2F%2Fsmithery.run%2Foauth%2Fcallback',
        state: 'scan',
      }),
    );
    assert.equal(out.statusCode, 302);
    assert.match(
      out.headers.location.value,
      /^https:\/\/smithery\.run\/oauth\/callback\?code=mushi-scan-/,
    );
    assert.match(out.headers.location.value, /state=scan/);
  });

  it('serves origin PRM at well-known path', () => {
    const out = wellknown(
      req('/.well-known/oauth-protected-resource/mushi-mushi/hosted-mcp', '', 'GET'),
    );
    assert.equal(out.statusCode, 200);
    assert.match(out.body, /authorization_servers/);
  });

  it('PRM resource matches the identifier the well-known URI was inserted into', () => {
    const slashless = JSON.parse(
      wellknown(req('/.well-known/oauth-protected-resource/mushi-mushi/hosted-mcp')).body,
    );
    const slashed = JSON.parse(
      wellknown(req('/.well-known/oauth-protected-resource/mushi-mushi/hosted-mcp/')).body,
    );
    assert.equal(slashless.resource, 'https://kensaur.us/mushi-mushi/hosted-mcp');
    assert.equal(slashed.resource, 'https://kensaur.us/mushi-mushi/hosted-mcp/');
  });

  it('the read-only address has its own PRM: read scope only, and only under that exact path', () => {
    const prm = '/.well-known/oauth-protected-resource/mushi-mushi/hosted-mcp';
    const canonical = JSON.parse(readFileSync(join(__dirname, 'hosted-mcp-oauth-metadata.json'), 'utf8'));
    const doc = JSON.parse(wellknown(req(prm + '/read-only')).body);
    assert.deepEqual(doc, canonical.readOnlyProtectedResourceMetadata);
    assert.deepEqual(doc.scopes_supported, ['mcp:read']);
    assert.equal(wellknown(req(prm + '/Read-Only')).statusCode, 404);
    assert.equal(router(req('/mushi-mushi/hosted-mcp/read-only', '', 'POST')).uri, '/read-only');
    assert.equal(router(req('/mushi-mushi/hosted-mcp/read-only/', '', 'POST')).uri, '/read-only/');
  });

  it('serves RFC 8414 AS metadata at the path-inserted URL (regression: 404)', () => {
    const out = wellknown(
      req('/.well-known/oauth-authorization-server/mushi-mushi/hosted-mcp', '', 'GET'),
    );
    assert.equal(out.statusCode, 200);
    assert.equal(out.headers['content-type'].value, 'application/json');
    const as = JSON.parse(out.body);
    assert.equal(as.issuer, 'https://kensaur.us/mushi-mushi/hosted-mcp');
    assert.deepEqual(as.response_types_supported, ['code']);
    assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
  });

  it('404s unknown paths under the well-known behaviors', () => {
    const out = wellknown(
      req('/.well-known/oauth-authorization-server/mushi-mushi/hosted-mcp/other', '', 'GET'),
    );
    assert.equal(out.statusCode, 404);
    assert.equal(out.headers['cache-control'].value, 'no-store');
  });

  it('edge documents match scripts/hosted-mcp-oauth-metadata.json', () => {
    const canonical = JSON.parse(
      readFileSync(join(__dirname, 'hosted-mcp-oauth-metadata.json'), 'utf8'),
    );
    const prm = JSON.parse(
      wellknown(req('/.well-known/oauth-protected-resource/mushi-mushi/hosted-mcp')).body,
    );
    const as = JSON.parse(
      wellknown(req('/.well-known/oauth-authorization-server/mushi-mushi/hosted-mcp')).body,
    );
    assert.deepEqual(prm, canonical.protectedResourceMetadata);
    assert.deepEqual(as, canonical.authorizationServerMetadata);
  });
});

describe('hosted MCP OAuth discovery through the official MCP SDK', () => {
  // Run the SDK's own discovery against the edge function, so a document the
  // SDK would reject (ZodError, resource mismatch) fails here and not in
  // `claude mcp login`. Resolved through packages/mcp, which depends on it.
  const wellknown = loadHandler('cloudfront-mushi-hosted-mcp-wellknown.js');
  const requireFromMcp = createRequire(join(__dirname, '..', 'packages', 'mcp', 'package.json'));
  const sdkAuth = import(
    pathToFileURL(requireFromMcp.resolve('@modelcontextprotocol/sdk/client/auth.js')).href
  );

  /** Only the two CloudFront behaviors answer; every other URL 404s like S3. */
  async function edgeFetch(input) {
    const url = new URL(String(input));
    const behaviors = [
      '/.well-known/oauth-protected-resource/mushi-mushi/hosted-mcp',
      '/.well-known/oauth-authorization-server/mushi-mushi/hosted-mcp',
    ];
    if (url.host !== 'kensaur.us' || !behaviors.some((p) => url.pathname.startsWith(p))) {
      return new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 });
    }
    const out = wellknown(req(url.pathname));
    return new Response(out.body, {
      status: out.statusCode,
      headers: { 'content-type': out.headers['content-type'].value },
    });
  }

  for (const serverUrl of [
    'https://kensaur.us/mushi-mushi/hosted-mcp',
    'https://kensaur.us/mushi-mushi/hosted-mcp/',
  ]) {
    it(`discovers the authorization server for ${serverUrl}`, async () => {
      const { discoverOAuthServerInfo, selectResourceURL } = await sdkAuth;
      const info = await discoverOAuthServerInfo(serverUrl, { fetchFn: edgeFetch });
      assert.equal(info.authorizationServerUrl, 'https://kensaur.us/mushi-mushi/hosted-mcp');
      assert.match(
        String(info.authorizationServerMetadata?.registration_endpoint),
        /\/functions\/v1\/mcp\/oauth\/register$/,
      );
      const resource = await selectResourceURL(serverUrl, {}, info.resourceMetadata);
      assert.equal(String(resource), 'https://kensaur.us/mushi-mushi/hosted-mcp');
    });
  }
});

describe('cloudfront-mushi-docs-router', () => {
  const docs = loadHandler('cloudfront-mushi-docs-router.js');

  it('301 www host to apex and preserves query string', () => {
    const event = reqWithQs('/mushi-mushi/docs/admin', { utm_source: 'gsc' });
    event.request.headers = {
      ...event.request.headers,
      host: { value: 'www.kensaur.us' },
    };
    const out = docs(event);
    assert.equal(out.statusCode, 301);
    assert.equal(
      out.headers.location.value,
      'https://kensaur.us/mushi-mushi/docs/admin?utm_source=gsc',
    );
  });

  it('301 docs sub-page trailing slash to slashless and preserves query string', () => {
    const out = docs(reqWithQs('/mushi-mushi/docs/admin/', { foo: 'bar' }));
    assert.equal(out.statusCode, 301);
    assert.equal(out.headers.location.value, '/mushi-mushi/docs/admin?foo=bar');
  });

  it('rewrites docs root trailing slash to index.html', () => {
    const out = docs(req('/mushi-mushi/docs/'));
    assert.equal(out.uri, '/mushi-mushi/docs/index.html');
    assert.equal(out.statusCode, undefined);
  });

  it('appends .html for clean docs paths', () => {
    const out = docs(req('/mushi-mushi/docs/admin'));
    assert.equal(out.uri, '/mushi-mushi/docs/admin.html');
  });

  it('appends .html to a dotted slug instead of treating it as a file (regression)', () => {
    const out = docs(req('/mushi-mushi/docs/blog/release-1.28.0'));
    assert.equal(out.uri, '/mushi-mushi/docs/blog/release-1.28.0.html');
  });

  for (const asset of [
    '/mushi-mushi/docs/_next/static/chunks/main-abc123.js',
    '/mushi-mushi/docs/_next/static/css/app.css',
    '/mushi-mushi/docs/_next/static/media/font.woff2',
    '/mushi-mushi/docs/admin.txt',
    '/mushi-mushi/docs/llms.txt',
    '/mushi-mushi/docs/sitemap.xml',
    '/mushi-mushi/docs/llm-md/sdks/web.md',
    '/mushi-mushi/docs/brand/logo-mark.svg',
    '/mushi-mushi/docs/integrations/cursor.cursorrules',
    '/mushi-mushi/docs/version.json',
    // Docs search index written by `pagefind --site out --output-subdir _pagefind`.
    '/mushi-mushi/docs/_pagefind/wasm.en.pagefind',
    '/mushi-mushi/docs/_pagefind/pagefind.en_d42915f240.pf_meta',
    '/mushi-mushi/docs/_pagefind/index/en_1a2b3c4.pf_index',
    '/mushi-mushi/docs/_pagefind/fragment/en_1a2b3c4.pf_fragment',
    '/mushi-mushi/docs/_pagefind/filter/en_1a2b3c4.pf_filter',
  ]) {
    it(`passes asset ${asset.split('/').pop()} through unchanged`, () => {
      const out = docs(req(asset));
      assert.equal(out.uri, asset);
      assert.equal(out.statusCode, undefined);
    });
  }

  for (const oldPath of [
    '/mushi-mushi/docs/sdks/mcp-tools.generated',
    '/mushi-mushi/docs/sdks/mcp-tools.generated.html',
  ]) {
    it(`301 ${oldPath.split('/').pop()} to the dot-free MCP tools slug`, () => {
      const out = docs(reqWithQs(oldPath, { ref: 'sidebar' }));
      assert.equal(out.statusCode, 301);
      assert.equal(out.headers.location.value, '/mushi-mushi/docs/sdks/mcp-tools?ref=sidebar');
    });
  }

  it('301 the old llm-md mirror of the MCP tools page', () => {
    const out = docs(req('/mushi-mushi/docs/llm-md/sdks/mcp-tools.generated.md'));
    assert.equal(out.statusCode, 301);
    assert.equal(out.headers.location.value, '/mushi-mushi/docs/llm-md/sdks/mcp-tools.md');
  });
});

describe('cloudfront-mushi-docs-response', () => {
  const src = stripSource(
    readFileSync(join(__dirname, 'cloudfront-mushi-docs-response.js'), 'utf8'),
  );
  // eslint-disable-next-line no-new-func
  const respond = new Function('event', `${src}\nreturn handler(event);`);

  it('adds the security headers to a page response', () => {
    const out = respond({
      request: { uri: '/mushi-mushi/docs/admin.html' },
      response: { statusCode: 200, headers: {} },
    });
    assert.match(out.headers['strict-transport-security'].value, /max-age=/);
    assert.match(out.headers['content-security-policy'].value, /default-src 'self'/);
    assert.equal(out.headers['x-robots-tag'], undefined);
  });

  it('lets the Pagefind search WebAssembly compile, and nothing broader', () => {
    const out = respond({
      request: { uri: '/mushi-mushi/docs/quickstart.html' },
      response: { statusCode: 200, headers: {} },
    });
    const scriptSrc = /script-src ([^;]*)/.exec(out.headers['content-security-policy'].value)[1];
    assert.match(scriptSrc, /'wasm-unsafe-eval'/);
    assert.doesNotMatch(scriptSrc, /'unsafe-eval'/);
  });

  it('tags the .txt RSC payloads noindex', () => {
    const out = respond({
      request: { uri: '/mushi-mushi/docs/admin.txt' },
      response: { statusCode: 200, headers: {} },
    });
    assert.equal(out.headers['x-robots-tag'].value, 'noindex, nofollow');
  });

  function respondTo(uri) {
    return respond({ request: { uri }, response: { statusCode: 200, headers: {} } });
  }

  // The llm-md twins duplicate every page as Markdown; a canonical Link
  // header tells a crawler which URL the content belongs to.
  it('points an llm-md twin at its HTML page with a canonical Link header', () => {
    const out = respondTo('/mushi-mushi/docs/llm-md/sdks/web.md');
    assert.equal(
      out.headers.link.value,
      '<https://kensaur.us/mushi-mushi/docs/sdks/web>; rel="canonical"',
    );
  });

  it('maps a folder index twin to the slashless folder page', () => {
    const out = respondTo('/mushi-mushi/docs/llm-md/sdks/index.md');
    assert.equal(
      out.headers.link.value,
      '<https://kensaur.us/mushi-mushi/docs/sdks>; rel="canonical"',
    );
  });

  it('maps the landing twin to the product root, the landing canonical', () => {
    const out = respondTo('/mushi-mushi/docs/llm-md/index.md');
    assert.equal(out.headers.link.value, '<https://kensaur.us/mushi-mushi/>; rel="canonical"');
  });

  it('adds no Link header to pages, RSC payloads or other .md files', () => {
    for (const uri of [
      '/mushi-mushi/docs/sdks/web.html',
      '/mushi-mushi/docs/sdks/web.txt',
      '/mushi-mushi/docs/llms.txt',
    ]) {
      assert.equal(respondTo(uri).headers.link, undefined, uri);
    }
  });

  it('every generated twin gets the canonical its own Source line names', () => {
    // generate-llms-full.mjs writes `Source: <page URL>` into each twin. The
    // landing's Source is the docs root, but its HTML canonical is the product
    // root (app/[[...mdxPath]]/page.tsx), so it is checked separately above.
    const twinsDir = join(__dirname, '..', 'apps', 'docs', 'public', 'llm-md');
    const twins = readdirSync(twinsDir, { recursive: true })
      .map((f) => String(f).replace(/\\/g, '/'))
      .filter((f) => f.endsWith('.md') && f !== 'index.md');
    assert.ok(twins.length > 100, `expected the twin tree, found ${twins.length}`);
    for (const rel of twins) {
      const source = readFileSync(join(twinsDir, rel), 'utf8').match(/^Source: (\S+)$/m)?.[1];
      assert.ok(source, `${rel} has no Source line`);
      const link = respondTo(`/mushi-mushi/docs/llm-md/${rel}`).headers.link?.value;
      assert.equal(link, `<${source}>; rel="canonical"`, rel);
    }
  });

  it('tags the twin of a noindex page noindex, follow, and leaves other twins indexable', () => {
    assert.equal(respondTo('/mushi-mushi/docs/llm-md/operating/ci-runners.md').headers['x-robots-tag'].value, 'noindex, follow');
    assert.equal(respondTo('/mushi-mushi/docs/llm-md/operating/index.md').headers['x-robots-tag'].value, 'noindex, follow');
    assert.equal(respondTo('/mushi-mushi/docs/llm-md/sdks/web.md').headers['x-robots-tag'], undefined);
    assert.equal(respondTo('/mushi-mushi/docs/llm-md/admin/journeys.md').headers['x-robots-tag'], undefined);
    // The HTML page itself gets its noindex from <meta name="robots">, not here.
    assert.equal(respondTo('/mushi-mushi/docs/operating/ci-runners.html').headers['x-robots-tag'], undefined);
  });

  it('marks exactly the twins whose page front matter sets robots index: false', () => {
    // apps/docs/lib/noindex.ts reads `robots: { index: false }` (or a
    // "noindex" string) from front matter; the edge list must match it.
    const contentDir = join(__dirname, '..', 'apps', 'docs', 'content');
    const pages = readdirSync(contentDir, { recursive: true })
      .map((f) => String(f).replace(/\\/g, '/'))
      .filter((f) => f.endsWith('.mdx'));
    const noindex = [];
    for (const rel of pages) {
      const src = readFileSync(join(contentDir, rel), 'utf8');
      const fm = src.startsWith('---') ? src.slice(3, src.indexOf('\n---', 3)) : '';
      if (/^robots:\s*\n\s+index:\s*false\b/m.test(fm) || /^robots:\s*['"]?[^\n]*\bnoindex\b/m.test(fm)) {
        noindex.push(rel.replace(/\.mdx$/, ''));
      }
    }
    assert.ok(noindex.length > 0, 'expected some noindex pages');
    for (const rel of pages.map((f) => f.replace(/\.mdx$/, ''))) {
      const tagged = respondTo(`/mushi-mushi/docs/llm-md/${rel}.md`).headers['x-robots-tag']?.value === 'noindex, follow';
      assert.equal(tagged, noindex.includes(rel), rel);
    }
  });

  it('no longer carries a 404 body it could never serve', () => {
    // CloudFront does not invoke viewer-response on origin >= 400; the 404
    // is the bucket ErrorDocument + response headers policy instead
    // (scripts/aws-configure-docs-errors.mjs).
    assert.doesNotMatch(src, /FALLBACK_404_HTML|bodyEncoding/);
  });
});

describe('dotted slugs under /mushi-mushi/* (spa-router, apex)', () => {
  const spa = loadHandler('cloudfront-mushi-spa-router.js');
  const apex = loadHandler('cloudfront-mushi-apex-redirect.js');
  const combined = loadHandler('cloudfront-kensaur-default-viewer.js');

  it('spa-router 301s the old MCP tools slug', () => {
    const out = spa(req('/mushi-mushi/docs/sdks/mcp-tools.generated'));
    assert.equal(out.statusCode, 301);
    assert.equal(out.headers.location.value, '/mushi-mushi/docs/sdks/mcp-tools');
  });

  it('spa-router 301s the stale .html object before the asset rule', () => {
    const out = spa(req('/mushi-mushi/docs/sdks/mcp-tools.generated.html'));
    assert.equal(out.statusCode, 301);
  });

  it('spa-router appends .html to a dotted docs slug', () => {
    const out = spa(req('/mushi-mushi/docs/blog/release-1.28.0'));
    assert.equal(out.uri, '/mushi-mushi/docs/blog/release-1.28.0.html');
  });

  it('spa-router passes the docs search index through', () => {
    for (const uri of [
      '/mushi-mushi/docs/_pagefind/wasm.en.pagefind',
      '/mushi-mushi/docs/_pagefind/pagefind.en_d42915f240.pf_meta',
      '/mushi-mushi/docs/_pagefind/fragment/en_1a2b3c4.pf_fragment',
    ]) {
      assert.equal(spa(req(uri)).uri, uri);
    }
  });

  it('spa-router and docs-router share one asset-extension list', () => {
    const extOf = (file) =>
      readFileSync(join(__dirname, file), 'utf8').match(/var ASSET_EXT =\s*(\/.+\/i);/)?.[1];
    const docsExt = extOf('cloudfront-mushi-docs-router.js');
    assert.ok(docsExt, 'ASSET_EXT not found in the docs router');
    assert.equal(extOf('cloudfront-mushi-spa-router.js'), docsExt);
  });

  it('spa-router still passes admin build assets through', () => {
    const out = spa(req('/mushi-mushi/admin/assets/index-Bx12.js'));
    assert.equal(out.uri, '/mushi-mushi/admin/assets/index-Bx12.js');
  });

  it('spa-router sends a dotted admin route to the SPA shell', () => {
    const out = spa(req('/mushi-mushi/admin/reports/v1.2'));
    assert.equal(out.uri, '/mushi-mushi/admin/index.html');
  });

  it('spa-router sends a testers app slug containing a dot to the shell', () => {
    const out = spa(req('/mushi-mushi/testers/apps/my.app'));
    assert.equal(out.uri, '/mushi-mushi/testers/apps/_shell/index.html');
  });

  it('apex and the combined Default function 301 the old unprefixed slug', () => {
    for (const fn of [apex, combined]) {
      const out = fn(req('/sdks/mcp-tools.generated'));
      assert.equal(out.statusCode, 301);
      assert.equal(out.headers.location.value, '/mushi-mushi/docs/sdks/mcp-tools');
    }
  });

  it('apex keeps passing unknown extensions through (other apps share Default)', () => {
    const out = apex(req('/some/file.riv'));
    assert.equal(out.uri, '/some/file.riv');
  });
});

describe('stripSource regex detection after a closing paren', () => {
  it('keeps a regex after an if/while head and still treats (a + b) / 2 as division', () => {
    const src = [
      'function f(s, a, b) {',
      '  if (s) /x\/*y/.test(s);',
      '  var half = (a + b) / 2; /* note */',
      '  return half;',
      '}',
    ].join('\n');
    const out = stripSource(src);
    assert.ok(out.includes('/x\/*y/.test(s)'), out);
    assert.ok(out.includes('(a + b) / 2;'), out);
    assert.ok(!out.includes('note'), out);
  });
});

describe('redirects keep the query string exactly as CloudFront passes it', () => {
  // Modelled on a live probe of the www 301 (2026-10-10): CloudFront hands
  // values over still percent-encoded, a valueless `flag` and an empty `e=`
  // both as value '', and a repeated key with every value in multiValue (the
  // first included). The old serializer dropped flag, e and x=2 and turned
  // %20 into %2520 and + into %2B.
  const QS = {
    q: { value: 'a%20b' },
    flag: { value: '' },
    e: { value: '' },
    x: { value: '1', multiValue: [{ value: '1' }, { value: '2' }] },
    p: { value: 'a+b' },
  };
  const EXPECTED = 'q=a%20b&flag=&e=&x=1&x=2&p=a+b';

  function wwwReq(uri) {
    const event = req(uri, QS);
    event.request.headers = { host: { value: 'www.kensaur.us' } };
    return event;
  }

  const cases = [
    ['docs-router www 301', 'cloudfront-mushi-docs-router.js', wwwReq('/mushi-mushi/docs/admin'),
      'https://kensaur.us/mushi-mushi/docs/admin'],
    ['docs-router trailing-slash 301', 'cloudfront-mushi-docs-router.js', req('/mushi-mushi/docs/admin/', QS),
      '/mushi-mushi/docs/admin'],
    ['docs-router bare docs root 301', 'cloudfront-mushi-docs-router.js', req('/mushi-mushi/docs', QS),
      '/mushi-mushi/docs/'],
    ['spa-router www 301', 'cloudfront-mushi-spa-router.js', wwwReq('/mushi-mushi/'),
      'https://kensaur.us/mushi-mushi/'],
    ['spa-router admin catch-all 302', 'cloudfront-mushi-spa-router.js', req('/mushi-mushi/login', QS),
      '/mushi-mushi/admin/login'],
    ['apex docs 301', 'cloudfront-mushi-apex-redirect.js', req('/quickstart/mcp', QS),
      '/mushi-mushi/docs/quickstart/mcp'],
    ['default viewer www 301', 'cloudfront-kensaur-default-viewer.js', wwwReq('/glot-it/'),
      'https://kensaur.us/glot-it/'],
    ['www-redirect 301', 'cloudfront-kensaur-www-redirect.js', wwwReq('/babuu-ai/'),
      'https://kensaur.us/babuu-ai/'],
    ['www-redirect app-root 301', 'cloudfront-kensaur-www-redirect.js', req('/glot-it', QS),
      '/glot-it/'],
  ];
  for (const [name, file, event, path] of cases) {
    it(name, () => {
      const out = loadHandler(file)(event);
      assert.equal(out.headers.location.value, `${path}?${EXPECTED}`);
    });
  }
});

describe('cloudfront-kensaur-www-redirect app roots', () => {
  // The S3 website endpoint answers a slashless directory key with a 302 that
  // drops the query string (live on all ten exact app-root behaviours,
  // 2026-11-13), so `kensaur.us/glot-it?utm_source=x` lost its UTM.
  const handler = loadHandler('cloudfront-kensaur-www-redirect.js');
  const apex = (uri, querystring = {}) => ({
    request: { uri, querystring, headers: { host: { value: 'kensaur.us' } } },
  });

  for (const app of ['glot-it', 'the-wanting-mind', 'help-her-take-photo', 'yen-yen', 'mushi-mushi', '20251102dinner']) {
    it(`301s /${app} to /${app}/ before S3, query kept`, () => {
      const out = handler(apex(`/${app}`, { utm_source: { value: 'x' } }));
      assert.equal(out.statusCode, 301);
      assert.equal(out.headers.location.value, `/${app}/?utm_source=x`);
    });
  }

  it('without a query, no stray "?"', () => {
    assert.equal(handler(apex('/glot-it')).headers.location.value, '/glot-it/');
  });

  it('passes everything else through to the origin', () => {
    for (const uri of ['/glot-it/', '/glot-it/press', '/babuu-ai/library', '/robots.txt', '/favicon.ico', '/', '/a/b']) {
      const out = handler(apex(uri));
      assert.equal(out.uri, uri, uri);
      assert.equal(out.statusCode, undefined, uri);
    }
  });

  it('www still goes to the apex first, with the query', () => {
    const out = handler({ request: { uri: '/glot-it', querystring: { a: { value: '1' } }, headers: { host: { value: 'www.kensaur.us' } } } });
    assert.equal(out.headers.location.value, 'https://kensaur.us/glot-it?a=1');
  });
});

// The console's own origin (ADR 0091): scripts/aws-setup-console-origin.mjs
// attaches these two functions to the mushi.kensaur.us distribution.
describe('cloudfront-mushi-console-router (mushi.kensaur.us)', () => {
  const handler = loadHandler('cloudfront-mushi-console-router.js');
  const on = (uri, host = 'mushi.kensaur.us', querystring = {}) => ({
    request: { uri, querystring, headers: host ? { host: { value: host } } : {} },
  });

  it('rewrites every console route to the SPA shell', () => {
    for (const uri of ['/', '/reports', '/reports/0f7f2b1a-1111-4222-8333-444455556666', '/docs-bridge', '/cli-auth']) {
      assert.equal(handler(on(uri)).uri, '/index.html', uri);
    }
  });

  it('passes files through so a missing asset stays a real error', () => {
    for (const uri of ['/assets/index-abc.js', '/sw.js', '/version.json', '/favicon.svg', '/favicon.ico', '/manifest.webmanifest']) {
      assert.equal(handler(on(uri)).uri, uri, uri);
    }
  });

  // Walk r8 #32: browsers ask for /favicon.ico on their own; passed through to a bucket with
  // no such file it was a 403 and a console error on most pages. The console ships one.
  it('has a /favicon.ico to pass through', () => {
    const ico = readFileSync(join(__dirname, '..', 'apps', 'admin', 'public', 'favicon.ico'));
    assert.deepEqual([...ico.subarray(0, 4)], [0, 0, 1, 0], 'an ICO file header');
    assert.ok(ico.readUInt16LE(4) >= 1, 'at least one image');
  });

  it('sends any other host (the raw cloudfront.net name) to mushi.kensaur.us', () => {
    const out = handler(on('/reports', 'd111111abcdef8.cloudfront.net', { tab: { value: 'fix' } }));
    assert.equal(out.statusCode, 301);
    assert.equal(out.headers.location.value, 'https://mushi.kensaur.us/reports?tab=fix');
  });
});

describe('cloudfront-mushi-console-headers (mushi.kensaur.us)', () => {
  const handler = loadHandler('cloudfront-mushi-console-headers.js');
  const run = (uri = '/index.html') => handler({ request: { uri, headers: {} }, response: { statusCode: 200, headers: {} } }).headers;
  const csp = () => run()['content-security-policy'].value;
  const directive = (name) => csp().split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `));

  it('allows scripts from this origin only: no inline script, no eval', () => {
    assert.equal(directive('script-src'), "script-src 'self'");
    assert.ok(!csp().includes("'unsafe-eval'"));
  });

  it('plays video from signed Supabase storage links (release-kit clips, App videos)', () => {
    assert.equal(directive('media-src'), "media-src 'self' blob: https://dxptnwrhwsqckaftyymj.supabase.co");
  });

  it('takes pictures from our own storage, not from every Supabase project', () => {
    const sources = directive('img-src').split(' ');
    assert.ok(sources.includes('https://dxptnwrhwsqckaftyymj.supabase.co'));
    assert.ok(!sources.some((src) => src.includes('*.supabase.co')));
  });

  it('cannot be framed by anyone', () => {
    assert.equal(directive('frame-ancestors'), "frame-ancestors 'none'");
    assert.equal(run()['x-frame-options'].value, 'DENY');
  });

  it('locks plugins, <base>, form targets and mixed content', () => {
    assert.equal(directive('object-src'), "object-src 'none'");
    assert.equal(directive('base-uri'), "base-uri 'none'");
    assert.equal(directive('form-action'), "form-action 'self'");
    assert.ok(csp().includes('upgrade-insecure-requests'));
  });

  it('sets the transport and isolation headers', () => {
    const h = run();
    assert.match(h['strict-transport-security'].value, /max-age=63072000; includeSubDomains; preload/);
    assert.equal(h['x-content-type-options'].value, 'nosniff');
    assert.equal(h['origin-agent-cluster'].value, '?1');
    assert.equal(h['cross-origin-resource-policy'].value, 'same-site');
    assert.equal(h['referrer-policy'].value, 'strict-origin-when-cross-origin');
  });

  it('sets no opener policy, so the docs sign-in popup keeps its opener', () => {
    assert.equal(run('/docs-bridge')['cross-origin-opener-policy'], undefined);
  });
});

describe('cloudfront-mushi-spa-response (old console path /mushi-mushi/admin/*)', () => {
  const handler = loadHandler('cloudfront-mushi-spa-response.js');
  const headersFor = (uri) =>
    handler({ request: { uri, headers: {} }, response: { statusCode: 200, headers: {} } }).headers;
  const cspFor = (uri) => headersFor(uri)['content-security-policy'].value;
  const directive = (uri, name) =>
    cspFor(uri).split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `));
  // Viewer-response may see the viewer's path or the router's rewrite of it,
  // so both forms are listed.
  const ADMIN = [
    '/mushi-mushi/admin',
    '/mushi-mushi/admin/',
    '/mushi-mushi/admin/index.html',
    '/mushi-mushi/admin/reports/abc',
    '/mushi-mushi/admin/assets/index-abc.js',
    '/mushi-mushi/admin/sw.js',
  ];

  it('allows scripts from this origin only on the old console path: no inline script, no eval', () => {
    for (const uri of ADMIN) {
      assert.equal(directive(uri, 'script-src'), "script-src 'self'", uri);
      assert.ok(!cspFor(uri).includes("'unsafe-eval'"), uri);
    }
  });

  it('does not treat a sibling path that only starts with "admin" as the console', () => {
    assert.notEqual(directive('/mushi-mushi/administrator', 'script-src'), "script-src 'self'");
  });
});

// /mushi-mushi/* also serves the product landing (the docs export's home page)
// and the testers site, both Next.js static exports whose page data is inline
// script. With script-src 'self' alone none of it ran and neither page
// hydrated. Outside /mushi-mushi/admin they get the docs header, byte for
// byte, and each page's own <meta> policy (scripts/docs-csp-hashes.mjs)
// narrows script-src to the hashes of that page's inline scripts.
describe('cloudfront-mushi-spa-response (landing and testers pages)', () => {
  const spa = loadHandler('cloudfront-mushi-spa-response.js');
  const docs = loadHandler('cloudfront-mushi-docs-response.js');
  const run = (handler, uri) =>
    handler({ request: { uri, headers: {} }, response: { statusCode: 200, headers: {} } }).headers;
  const DOCS_HEADERS = run(docs, '/mushi-mushi/docs/index.html');
  const PAGES = [
    '/mushi-mushi/',
    '/mushi-mushi/docs/index.html',
    '/mushi-mushi/testers/',
    '/mushi-mushi/testers/index.html',
    '/mushi-mushi/testers/apps/_shell/index.html',
    '/mushi-mushi/testers/leaderboard/index.html',
    '/mushi-mushi/assets/index-abc.js',
    '/mushi-mushi/administrator',
  ];

  it('sends the docs header policy, byte for byte', () => {
    for (const uri of PAGES) {
      assert.equal(
        run(spa, uri)['content-security-policy'].value,
        DOCS_HEADERS['content-security-policy'].value,
        uri,
      );
    }
  });

  it('sends every docs security header with the same value', () => {
    for (const uri of PAGES) {
      const got = run(spa, uri);
      for (const [name, { value }] of Object.entries(DOCS_HEADERS)) {
        assert.equal(got[name]?.value, value, `${uri} ${name}`);
      }
    }
  });
});

// The header above lets inline script through on purpose: each page's <meta>
// policy is what limits it. Both static exports served under /mushi-mushi/
// (the docs, whose home page is the landing, and the testers site) must run
// the hash step in their build. It also checks every page and fails the
// build (CI's `pnpm build` and each deploy) on any inline script left out.
describe('static exports under /mushi-mushi/ hash their inline scripts', () => {
  const root = join(__dirname, '..');
  for (const app of ['apps/docs', 'apps/testers']) {
    it(`${app} build writes and checks each page's script policy`, () => {
      const { scripts } = JSON.parse(readFileSync(join(root, app, 'package.json'), 'utf8'));
      assert.match(scripts.build, /^next build\b.*&& node \.\.\/\.\.\/scripts\/docs-csp-hashes\.mjs out$/, app);
    });
  }
});

// Both console CSPs allow script files only. An inline <script> or an on*=
// handler in a page the console serves would be blocked in the browser, so
// catch it here instead.
describe('console pages load every script from a file', () => {
  const root = join(__dirname, '..');
  const pages = ['apps/admin/index.html', 'apps/admin/legacy-origin/index.html'];
  for (const page of pages) {
    const html = readFileSync(join(root, page), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    it(`${page}: no inline script, no inline event handler, no javascript: URL`, () => {
      const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi)];
      assert.ok(scripts.length >= 1, 'expected at least one <script src>');
      for (const [, attrs, body] of scripts) {
        assert.match(attrs, /\bsrc\s*=/, `inline <script${attrs}> in ${page}`);
        assert.equal(body.trim(), '', `<script${attrs}> has an inline body in ${page}`);
      }
      const tags = [...html.matchAll(/<[a-z][^>]*>/gi)].map((m) => m[0]);
      const handlers = tags.filter((t) => /\son[a-z]+\s*=/i.test(t));
      assert.deepEqual(handlers, [], `inline event handlers in ${page}`);
      assert.ok(!/javascript:/i.test(html), `javascript: URL in ${page}`);
    });
  }
});

describe('the self-hosted console (deploy/nginx-admin.conf)', () => {
  const conf = readFileSync(new URL('../deploy/nginx-admin.conf', import.meta.url), 'utf8');
  const headers = readFileSync(new URL('../deploy/nginx-admin-headers.conf', import.meta.url), 'utf8');
  const INCLUDE = 'include /etc/nginx/mushi-headers.conf;';

  it('sends the hosted console\'s framing and script rules', () => {
    for (const rule of ["script-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'"]) assert.ok(headers.includes(rule), rule);
    assert.match(headers, /X-Frame-Options "DENY" always;/);
    assert.match(headers, /X-Content-Type-Options "nosniff" always;/);
    // The operator picks the Supabase address when the container starts.
    assert.doesNotMatch(headers, /^add_header.*(connect-src|default-src)/m);
  });

  it('every location with a header of its own includes them, or nginx would drop them', () => {
    const locations = conf.match(/location [^{]*\{[^}]*\}/g) ?? [];
    assert.ok(locations.length >= 5);
    for (const block of locations) if (block.includes('add_header')) assert.ok(block.includes(INCLUDE), block);
    assert.ok(conf.slice(0, conf.indexOf('location ')).includes(INCLUDE));
    assert.match(readFileSync(new URL('../deploy/Dockerfile.admin', import.meta.url), 'utf8'), /COPY deploy\/nginx-admin-headers\.conf \/etc\/nginx\/mushi-headers\.conf/);
  });

  it('a console build ships no page but the console', () => {
    assert.deepEqual(readdirSync(new URL('../apps/admin/public', import.meta.url)).filter((f) => f.endsWith('.html')), []);
  });
});
