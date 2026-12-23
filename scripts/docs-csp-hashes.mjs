#!/usr/bin/env node
/**
 * FILE: scripts/docs-csp-hashes.mjs
 * PURPOSE: Give every page of the docs static export its own script policy:
 *          script-src 'self' plus the sha256 hash of each inline script on
 *          that page, and no 'unsafe-inline'.
 *
 * Why a <meta> policy: the docs are a static export (apps/docs/out), and
 * Next.js writes its page data as inline scripts that differ on every page,
 * so one CloudFront header cannot list them. The CloudFront header
 * (cloudfront-mushi-docs-response.js) still allows inline script, and the
 * browser enforces both policies: a script runs only if both allow it. The
 * effective policy is therefore "script files from this origin, plus the
 * inline scripts this build wrote", nothing injected later.
 *
 * Usage (apps/docs `build` runs it after `next build`):
 *   node scripts/docs-csp-hashes.mjs <outDir>          write the policy, then check
 *   node scripts/docs-csp-hashes.mjs <outDir> --check  check only; exit 1 on any gap
 *
 * The check fails when a page has no policy, an inline script whose hash is
 * not in its page's policy, 'unsafe-inline' in the page policy, an inline
 * event handler (onclick=…) or a javascript: URL. Hashes cannot allow the
 * last two, so the page must not have them.
 *
 * It also fails when a page shows an image (<img src>, srcset, <source
 * srcset>) that the docs header's img-src would block, read from
 * cloudfront-mushi-docs-response.js; 'self' is the production docs origin.
 * Images a page adds at run time are not in the static HTML and are not
 * checked here.
 *
 * And it fails when a built stylesheet has a line that only names cascade
 * layers (`@layer components;`). Chromium 99 to 104 hang on one, whether the
 * layer has rules or not and wherever the line stands, when the stylesheet
 * comes from their cache and holds a media query. The docs take these lines
 * out in apps/docs/postcss-empty-layers.cjs. apps/testers runs this script too.
 */

import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The docs site's origin in production ('self' in its policy). */
export const DOCS_ORIGIN = 'https://kensaur.us'
/** Kept in the page policy: Pagefind search compiles WebAssembly. */
export const BASE_SCRIPT_SRC = ["'self'", "'wasm-unsafe-eval'"]
const META_RE = /<meta\s+http-equiv=["']content-security-policy["'][^>]*>/gi
const SCRIPT_RE = /<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi

/** The hash a browser computes for an inline script (CR/CRLF read as LF). */
export function scriptHash(body) {
  const text = body.replace(/\r\n?/g, '\n')
  return `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`
}

/** Inline scripts with a body. A <script src> body never runs. */
export function inlineScripts(html) {
  const out = []
  for (const [, attrs, body] of html.matchAll(SCRIPT_RE)) {
    if (/(?:^|\s)src\s*=/i.test(attrs)) continue
    if (body.length === 0) continue
    out.push(body)
  }
  return out
}

export function buildPolicy(hashes) {
  return `script-src ${[...BASE_SCRIPT_SRC, ...[...new Set(hashes)].sort()].join(' ')}`
}

/** Write (or rewrite) the page policy as the first element after <meta charset>. */
export function applyPolicy(html) {
  const clean = html.replace(META_RE, '')
  const policy = buildPolicy(inlineScripts(clean).map(scriptHash))
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy}"/>`
  const charset = /<meta\s+charset=["']?[\w-]+["']?\s*\/?>/i.exec(clean)
  if (charset) {
    const at = charset.index + charset[0].length
    return clean.slice(0, at) + meta + clean.slice(at)
  }
  const head = /<head\b[^>]*>/i.exec(clean)
  if (!head) return null
  const at = head.index + head[0].length
  return clean.slice(0, at) + meta + clean.slice(at)
}

/** img-src of the CSP header the docs CloudFront function sends for a page. */
export function docsImgSources() {
  const dir = dirname(fileURLToPath(import.meta.url))
  const src = readFileSync(join(dir, 'cloudfront-mushi-docs-response.js'), 'utf8')
  // A CloudFront Function is a plain script with a top-level handler.
  // eslint-disable-next-line no-new-func
  const handler = new Function('event', `${src}\nreturn handler(event);`)
  const out = handler({ request: { uri: '/mushi-mushi/docs/index.html', headers: {} }, response: { statusCode: 200, headers: {} } })
  const csp = out.headers['content-security-policy'].value
  const d = csp.split(';').map((x) => x.trim())
  const img = d.find((x) => x.startsWith('img-src ')) ?? d.find((x) => x.startsWith('default-src ')) ?? ''
  return img.split(/\s+/).slice(1)
}

/** Does one CSP source expression allow this (absolute) URL? */
function sourceAllows(source, url, origin) {
  if (source === "'self'") return url.origin === new URL(origin).origin
  if (source.startsWith("'")) return false
  if (/^[a-z][a-z0-9+.-]*:$/i.test(source)) return url.protocol === source.toLowerCase()
  const m = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(\*\.)?([^/:]+)(?::(\d+|\*))?(\/.*)?$/i.exec(source)
  if (!m) return false
  const [, scheme, wild, host, port, path] = m
  if (scheme && url.protocol !== `${scheme.toLowerCase()}:`) return false
  // A host with no scheme matches the page's scheme (https here) only.
  if (!scheme && url.protocol !== new URL(origin).protocol) return false
  const h = url.hostname.toLowerCase()
  const want = host.toLowerCase()
  if (wild ? !h.endsWith(`.${want}`) : h !== want) return false
  if (port && port !== '*' && (url.port || (url.protocol === 'https:' ? '443' : '80')) !== port) return false
  if (path) return path.endsWith('/') ? url.pathname.startsWith(path) : url.pathname === path
  return true
}

export function imgAllowed(src, sources, origin = DOCS_ORIGIN) {
  let url
  try {
    url = new URL(src, `${origin}/mushi-mushi/docs/`)
  } catch {
    return false
  }
  return sources.some((s) => sourceAllows(s, url, origin))
}

const decodeAttr = (v) => v.replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&')

/** Every image URL the static HTML asks the browser to load. */
export function pageImages(html) {
  const markup = html.replace(SCRIPT_RE, '')
  const urls = []
  for (const [tag] of markup.matchAll(/<(?:img|source)\b[^>]*>/gi)) {
    const src = /\ssrc\s*=\s*"([^"]*)"/i.exec(tag)?.[1]
    if (src && /^<img/i.test(tag)) urls.push(decodeAttr(src))
    const srcset = /\ssrcset\s*=\s*"([^"]*)"/i.exec(tag)?.[1]
    if (srcset) for (const part of decodeAttr(srcset).split(',')) {
      const u = part.trim().split(/\s+/)[0]
      if (u) urls.push(u)
    }
  }
  return urls
}

