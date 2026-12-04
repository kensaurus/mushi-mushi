/**
 * FILE: scripts/mcp-configs.test.mjs
 * PURPOSE: Guard the MCP config linter behind scripts/check-cursor-plugin.mjs
 *          and scripts/check-mcp-publish-readiness.mjs.
 *
 * The cases are the three shipped defects this linter exists for:
 *   1. plugins/mushi-debugger/.mcp.json had a `url` and no `type`, so Claude
 *      Code installed the plugin and silently dropped its only server.
 *   2. The Cursor bundle pointed at https://your-project.supabase.co, used
 *      manifest fields Cursor does not read, and never declared the ${VAR}s
 *      its mcp.json needs.
 *   3. The MCP registry icon URL named a git-ignored PNG, so it 404ed.
 * The last block runs the linter over the real committed files, so a
 * regression in any of them fails here as well as in CI's plugin check.
 * The root `.mcp.json` stdio server must be an exact `@mushi-mushi/mcp`
 * version: `@latest` is the `mcp_unpinned` finding, and a caret range is
 * not a pin. The release sync is checked by writing the files
 * `scripts/sync-mcp-pin.mjs` reads into a temporary root, running that
 * script once, and reading back the exact version it writes.
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, posix, resolve, win32 } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  collectMcpServerEntries,
  collectVariableReferences,
  isTrackedFile,
  lintCursorManifest,
  lintMcpConfig,
  listTrackedJsonFiles,
  oauthDiscoveryUnreachableReason,
  packageEntryFiles,
  placeholderUrlReason,
  repoPathFromRawUrl,
} from './lib/mcp-configs.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HOSTED = 'https://kensaur.us/mushi-mushi/hosted-mcp/'
const RAW_SUPABASE = 'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/mcp'

describe('collectMcpServerEntries', () => {
  it('finds entries at the top level and nested inside other objects', () => {
    const doc = {
      mcpServers: { a: { command: 'npx' } },
      plugins: [{ mcpServers: { b: { type: 'http', url: HOSTED } } }],
    }
    assert.deepEqual(
      collectMcpServerEntries(doc).map((e) => e.name),
      ['a', 'b'],
    )
  })

  it('skips a string mcpServers (a path to another file, as in plugin.json)', () => {
    assert.deepEqual(collectMcpServerEntries({ mcpServers: './.mcp.json' }), [])
  })
})

describe('lintMcpConfig — remote entries must declare a transport', () => {
  it('flags the shipped mushi-debugger shape: a url with no type', () => {
    const problems = lintMcpConfig({ mcpServers: { mushi: { url: HOSTED } } })
    assert.equal(problems.length, 1)
    assert.match(problems[0], /"mushi" has a "url" but no "type"/)
  })

  for (const type of ['http', 'streamable-http', 'sse', 'ws']) {
    it(`accepts type "${type}"`, () => {
      assert.deepEqual(lintMcpConfig({ mcpServers: { mushi: { type, url: HOSTED } } }), [])
    })
  }

  it('rejects a url entry that calls itself stdio', () => {
    const problems = lintMcpConfig({ mcpServers: { mushi: { type: 'stdio', url: HOSTED } } })
    assert.match(problems.join('\n'), /"type": "stdio"/)
  })

  it('ignores stdio entries, which have no url', () => {
    const doc = { mcpServers: { local: { command: 'npx', args: ['-y', '@mushi-mushi/mcp'] } } }
    assert.deepEqual(lintMcpConfig(doc), [])
  })

  it('flags an empty url', () => {
    assert.match(lintMcpConfig({ mcpServers: { x: { type: 'http', url: '' } } })[0], /empty/)
  })
})

describe('lintMcpConfig — shipped configs may not point at a template host', () => {
  it('flags the Cursor bundle placeholder', () => {
    const doc = { mcpServers: { mushi: { type: 'http', url: 'https://your-project.supabase.co/functions/v1/mcp' } } }
    assert.match(lintMcpConfig(doc).join('\n'), /placeholder host "your-project.supabase.co"/)
  })

  it('allows placeholders in .example templates', () => {
    const url = 'https://your-project.supabase.co/functions/v1/mcp'
    const doc = { mcpServers: { mushi: { type: 'http', url, headers: { 'X-Mushi-Api-Key': '${MUSHI_API_KEY}' } } } }
    assert.deepEqual(lintMcpConfig(doc, { allowPlaceholderHosts: true }), [])
  })

  it('treats angle-bracket templates and non-URLs as invalid', () => {
    assert.match(placeholderUrlReason('https://<your-ref>.supabase.co/functions/v1/mcp'), /not a valid absolute URL/)
    assert.match(placeholderUrlReason('functions/v1/mcp'), /not a valid absolute URL/)
  })

  it('leaves ${VAR} URLs alone and passes the real hosted URL', () => {
    assert.equal(placeholderUrlReason('${MUSHI_MCP_URL}'), null)
    assert.equal(placeholderUrlReason(HOSTED), null)
    assert.equal(placeholderUrlReason(RAW_SUPABASE), null)
  })
})

describe('lintMcpConfig — key-less entries must be able to sign in', () => {
  it('flags the shipped mushi-debugger shape: an OAuth entry on the raw supabase.co URL', () => {
    const problems = lintMcpConfig({ mcpServers: { mushi: { type: 'http', url: RAW_SUPABASE } } })
    assert.equal(problems.length, 1)
    assert.match(problems[0], /Dynamic Client Registration rejected \(HTTP 404\)/)
    assert.equal(oauthDiscoveryUnreachableReason({}, `${RAW_SUPABASE}?features=all`) === null, false)
  })

  it('accepts the raw URL with a key header or a Claude Code metadata override', () => {
    for (const entry of [
      { headers: { Authorization: 'Bearer ${MUSHI_API_KEY}' } },
      { headers: { 'x-mushi-api-key': '${MUSHI_API_KEY}' } },
      { oauth: { authServerMetadataUrl: `${RAW_SUPABASE}/.well-known/oauth-authorization-server` } },
    ]) {
      assert.deepEqual(lintMcpConfig({ mcpServers: { mushi: { type: 'http', url: RAW_SUPABASE, ...entry } } }), [])
    }
  })

  it('leaves kensaur.us, other hosts and ${VAR} URLs alone', () => {
    for (const url of [HOSTED, 'https://mcp.example.org/mcp', '${MUSHI_MCP_URL}']) {
      assert.equal(oauthDiscoveryUnreachableReason({}, url), null, url)
    }
  })
})

describe('Cursor manifest', () => {
  const mcp = {
    mcpServers: {
      'mushi-stdio': {
        type: 'stdio',
        command: 'npx',
        env: {
          MUSHI_API_KEY: '${MUSHI_API_KEY}',
          MUSHI_PROJECT_ID: '${MUSHI_PROJECT_ID:-}',
          HOME_DIR: '${env:HOME}',
          ROOT: '${CURSOR_PLUGIN_ROOT}/bin',
        },
      },
    },
  }

  it('collects user variables, not ${env:…} lookups or Cursor built-ins', () => {
    assert.deepEqual([...collectVariableReferences(mcp)].sort(), ['MUSHI_API_KEY', 'MUSHI_PROJECT_ID'])
  })

  it('flags every field outside Cursor’s manifest reference', () => {
    const manifest = {
      name: 'mushi-mushi',
      icon: './logo.png',
      categories: ['debugging'],
      mcp: { configFile: 'mcp.json' },
      minCursorVersion: '0.43.0',
    }
    const problems = lintCursorManifest(manifest, null).join('\n')
    for (const field of ['icon', 'categories', 'mcp', 'minCursorVersion']) {
      assert.match(problems, new RegExp(`field "${field}" is not in Cursor's manifest reference`))
    }
  })

  it('flags ${VAR}s the manifest does not declare', () => {
    const manifest = {
      name: 'mushi-mushi',
      variables: { type: 'object', properties: { MUSHI_API_KEY: { type: 'string' } } },
    }
    assert.deepEqual(lintCursorManifest(manifest, mcp), [
      'mcp.json uses ${MUSHI_PROJECT_ID} but plugin.json "variables" does not declare it',
    ])
  })

  it('rejects a name that is not lowercase kebab-case', () => {
    assert.match(lintCursorManifest({ name: 'Mushi Mushi' }, null).join('\n'), /kebab-case/)
  })
})

describe('repoPathFromRawUrl', () => {
  it('maps the registry icon URL to its repo path', () => {
    assert.deepEqual(
      repoPathFromRawUrl('https://raw.githubusercontent.com/kensaurus/mushi-mushi/master/packages/brand/src/logo-mark-512.png'),
      { ref: 'master', path: 'packages/brand/src/logo-mark-512.png' },
    )
  })

  it('returns null for other hosts, other repos and malformed URLs', () => {
    assert.equal(repoPathFromRawUrl('https://kensaur.us/mushi-mushi/logo.png'), null)
    assert.equal(repoPathFromRawUrl('https://raw.githubusercontent.com/someone/else/master/logo.png'), null)
    assert.equal(repoPathFromRawUrl('https://raw.githubusercontent.com/kensaurus/mushi-mushi/master'), null)
    assert.equal(repoPathFromRawUrl('not a url'), null)
  })
})

describe('packageEntryFiles', () => {
  it('lists main, types, bin and every nested exports leaf once', () => {
    const pkg = {
      main: './dist/server.js',
      types: './dist/server.d.ts',
      bin: { cli: './dist/index.js' },
      exports: {
        '.': { types: './dist/server.d.ts', import: './dist/server.js' },
        './extra': { node: { types: './dist/extra.d.ts', default: './dist/extra.js' } },
        './glob/*': './dist/glob/*.js',
        './blocked': null,
      },
    }
    assert.deepEqual(packageEntryFiles(pkg), [
      'dist/server.js',
      'dist/server.d.ts',
      'dist/index.js',
      'dist/extra.d.ts',
      'dist/extra.js',
    ])
  })

  it('a string bin counts as an entry', () => {
    assert.deepEqual(packageEntryFiles({ bin: 'bin/cli.js' }), ['bin/cli.js'])
  })

  it('covers the .js and .d.ts of every @mushi-mushi/mcp export subpath', () => {
    const pkg = JSON.parse(readFileSync(resolve(ROOT, 'packages/mcp/package.json'), 'utf8'))
    const files = packageEntryFiles(pkg)
    for (const leaf of Object.values(pkg.exports)) {
      for (const p of Object.values(leaf)) assert.ok(files.includes(p.replace(/^\.\//, '')), p)
    }
    assert.ok(files.includes('dist/index.js'), 'the bin is checked')
  })
})

// `${root}/` is false on Windows: an ENOENT path uses a backslash there.
function pathIsInsideRoot(root, abs) {
  const style = root.includes('\\') || abs.includes('\\') ? win32 : posix
  const rel = style.relative(root, abs)
  return rel !== '' && !rel.startsWith('..') && !style.isAbsolute(rel)
}

// Paths quoted in scripts/sync-mcp-pin.mjs. Created before the one run.
function syncPinRelPaths(source) {
  const list = (name) => {
    const start = source.indexOf(`const ${name} = [`)
    if (start < 0) throw new Error(`sync-mcp-pin.mjs has no ${name}`)
    const open = source.indexOf('[', start)
    const close = source.indexOf(']', open)
    if (close < 0) throw new Error(`sync-mcp-pin.mjs ${name} has no closing bracket`)
    const paths = [...source.slice(open + 1, close).matchAll(/'([^']+)'/g)].map((hit) => hit[1])
    if (paths.length === 0) throw new Error(`sync-mcp-pin.mjs ${name} is empty`)
    return paths
  }
  const discovery = source.match(/const DISCOVERY_JSON = '([^']+)'/)
  if (!discovery) throw new Error('sync-mcp-pin.mjs has no DISCOVERY_JSON')
  return [...list('PINNED_FILES'), ...list('EXACT_PINNED_FILES'), discovery[1]]
}

function writeSpecFixture(abs) {
  writeFileSync(
    abs,
    abs.endsWith('.json') ? '{"packagePin":"@mushi-mushi/mcp@0.0.0"}\n' : '@mushi-mushi/mcp@latest\n',
  )
}

describe('committed files', () => {
  it('every tracked MCP config lints clean', () => {
    const configs = listTrackedJsonFiles(ROOT).filter((rel) =>
      readFileSync(resolve(ROOT, rel), 'utf8').includes('"mcpServers"'),
    )
    assert.ok(configs.includes('plugins/mushi-debugger/.mcp.json'), 'the Claude Code plugin config is tracked')
    assert.ok(configs.includes('packages/cursor-plugin/mcp.json'), 'the Cursor plugin config is tracked')
    for (const rel of configs) {
      const doc = JSON.parse(readFileSync(resolve(ROOT, rel), 'utf8'))
      assert.deepEqual(lintMcpConfig(doc, { allowPlaceholderHosts: rel.endsWith('.example') }), [], rel)
    }
  })

  it('pins root .mcp.json mushi-stdio to the exact @mushi-mushi/mcp version', () => {
    const { version } = JSON.parse(readFileSync(resolve(ROOT, 'packages/mcp/package.json'), 'utf8'))
    const doc = JSON.parse(readFileSync(resolve(ROOT, '.mcp.json'), 'utf8'))
    const args = doc.mcpServers['mushi-stdio'].args
    assert.ok(Array.isArray(args), 'mushi-stdio args')
    assert.equal(
      args.find((arg) => typeof arg === 'string' && arg.startsWith('@mushi-mushi/mcp@')),
      `@mushi-mushi/mcp@${version}`,
    )
  })

  it('counts a backslash after the temp directory as inside the root', () => {
    const root = 'C:\\Users\\me\\AppData\\Local\\Temp\\mcp-pin-abc'
    const inside = `${root}\\packages\\cli\\src\\version.ts`
    assert.equal(inside.startsWith(`${root}/`), false)
    assert.equal(pathIsInsideRoot(root, inside), true)
    assert.equal(pathIsInsideRoot(root, `${root}-evil\\secret.txt`), false)
    assert.equal(pathIsInsideRoot(root, 'D:\\elsewhere\\secret.txt'), false)
  })

  it('sync-mcp-pin writes the exact version into a temporary root .mcp.json', () => {
    // A copy of the script makes its parent directory the root it edits, so
    // the real repo stays untouched. The version here is not the published
    // one: a run that reads the real package.json cannot satisfy the assert.
    // Every path the script names is created first, then it runs once.
    // Dropping `.mcp.json` from the exact-pin set leaves `@latest` in place
    // and fails the assert.
    const version = '9.8.7'
    const dir = mkdtempSync(join(tmpdir(), 'mcp-pin-'))
    const script = join(dir, 'scripts', 'sync-mcp-pin.mjs')
    const mcpPath = join(dir, '.mcp.json')
    try {
      const source = readFileSync(resolve(ROOT, 'scripts/sync-mcp-pin.mjs'), 'utf8')
      mkdirSync(join(dir, 'scripts'), { recursive: true })
      writeFileSync(script, source)
      mkdirSync(join(dir, 'packages/mcp'), { recursive: true })
      writeFileSync(join(dir, 'packages/mcp/package.json'), JSON.stringify({ version }))
      for (const rel of syncPinRelPaths(source)) {
        if (rel === '.mcp.json') continue
        const abs = join(dir, rel)
        assert.ok(pathIsInsideRoot(dir, abs), `fixture escapes the temp root: ${rel}`)
        mkdirSync(dirname(abs), { recursive: true })
        // JSON stubs also carry packagePin: the discovery catalog is rewritten
        // only when that field is present. Other files only need a spec literal.
        writeSpecFixture(abs)
      }
      writeFileSync(
        mcpPath,
        `${JSON.stringify(
          {
            mcpServers: {
              'mushi-stdio': { command: 'npx', args: ['-y', '@mushi-mushi/mcp@latest'] },
            },
          },
          null,
          2,
        )}\n`,
      )

      const res = spawnSync(process.execPath, [script], { encoding: 'utf8', cwd: dir })
      const out = `${res.stdout ?? ''}${res.stderr ?? ''}`
      assert.equal(res.status, 0, out)
      const raw = readFileSync(mcpPath, 'utf8')
      const written = JSON.parse(raw)
      assert.equal(
        written.mcpServers['mushi-stdio'].args.find((arg) => typeof arg === 'string' && arg.startsWith('@mushi-mushi/mcp@')),
        `@mushi-mushi/mcp@${version}`,
        raw,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the Cursor manifest passes its own lint', () => {
    const manifest = JSON.parse(readFileSync(resolve(ROOT, 'packages/cursor-plugin/.cursor-plugin/plugin.json'), 'utf8'))
    const mcp = JSON.parse(readFileSync(resolve(ROOT, 'packages/cursor-plugin/mcp.json'), 'utf8'))
    assert.deepEqual(lintCursorManifest(manifest, mcp), [])
  })

  it('every server.json icon served from this repo is tracked by git', () => {
    const server = JSON.parse(readFileSync(resolve(ROOT, 'packages/mcp/server.json'), 'utf8'))
    assert.ok(server.icons?.length > 0, 'server.json declares an icon')
    for (const icon of server.icons) {
      const local = repoPathFromRawUrl(icon.src)
      if (!local) continue
      assert.ok(isTrackedFile(ROOT, local.path), `${local.path} must be committed or ${icon.src} 404s`)
    }
  })
})
