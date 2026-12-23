/**
 * FILE: scripts/docs-csp-hashes.test.mjs
 * PURPOSE: The docs export's per-page script policy (docs-csp-hashes.mjs):
 *          every inline script hashed, nothing else inline allowed.
 */

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import { applyPolicy, checkPage, docsImgSources, imgAllowed, inlineScripts, run, scriptHash } from './docs-csp-hashes.mjs'

// Shaped like a Next.js static-export page: charset first, a script file,
// a theme script, page data pushes and JSON-LD.
const PAGE = [
  '<!DOCTYPE html><html lang="en"><head><meta charSet="utf-8"/>',
  '<script src="/mushi-mushi/docs/_next/static/chunks/main.js" async=""></script>',
  '<script>!function(){try{document.documentElement.classList.add("dark")}catch(e){}}()</script>',
  '<script type="application/ld+json">{"@type":"WebSite"}</script>',
  '</head><body><div id="r">x &lt;div onclick=&quot;y&quot;&gt;</div>',
  '<script>(self.__next_f=self.__next_f||[]).push([0])</script>',
  '<script>self.__next_f.push([1,"a \\u003cdiv onclick=\\"x\\"\\u003e"])</script>',
  '</body></html>',
].join('')

describe('scriptHash', () => {
  it('matches the CSP specification example', () => {
    assert.equal(scriptHash("alert('Hello, world.');"), "'sha256-qznLcsROx4GACP2dm0UCKCzCG+HiZ1guq6ZZDob/Tng='")
  })
  it('hashes CRLF as the browser reads it (LF)', () => {
    assert.equal(scriptHash('a\r\nb\rc'), scriptHash('a\nb\nc'))
  })
})

describe('applyPolicy + checkPage', () => {
  const out = applyPolicy(PAGE)

  it('puts the page policy right after <meta charset>, before any script', () => {
    assert.ok(out.startsWith('<!DOCTYPE html><html lang="en"><head><meta charSet="utf-8"/><meta http-equiv="Content-Security-Policy"'))
  })

  it("allows this origin plus exactly the page's inline scripts, never 'unsafe-inline'", () => {
    const content = /content="([^"]*)"/.exec(out)[1]
    assert.ok(content.startsWith("script-src 'self' 'wasm-unsafe-eval' 'sha256-"))
    assert.ok(!content.includes("'unsafe-inline'"))
    for (const body of inlineScripts(PAGE)) assert.ok(content.includes(scriptHash(body)))
    assert.equal(content.match(/'sha256-/g).length, 4)
  })

  it('passes the check, and is idempotent', () => {
    assert.deepEqual(checkPage(out), [])
    assert.equal(applyPolicy(out), out)
  })

  it('refuses a page with no policy (the build before this step)', () => {
    const problems = checkPage(PAGE)
    assert.ok(problems.some((p) => p.includes('0 page policies')))
    assert.ok(problems.some((p) => p.includes('is not in the page policy')))
  })

  it('refuses an inline script added after hashing', () => {
    const injected = out.replace('</body>', '<script>fetch("/steal")</script></body>')
    assert.ok(checkPage(injected).some((p) => p.includes('is not in the page policy')))
  })

  it("refuses 'unsafe-inline' in the page policy", () => {
    const loose = out.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
    assert.ok(checkPage(loose).some((p) => p.includes("'unsafe-inline'")))
  })

  it('refuses inline event handlers and javascript: URLs, which hashes cannot allow', () => {
    assert.ok(checkPage(out.replace('<div id="r">', '<div id="r" onclick="x()">')).some((p) => p.includes('event handler')))
    assert.ok(checkPage(out.replace('<div id="r">', '<a href="javascript:x()">')).some((p) => p.includes('javascript:')))
  })

  it('reads escaped text and script strings as text, not markup', () => {
    assert.deepEqual(checkPage(out), [])
  })
})

describe('run over an export folder', () => {
  it('writes every page, then the check passes; an unprocessed folder fails', () => {
    const dir = mkdtempSync(join(tmpdir(), 'docs-csp-'))
    mkdirSync(join(dir, 'sdks'))
    writeFileSync(join(dir, 'index.html'), PAGE)
    writeFileSync(join(dir, 'sdks', 'web.html'), PAGE.replace('push([0])', 'push([2])'))
    const before = run(dir, { check: true })
    assert.equal(before.pages, 2)
    assert.ok(before.failures.length > 0)
    const applied = run(dir)
    assert.deepEqual(applied.failures, [])
    assert.deepEqual(run(dir, { check: true }).failures, [])
    const web = readFileSync(join(dir, 'sdks', 'web.html'), 'utf8')
    assert.ok(web.includes(scriptHash('(self.__next_f=self.__next_f||[]).push([2])')))
    assert.ok(!web.includes(scriptHash('(self.__next_f=self.__next_f||[]).push([0])')))
  })
})

