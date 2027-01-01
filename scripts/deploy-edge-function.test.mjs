// Tests for the upload selection and compaction in deploy-edge-function.mjs.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import { compactSource, functionUploadFiles, functionUploadRoots, parseFingerprint, pinSpecifiers, readVerifyJwtFromConfig, stripCommentsAndIndent } from './deploy-edge-function.mjs'

const ts = createRequire(join(fileURLToPath(new URL('../packages/server/', import.meta.url)), 'package.json'))('typescript')
const compact = (src, rel = 'supabase/functions/x/index.ts') => compactSource(ts, rel, Buffer.from(src, 'utf8')).toString('utf8')
const parse = (src) => ts.createSourceFile('x.ts', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)

describe('functionUploadFiles', () => {
  it('uploads the function plus only the _shared files it imports, never tests', () => {
    const root = mkdtempSync(join(tmpdir(), 'mushi-deploy-'))
    try {
      const fn = join(root, 'fn')
      const shared = join(root, '_shared')
      mkdirSync(fn, { recursive: true })
      mkdirSync(join(shared, 'deep'), { recursive: true })
      writeFileSync(join(fn, 'index.ts'), "import { a } from '../_shared/a.ts'\nconst m = await import('../_shared/lazy.ts')\n// import { nope } from '../_shared/missing.ts'\n")
      writeFileSync(join(fn, 'index.test.ts'), "import { unused } from '../_shared/only-tests.ts'\n")
      writeFileSync(join(shared, 'a.ts'), "export * from './deep/b.ts'\nexport const a = 1\nconst asset = new URL('./data.json', import.meta.url)\n")
      writeFileSync(join(shared, 'deep', 'b.ts'), 'export const b = 2\n')
      writeFileSync(join(shared, 'lazy.ts'), 'export const lazy = 3\n')
      writeFileSync(join(shared, 'data.json'), '{"k": 1}\n')
      writeFileSync(join(shared, 'unrelated.ts'), 'export const u = 4\n')
      writeFileSync(join(shared, 'only-tests.ts'), 'export const unused = 5\n')
      const got = functionUploadFiles([join(fn, 'index.ts'), join(fn, 'index.test.ts')]).map((f) => f.slice(root.length + 1).replace(/\\/g, '/')).sort()
      assert.deepEqual(got, ['_shared/a.ts', '_shared/data.json', '_shared/deep/b.ts', '_shared/lazy.ts', 'fn/index.ts'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('functionUploadRoots', () => {
  it('starts at the entrypoint: a module the function no longer imports is not uploaded', () => {
    const root = mkdtempSync(join(tmpdir(), 'mushi-deploy-'))
    try {
      const fn = join(root, 'api')
      const ext = join(root, 'api-ext')
      mkdirSync(join(fn, 'routes'), { recursive: true })
      mkdirSync(ext, { recursive: true })
      writeFileSync(join(fn, 'index.ts'), "import { kept } from './routes/kept.ts'\n")
      writeFileSync(join(fn, 'routes', 'kept.ts'), 'export const kept = 1\n')
      writeFileSync(join(fn, 'routes', 'moved.ts'), 'export const moved = 2\n')
      writeFileSync(join(fn, 'deno.json'), '{}\n')
      writeFileSync(join(ext, 'index.ts'), "import { moved } from '../api/routes/moved.ts'\n")
      const rel = (files) => files.map((f) => f.slice(root.length + 1).replace(/\\/g, '/')).sort()
      const apiFiles = [join(fn, 'index.ts'), join(fn, 'routes', 'kept.ts'), join(fn, 'routes', 'moved.ts'), join(fn, 'deno.json')]
      assert.deepEqual(rel(functionUploadFiles(functionUploadRoots(apiFiles, join(fn, 'index.ts')))), ['api/deno.json', 'api/index.ts', 'api/routes/kept.ts'])
      assert.deepEqual(rel(functionUploadFiles(functionUploadRoots([join(ext, 'index.ts')], join(ext, 'index.ts')))), ['api-ext/index.ts', 'api/routes/moved.ts'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('compactSource', () => {
  it('drops comments and indentation but keeps every literal byte for byte', () => {
    const src = [
      '/** Doc. */',
      'export function f(x: number) {',
      '  // explain',
      '  const sql = `',
      '    select a, b -- keep this indentation',
      '      from t // not a comment inside a template',
      '  `',
      "  const s = '// also not a comment' /* inline */ + \"/* nor this */\"",
      '  const re = /\\/\\/[a-z]+/g',
      '  return { sql, s, re, x }',
      '}',
      '',
    ].join('\n')
    const out = compact(src)
    assert.ok(!out.includes('Doc.'))
    assert.ok(!out.includes('explain'))
    assert.ok(!out.includes('inline'))
    assert.ok(out.includes('    select a, b -- keep this indentation\n      from t // not a comment inside a template\n  `'))
    assert.ok(out.includes("'// also not a comment'"))
    assert.ok(out.includes('"/* nor this */"'))
    assert.ok(out.includes('/\\/\\/[a-z]+/g'))
    assert.equal(parseFingerprint(ts, parse(out)), parseFingerprint(ts, parse(src)))
  })

  it('keeps the line break a removed multi-line comment carried (return + ASI)', () => {
    const src = 'function g() {\n  return /*\n  why\n  */ 1\n}\n'
    const out = compact(src)
    // `return` followed by a line break returns undefined; the break must survive.
    assert.match(out, /return\s*\n\s*1/)
    assert.equal(parseFingerprint(ts, parse(out)), parseFingerprint(ts, parse(src)))
  })

  it('leaves files with comment directives exactly as written', () => {
    for (const src of ['// @ts-ignore\nconst a: number = "x"\n', '// @deno-types="./x.d.ts"\nimport x from "./x.js"\n', '/// <reference lib="deno.ns" />\nconst a = 1\n']) {
      assert.equal(compact(src), src)
    }
  })

  it('compacts a file that only names a directive in a string or regex', () => {
    const src = '// rules for the reviewer\nconst rule = "do not add @ts-ignore or @ts-expect-error"\nconst re = /@ts-nocheck|@deno-types/\n'
    const out = compact(src)
    assert.ok(!out.includes('rules for the reviewer'))
    assert.ok(out.includes('"do not add @ts-ignore or @ts-expect-error"'))
    assert.ok(out.includes('/@ts-nocheck|@deno-types/'))
    // A real directive comment anywhere in the same file still keeps it as written.
    const withDirective = `${src}function f() {\n  // @ts-expect-error untyped import\n  return g()\n}\n`
    assert.equal(compact(withDirective), withDirective)
  })

  it('minifies JSON and leaves other files alone', () => {
    assert.equal(compact('{\n  "a": [1, 2]\n}\n', 'x/data.json'), '{"a":[1,2]}')
    assert.equal(compact('  raw  text\n', 'x/notes.txt'), '  raw  text\n')
  })

  it('the parse fingerprint catches a change in meaning', () => {
    // Same tokens, different parse: a line break after `return` changes the tree.
    assert.notEqual(parseFingerprint(ts, parse('function f() { return\n1 }')), parseFingerprint(ts, parse('function f() { return 1 }')))
    // And it ignores comments, which is what compaction removes.
    assert.equal(parseFingerprint(ts, parse('/** d */ const a = 1 // c\n')), parseFingerprint(ts, parse('const a = 1\n')))
  })

  it('stripCommentsAndIndent keeps a template literal that opens after a removed comment', () => {
    const src = '// lead\nconst q = `\n  keep\n    this\n`\n'
    const out = stripCommentsAndIndent(ts, parse(src), src)
    assert.ok(out.includes('`\n  keep\n    this\n`'))
  })
})

describe('pinSpecifiers', () => {
  const lock = { specifiers: { 'npm:hono@4': '4.13.27', 'npm:ai@4': '4.3.19_zod@3.25.76', 'npm:@sentry/deno@9': '9.47.1', 'jsr:@hono/hono@*': '4.13.27' } }

  it('puts the version of the lockfile in the place of a range', () => {
    const src = `import { Hono } from 'npm:hono@4'\nimport { s } from "npm:hono@4/streaming"\nimport 'npm:ai@4'\nimport * as S from 'npm:@sentry/deno@^9'\nimport h from 'jsr:@hono/hono'\n`
    assert.equal(
      pinSpecifiers(src, lock),
      `import { Hono } from 'npm:hono@4.13.27'\nimport { s } from "npm:hono@4.13.27/streaming"\nimport 'npm:ai@4.3.19'\nimport * as S from 'npm:@sentry/deno@9.47.1'\nimport h from 'jsr:@hono/hono@4.13.27'\n`,
    )
  })

  it('leaves an exact version and other text, and stops at a package the lockfile does not know', () => {
    const src = `import a from 'npm:left@1.2.3'\nconst s = 'npm: a registry'\n`
    assert.equal(pinSpecifiers(src, lock), src)
    assert.throws(() => pinSpecifiers(`import z from 'npm:zod@3'`, lock), /npm:zod@3 .*deno\.lock/)
  })

  it('finds every import of the functions in packages/server/deno.lock', () => {
    const server = fileURLToPath(new URL('../packages/server/', import.meta.url))
    const real = JSON.parse(readFileSync(join(server, 'deno.lock'), 'utf8'))
    for (const rel of readdirSync(join(server, 'supabase/functions'), { recursive: true })) {
      if (!/\.ts$/.test(rel) || /\.test\.ts$|_test\.ts$|__tests__/.test(rel)) continue
      pinSpecifiers(readFileSync(join(server, 'supabase/functions', rel), 'utf8'), real)
    }
  })
})

describe('readVerifyJwtFromConfig', () => {
  it('reads the slug block, returns null for a missing file, and throws on any other read error', () => {
    const dir = mkdtempSync(join(tmpdir(), 'verify-jwt-'))
    try {
      const cfg = join(dir, 'config.toml')
      writeFileSync(cfg, '[functions.api]\nverify_jwt = false\n\n[functions.other]\nverify_jwt = true\n')
      assert.equal(readVerifyJwtFromConfig('api', cfg), false)
      assert.equal(readVerifyJwtFromConfig('other', cfg), true)
      assert.equal(readVerifyJwtFromConfig('absent', cfg), null)
      assert.equal(readVerifyJwtFromConfig('api', join(dir, 'missing.toml')), null)
      // A directory is EISDIR, not ENOENT: it must not fall back to the default.
      assert.throws(() => readVerifyJwtFromConfig('api', dir))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// Supabase answers HTTP 413 ("Function source code exceeds the maximum
// deployment size (5 MB)") on a size it measures itself. `api` deployed at
// 4,559,475 compacted upload bytes and failed at 4,639,303 (#571,
// 2026-10-22); `api-ext` deployed at 4,566,436 and failed at 4,866,750
// (#1252, 2026-11-27, which had measured only `api`). Stay under the last
// size known to deploy, so CI fails here instead of the deploy failing after
// merge. Over budget: move a self-contained route group to `api-repo` (or a
// new overflow function), see _shared/edge-proxy.ts.
const UPLOAD_BUDGET_BYTES = { api: 4_540_000, 'api-ext': 4_540_000, 'api-loop': 4_540_000, 'api-more': 4_540_000, 'api-repo': 4_540_000, 'api-work': 4_540_000 }

describe('api upload size', () => {
  for (const [slug, budget] of Object.entries(UPLOAD_BUDGET_BYTES)) {
    it(`${slug} stays under the last size known to deploy`, () => {
      const root = fileURLToPath(new URL('../', import.meta.url))
      const fnDir = join(root, 'packages/server/supabase/functions', slug)
      const walk = (d) => readdirSync(d).flatMap((n) => {
        const p = join(d, n)
        return statSync(p).isDirectory() ? walk(p) : [p]
      })
      const files = functionUploadFiles(functionUploadRoots(walk(fnDir), join(fnDir, 'index.ts')))
      const bytes = files.reduce((n, f) => n + compactSource(ts, relative(root, f), readFileSync(f)).length, 0)
      assert.ok(
        bytes < budget,
        `${slug} uploads ${bytes} bytes (budget ${budget}); move a route group to another overflow function`,
      )
    })
  }

  // The OpenAPI contract (api/routes/openapi.ts) ships inside api-repo. It grows only by
  // deliberate promotion; the full route reference is a static docs file instead
  // (scripts/gen-rest-reference.mjs). Ceiling: 180,000 since 2026-12-23, measured 175,595. The
  // old one (148,371) protected `api`, where the file no longer is. api-repo, which serves it
  // since 2026-12-22, has about 645,000 bytes of room, and its upload budget above stays the
  // real guard.
  it('the OpenAPI contract stays under its promotion ceiling', () => {
    const root = fileURLToPath(new URL('../', import.meta.url))
    const rel = 'packages/server/supabase/functions/api/routes/openapi.ts'
    const bytes = compactSource(ts, rel, readFileSync(join(root, rel))).length
    assert.ok(bytes <= 180_000, `openapi.ts compacts to ${bytes} bytes (ceiling 180,000); publish more in the static reference instead`)
  })
})

describe('deployInfoSource (shared with mushi selfhost up)', () => {
  it('declares the same DEPLOY_INFO as the checked-in file, with the sha and time filled in', async () => {
    const { deployInfoSource } = await import('./deploy-edge-function.mjs')
    const src = deployInfoSource('abc123', '2026-11-19T00:00:00.000Z')
    const checkedIn = readFileSync(new URL('../packages/server/supabase/functions/_shared/deploy-info.ts', import.meta.url), 'utf8')
    const decl = 'export const DEPLOY_INFO: { sha: string; deployedAt: string | null } = {'
    assert.ok(checkedIn.includes(decl))
    assert.ok(src.includes(decl))
    assert.ok(src.includes('  sha: "abc123",'))
    assert.ok(src.includes('  deployedAt: "2026-11-19T00:00:00.000Z",'))
  })
})

describe('resolveDeploySha', () => {
  it('stamps the checked-out commit of a rollback run, not the branch head GITHUB_SHA names', async () => {
    const { resolveDeploySha } = await import('./deploy-edge-function.mjs')
    const saved = { deploy: process.env.MUSHI_DEPLOY_SHA, gh: process.env.GITHUB_SHA }
    try {
      process.env.GITHUB_SHA = 'branchhead'
      process.env.MUSHI_DEPLOY_SHA = 'rolledback'
      assert.equal(resolveDeploySha(), 'rolledback')
      delete process.env.MUSHI_DEPLOY_SHA
      assert.equal(resolveDeploySha(), 'branchhead')
    } finally {
      for (const [k, v] of [['MUSHI_DEPLOY_SHA', saved.deploy], ['GITHUB_SHA', saved.gh]]) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })
})
