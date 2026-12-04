#!/usr/bin/env node
/**
 * FILE: scripts/sync-mcp-pin.mjs
 * PURPOSE: Keeps every surface that writes `@mushi-mushi/mcp@<spec>` into a
 *          persistent MCP config on a caret range of the canonical version in
 *          packages/mcp/package.json: 0.33.1 → `^0.33` (any 0.33.x). Editors
 *          get patch fixes without a config edit; a 0.x minor, which may
 *          break, moves the range on the next release. Never `@latest`: that
 *          is supply-chain drift and an npx registry check on every launch.
 *          The discovery card's packagePin stays the exact version (it names
 *          the build its metadata came from; sync-mcp-discovery-card.mjs).
 *          EXACT_PINNED_FILES (the Cursor plugin mcp.json and the root
 *          .mcp.json) stay on that exact version: both are installed as an
 *          npx command, and `@latest` or a caret range is an unpinned package.
 *
 *          Run locally:  node scripts/sync-mcp-pin.mjs
 *          --check mode: exits 1 if any file is out of sync (used in CI)
 *
 *          Runs automatically in `pnpm version-packages` so the pin follows
 *          each changeset release of @mushi-mushi/mcp.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')

const CHECK_MODE = process.argv.includes('--check')

const { version } = JSON.parse(
  readFileSync(resolve(ROOT, 'packages/mcp/package.json'), 'utf8'),
)
const semver = /^(\d+)\.(\d+)\.\d+(?:-[\w.]+)?$/.exec(version)
if (!semver) {
  console.error(`✗ packages/mcp/package.json version "${version}" is not semver`)
  process.exit(1)
}
/** The caret range on the current minor: `^0.33` (0.33.x), `^1.4` (>=1.4.0 <2). */
const PIN = `@mushi-mushi/mcp@^${semver[1]}.${semver[2]}`
/** The exact build, for the discovery card's packagePin only. */
const EXACT_PIN = `@mushi-mushi/mcp@${version}`

// Files holding a pinned literal. Each must contain the spec at least once and
// must never contain `@mushi-mushi/mcp@latest` (or an exact patch: SPEC_RE
// matches both, so either is rewritten to the range).
const PINNED_FILES = [
  'packages/mcp/src/clients.ts',
  'packages/cli/src/version.ts',
  'packages/vscode-extension/src/extension.ts',
  'apps/docs/public/integrations/claude-hooks.json',
  'apps/docs/content/quickstart/mcp.mdx',
  // Cline installs from it (2026-11-18).
  'llms-install.md',
  // Docs that show an MCP config or the stdio command. The console warns users
  // whose config says @latest, so the docs must not tell them to write it.
  'apps/docs/content/admin/mcp.mdx',
  'apps/docs/content/sdks/mcp.mdx',
  'apps/docs/content/concepts/orchestrator-interop.mdx',
  'docs/operators/mcp-multi-project.md',
  'docs/operators/reporter-comms-and-mcp-setup.md',
  'packages/mcp/README.md',
]

// Exact pins (ADR 0075): the Cursor plugin bundle and the root .mcp.json
// (cursor.directory auto-detection) install this into an editor as `npx -y`.
// A security review flags a spec that is not one build (`mcp_unpinned`:
// `@latest` and caret ranges both fail). Everywhere else takes the caret range.
const EXACT_PINNED_FILES = ['packages/cursor-plugin/mcp.json', '.mcp.json']

// The hosted MCP's generated catalog copy reports this version in serverInfo
// and the server card. Only its packagePin field is rewritten: the rest of the
// file is generated tool text, owned by scripts/sync-mcp-discovery-card.mjs.
const DISCOVERY_JSON = 'packages/server/supabase/functions/_shared/mcp-discovery-tools.json'
const PACKAGE_PIN_RE = /("packagePin":\s*")@mushi-mushi\/mcp@[^"]*(")/

// `latest`, an exact version or a caret minor range: every form gets rewritten to PIN.
const SPEC_RE = /@mushi-mushi\/mcp@(?:latest|\d+\.\d+\.\d+(?:-[\w.]+)?|\^\d+\.\d+)/g

let outOfSync = []
for (const [rel, want] of [...PINNED_FILES.map((f) => [f, PIN]), ...EXACT_PINNED_FILES.map((f) => [f, EXACT_PIN])]) {
  const path = resolve(ROOT, rel)
  const source = readFileSync(path, 'utf8')
  const matches = source.match(SPEC_RE) ?? []
  if (matches.length === 0) {
    console.error(`✗ ${rel}: expected at least one @mushi-mushi/mcp@<version> literal, found none`)
    process.exitCode = 1
    continue
  }
  if (matches.every((m) => m === want)) continue
  outOfSync.push(rel)
  if (!CHECK_MODE) {
    writeFileSync(path, source.replace(SPEC_RE, want), 'utf8')
    console.log(`✓ Updated ${rel} → ${want}`)
  }
}

{
  const path = resolve(ROOT, DISCOVERY_JSON)
  const source = readFileSync(path, 'utf8')
  const field = source.match(PACKAGE_PIN_RE)
  if (!field) {
    console.error(`✗ ${DISCOVERY_JSON}: expected a "packagePin": "@mushi-mushi/mcp@<version>" field, found none`)
    process.exitCode = 1
  } else if (field[0] !== `${field[1]}${EXACT_PIN}${field[2]}`) {
    outOfSync.push(DISCOVERY_JSON)
    if (!CHECK_MODE) {
      writeFileSync(path, source.replace(PACKAGE_PIN_RE, `$1${EXACT_PIN}$2`), 'utf8')
      console.log(`✓ Updated ${DISCOVERY_JSON} → ${EXACT_PIN}`)
    }
  }
}

if (CHECK_MODE) {
  if (outOfSync.length > 0) {
    console.error(`\n✗ MCP pin out of sync with packages/mcp/package.json (${PIN}):`)
    for (const rel of outOfSync) console.error(`  - ${rel}`)
    console.error(`  Run: node scripts/sync-mcp-pin.mjs\n`)
    process.exit(1)
  }
  if (process.exitCode !== 1) {
    console.log(`✓ MCP pin in sync: ${PIN}`)
  }
} else if (outOfSync.length === 0 && process.exitCode !== 1) {
  console.log(`✓ MCP pin already in sync: ${PIN}`)
}