describe('a built stylesheet has no line that only names cascade layers', () => {
  const failures = (css) => {
    const dir = mkdtempSync(join(tmpdir(), 'docs-css-'))
    mkdirSync(join(dir, '_next', 'static', 'css'), { recursive: true })
    writeFileSync(join(dir, '_next', 'static', 'css', 'a1.css'), css)
    return run(dir).failures
  }

  it('finds a line that names a layer with rules', () => {
    const [problem, ...more] = failures('@layer base;@layer base{a{color:red}}')
    assert.match(problem, /a1\.css: "@layer base;" only names cascade layers/)
    assert.equal(more.length, 0)
  })

  it('finds a line after the rules', () => {
    assert.equal(failures('@layer base{a{color:red}}@layer components;').length, 1)
  })

  it('finds a line at the end of a block, without its semicolon', () => {
    assert.equal(failures('@layer base{a{color:red}@layer overrides}').length, 1)
  })

  it('accepts layers with rules', () => {
    assert.deepEqual(failures('@layer base{a{color:red}}@layer utilities{b{color:red}}'), [])
  })
})

describe('images on a docs page must be allowed by the docs img-src', () => {
  const sources = docsImgSources()
  const page = (img) => applyPolicy(PAGE.replace('<div id="r">', `<div id="r">${img}`))

  it('reads img-src from the docs CloudFront header', () => {
    assert.ok(sources.includes("'self'"))
    assert.ok(!sources.some((s) => /cursor\.com|shields\.io/.test(s)))
  })

  it('allows images served by the docs site and listed hosts', () => {
    for (const src of [
      '/mushi-mushi/docs/badges/vscode-mcp-install.svg',
      'https://kensaur.us/favicon.svg',
      'https://tsumagoi.kensaur.us/apple-touch-icon.png',
      'https://github.com/kensaurus.png',
      'data:image/png;base64,AA==',
    ]) assert.ok(imgAllowed(src, sources), src)
  })

  it('refuses hosts the policy does not list, look-alikes and plain http', () => {
    for (const src of [
      'https://cursor.com/deeplink/mcp-install-dark.svg',
      'https://img.shields.io/badge/VS_Code-Add-0098FF',
      'https://kensaur.us.example.com/x.png',
      'http://github.com/kensaurus.png',
    ]) assert.ok(!imgAllowed(src, sources), src)
  })

  it('fails a page that shows a blocked badge, in src or srcset', () => {
    const blocked = page('<img alt="Add to Cursor" src="https://cursor.com/deeplink/mcp-install-dark.svg"/>')
    assert.ok(checkPage(blocked, { imgSources: sources }).some((p) => p.includes('image blocked by the docs img-src: https://cursor.com/')))
    const srcset = page('<img alt="" src="/a.png" srcset="/a.png 1x, https://img.shields.io/b.svg?x=1&amp;y=2 2x"/>')
    assert.ok(checkPage(srcset, { imgSources: sources }).some((p) => p.includes('https://img.shields.io/b.svg?x=1&y=2')))
  })

  it('passes the same page with the badge served locally', () => {
    const local = page('<img alt="Add to Cursor" src="/mushi-mushi/docs/badges/cursor-mcp-install-dark.png"/>')
    assert.deepEqual(checkPage(local, { imgSources: sources }), [])
  })

  it('the MCP quickstart serves its install badges from the docs site', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'docs')
    const mdx = readFileSync(join(root, 'content', 'quickstart', 'mcp.mdx'), 'utf8')
    assert.ok(!/cursor\.com\/deeplink\/[\w-]+\.svg|img\.shields\.io/.test(mdx))
    const component = readFileSync(join(root, 'components', 'McpInstallBadges.tsx'), 'utf8')
    for (const [, file] of component.matchAll(/publicAssetPath\('(\/badges\/[^']+)'\)/g)) {
      assert.ok(existsSync(join(root, 'public', file)), `public${file} is missing`)
    }
  })
})
