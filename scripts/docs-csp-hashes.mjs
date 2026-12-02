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
 */

import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Kept in the page policy: Pagefind search compiles WebAssembly. */
export const BASE_SCRIPT_SRC = ["'self'", "'wasm-unsafe-eval'"]
const META_RE = /<meta\s+http-equiv=["']content-security-policy["'][^>]*>/gi
const SCRIPT_RE = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi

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

/** Problems with one page; [] when the page is safe under its policy. */
export function checkPage(html) {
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
  return problems
}

function* htmlFiles(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) yield* htmlFiles(p)
    else if (name.endsWith('.html')) yield p
  }
}

export function run(outDir, { check = false } = {}) {
  let pages = 0
  let scripts = 0
  const failures = []
  for (const file of htmlFiles(outDir)) {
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
    for (const p of checkPage(html)) failures.push(`${relative(outDir, file)}: ${p}`)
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