/** Problems with one page; [] when the page is safe under its policy. */
export function checkPage(html, { imgSources = null, origin = DOCS_ORIGIN } = {}) {
  const problems = []
  const metas = [...html.matchAll(META_RE)]
  if (metas.length !== 1) {
    problems.push(`${metas.length} page policies (want 1)`)
  }
  // Written with double quotes; the policy itself holds single quotes.
  const content = metas.length ? /content="([^"]*)"/i.exec(metas[0][0])?.[1] ?? '' : ''
  const scriptSrc = content.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src ')) ?? ''
  if (metas.length && !scriptSrc) problems.push('page policy has no script-src')
  if (/'unsafe-inline'/.test(content)) problems.push("page policy allows 'unsafe-inline'")
  const allowed = new Set(scriptSrc.split(/\s+/).slice(1))
  for (const body of inlineScripts(html)) {
    const h = scriptHash(body)
    if (!allowed.has(h)) problems.push(`inline script ${h} is not in the page policy: ${body.slice(0, 60)}`)
  }
  // Tags only: drop script bodies first, their text is not markup.
  const markup = html.replace(SCRIPT_RE, (m, attrs) => `<script${attrs}></script>`)
  for (const [tag] of markup.matchAll(/<[a-z][^>]*>/gi)) {
    if (/\son[a-z]+\s*=/i.test(tag)) problems.push(`inline event handler: ${tag.slice(0, 80)}`)
    if (/\s(?:href|src|action|formaction)\s*=\s*["']?\s*javascript:/i.test(tag)) {
      problems.push(`javascript: URL: ${tag.slice(0, 80)}`)
    }
  }
  if (imgSources) {
    for (const src of pageImages(html)) {
      if (!imgAllowed(src, imgSources, origin)) problems.push(`image blocked by the docs img-src: ${src.slice(0, 120)}`)
    }
  }
  return problems
}

/** Lines that only name cascade layers. A minifier drops the semicolon at the end of a block. */
function layerLines(css) {
  return css.match(/@layer [^{};]+[;}]/g) ?? []
}

function* filesEnding(dir, ending) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) yield* filesEnding(p, ending)
    else if (name.endsWith(ending)) yield p
  }
}

export function run(outDir, { check = false, imgSources = docsImgSources() } = {}) {
  let pages = 0
  let scripts = 0
  const failures = []
  for (const file of filesEnding(outDir, '.html')) {
    pages++
    let html = readFileSync(file, 'utf8')
    if (!check) {
      const next = applyPolicy(html)
      if (next === null) {
        failures.push(`${relative(outDir, file)}: no <head>`)
        continue
      }
      if (next !== html) writeFileSync(file, next)
      html = next
    }
    scripts += inlineScripts(html).length
    for (const p of checkPage(html, { imgSources })) failures.push(`${relative(outDir, file)}: ${p}`)
  }
  for (const file of filesEnding(outDir, '.css')) {
    for (const line of layerLines(readFileSync(file, 'utf8'))) {
      failures.push(`${relative(outDir, file)}: "${line}" only names cascade layers, and Chromium 99 to 104 hang on that`)
    }
  }
  return { pages, scripts, failures }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [outDir, flag] = process.argv.slice(2)
  if (!outDir) {
    console.error('usage: node scripts/docs-csp-hashes.mjs <outDir> [--check]')
    process.exit(2)
  }
  const { pages, scripts, failures } = run(outDir, { check: flag === '--check' })
  if (pages === 0) {
    console.error(`docs-csp-hashes: no .html files under ${outDir}`)
    process.exit(1)
  }
  for (const f of failures.slice(0, 40)) console.error(`  ${f}`)
  if (failures.length) {
    console.error(`docs-csp-hashes: ${failures.length} problem(s) in ${pages} pages`)
    process.exit(1)
  }
  console.log(`docs-csp-hashes: ${pages} pages, ${scripts} inline scripts, every one hashed in its page policy`)
}
