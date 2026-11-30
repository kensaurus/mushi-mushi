#!/usr/bin/env node
/**
 * check-tagline-consistency.mjs
 *
 * CI guard for narrative consistency on primary surfaces. Six rules:
 *   1. No stale tagline variants anywhere (hard fail).
 *   2. Every primary README MUST lead with the v2 hero (hard fail if missing).
 *   3. The legacy v1 line is comparison-tables-only — allowed to coexist as
 *      supporting copy, but it can never substitute for the v2 hero.
 *   4. The hero's offer line (MUSHI_TAGLINE_V2.heroOffer) is quoted verbatim
 *      in VOICE.md and carries no price or number.
 *   5. Retired positioning (ADR 0058, ADR 0075 §1: "QA platform", "friction
 *      intelligence", "PDCA", "companion to Sentry", "for Software Teams",
 *      the old heroes) appears on no primary surface: READMEs, listing and
 *      plugin manifests, the docs landing, the console's index.html.
 *   6. The one sentence (MUSHI_TAGLINE_V2.sentence) is the docs landing's
 *      description and the console's meta description, and every listing
 *      manifest opens with its short form.
 *
 * Every canonical string is read from packages/brand/src/index.js.
 *
 * This is the guardrail that keeps the v1/v2 conflict from drifting back.
 *
 * Run: node scripts/check-tagline-consistency.mjs
 * Exit 0 = all good. Exit 1 = inconsistency found (list printed to stderr).
 */

import { readFileSync } from 'fs'
import { join, relative } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'

const __dir = fileURLToPath(new URL('.', import.meta.url))
const ROOT = join(__dir, '..')

const { MUSHI_TAGLINE_V2 } = await import(pathToFileURL(join(ROOT, 'packages/brand/src/index.js')).href)

const CANONICAL_V2 = MUSHI_TAGLINE_V2.hero
const CANONICAL_LEGACY =
  'Sentry sees what code throws. Mushi sees what users feel — and closes the loop with AI.'

const STALE_VARIANTS = [
  'Sentry sees what code throws. Mushi sees what users feel — and remembers what fixed it last time.',
  'Sentry sees what code throws. Mushi sees what users feel — and encodes every fix into the codebase genome.',
  'Sentry sees what your code throws. Mushi sees what your users feel.',
  'Your users feel a bug. You see a fix.',
  // The bug-only hero, retired by ADR 0058 (owner, 2026-11-13).
  'Your AI wrote it. Mushi Mushi tells you why it broke.',
  // The ADR 0058 hero and category, retired by ADR 0075 (owner, 2026-11-30).
  'Your AI built it. Mushi Mushi makes it better.',
  'One place to improve your AI-built app',
  'One place to improve AI-built apps',
]

/**
 * Positioning retired by ADR 0075 §1, matched case-insensitively. Kept out of
 * ADRs, changelogs and launch notes (history), which this check never reads.
 */
const RETIRED_PHRASES = ['QA platform', 'friction intelligence', 'PDCA', 'companion to Sentry', 'for Software Teams']

/** Primary surfaces besides the READMEs: listings, plugin manifests, the docs landing, the console shell. */
const PRIMARY_SURFACES = [
  'package.json',
  'glama.json',
  'packages/mcp/server.json',
  '.claude-plugin/marketplace.json',
  '.cursor-plugin/marketplace.json',
  'packages/cursor-plugin/.cursor-plugin/plugin.json',
  'plugins/mushi-debugger/.claude-plugin/plugin.json',
  'packages/vscode-extension/package.json',
  'apps/docs/content/index.mdx',
  'apps/admin/index.html',
]

/** Listings whose top-level `description` must open with the short form. */
const LISTING_MANIFESTS = [
  'packages/mcp/server.json',
  'glama.json',
  'packages/cursor-plugin/.cursor-plugin/plugin.json',
  'plugins/mushi-debugger/.claude-plugin/plugin.json',
  'packages/vscode-extension/package.json',
]

const SDK_DIRS = [
  'packages/web',
  'packages/react',
  'packages/vue',
  'packages/svelte',
  'packages/angular',
  'packages/react-native',
  'packages/capacitor',
  'packages/node',
  'packages/cli',
  'packages/mcp',
]

let failures = 0
let checked = 0
let missingV2 = 0

function check(readmePath) {
  let content
  try {
    content = readFileSync(readmePath, 'utf8')
  } catch {
    return
  }

  checked++
  const rel = relative(ROOT, readmePath).replace(/\\/g, '/')

  scanRetired(rel, content)

  for (const stale of STALE_VARIANTS) {
    if (content.includes(stale)) {
      console.error(`FAIL  ${rel}`)
      console.error(`      Stale tagline found: "${stale}"`)
      console.error(`      Replace with MUSHI_TAGLINE_V2.hero:`)
      console.error(`      "${CANONICAL_V2}"`)
      console.error()
      failures++
    }
  }

  const hasV2 = content.includes(CANONICAL_V2)
  const hasLegacy = content.includes(CANONICAL_LEGACY)

  // Rule 2: every primary README must lead with the v2 hero.
  if (!hasV2) {
    console.error(`FAIL  ${rel}`)
    if (hasLegacy) {
      console.error(`      Uses the legacy v1 Sentry-contrast line as its tagline.`)
      console.error(`      v1 is comparison-tables-only — it cannot substitute for the hero.`)
    } else {
      console.error(`      Missing the canonical v2 hero on a primary surface.`)
    }
    console.error(`      Add MUSHI_TAGLINE_V2.hero:`)
    console.error(`      "${CANONICAL_V2}"`)
    console.error()
    failures++
    missingV2++
  }
}

/** Rule 5: retired positioning, case-insensitive. Stale variants are exact. */
function scanRetired(rel, content) {
  const lower = content.toLowerCase()
  for (const phrase of RETIRED_PHRASES) {
    if (lower.includes(phrase.toLowerCase())) {
      console.error(`FAIL  ${rel}`)
      console.error(`      Retired positioning (ADR 0075 §1): "${phrase}"`)
      console.error()
      failures++
    }
  }
}

function readRel(rel) {
  try {
    return readFileSync(join(ROOT, rel), 'utf8')
  } catch {
    console.error(`FAIL  ${rel}`)
    console.error('      Missing primary surface.')
    console.error()
    failures++
    return null
  }
}

for (const dir of SDK_DIRS) {
  check(join(ROOT, dir, 'README.md'))
}
check(join(ROOT, 'README.md'))

for (const rel of PRIMARY_SURFACES) {
  const raw = readRel(rel)
  if (raw === null) continue
  // A package.json's script names are not copy; its description is.
  const content = rel.endsWith('package.json') ? String(JSON.parse(raw).description ?? '') : raw
  checked++
  scanRetired(rel, content)
  for (const stale of STALE_VARIANTS) {
    if (content.includes(stale)) {
      console.error(`FAIL  ${rel}`)
      console.error(`      Stale tagline found: "${stale}"`)
      console.error()
      failures++
    }
  }
}

// Rule 6: the one sentence and its short form (ADR 0075 §1).
const sentence = MUSHI_TAGLINE_V2.sentence
const landing = readRel('apps/docs/content/index.mdx')
if (landing !== null && !landing.includes(`description: "${sentence}"`)) {
  console.error('FAIL  apps/docs/content/index.mdx')
  console.error('      The front-matter description must be MUSHI_TAGLINE_V2.sentence:')
  console.error(`      "${sentence}"`)
  console.error()
  failures++
}
const consoleShell = readRel('apps/admin/index.html')
if (consoleShell !== null && !consoleShell.includes(`<meta name="description" content="${sentence}" />`)) {
  console.error('FAIL  apps/admin/index.html')
  console.error('      The meta description must be MUSHI_TAGLINE_V2.sentence.')
  console.error()
  failures++
}
for (const rel of LISTING_MANIFESTS) {
  const raw = readRel(rel)
  if (raw === null) continue
  const description = JSON.parse(raw).description
  if (typeof description !== 'string' || !description.startsWith(MUSHI_TAGLINE_V2.short)) {
    console.error(`FAIL  ${rel}`)
    console.error(`      "description" must open with MUSHI_TAGLINE_V2.short: "${MUSHI_TAGLINE_V2.short}"`)
    console.error()
    failures++
  }
}

// Rule 4: the offer line that follows the hero lives in the brand ladder, is
// quoted verbatim in VOICE.md's ladder table, and never carries a price.
// Prices change with the plan; the ladder is copied onto npm, READMEs and posts.
const offer = MUSHI_TAGLINE_V2.heroOffer
const voice = readFileSync(join(ROOT, 'docs/marketing/VOICE.md'), 'utf8')
if (typeof offer !== 'string' || offer.length === 0) {
  console.error('FAIL  packages/brand/src/index.js')
  console.error('      MUSHI_TAGLINE_V2.heroOffer is missing (the line that follows the hero).')
  console.error()
  failures++
} else {
  if (/[$€£¥]|\d/.test(offer)) {
    console.error('FAIL  packages/brand/src/index.js')
    console.error(`      MUSHI_TAGLINE_V2.heroOffer carries a price or number: "${offer}"`)
    console.error('      Prices belong on the pricing page, never in the tagline ladder.')
    console.error()
    failures++
  }
  if (!voice.includes(`*"${offer}"*`)) {
    console.error('FAIL  docs/marketing/VOICE.md')
    console.error('      The ladder table does not quote MUSHI_TAGLINE_V2.heroOffer verbatim:')
    console.error(`      "${offer}"`)
    console.error()
    failures++
  }
}

if (failures === 0) {
  console.log(`✓  Tagline consistency: ${checked} primary surfaces checked; every primary README leads with the v2 hero; no stale or retired positioning; the one sentence and its short form are where they belong; the offer line matches VOICE.md and carries no price.`)
  process.exit(0)
} else {
  console.error(`\n${failures} tagline inconsistency(ies) found`)
  if (missingV2 > 0) {
    console.error(`(${missingV2} primary README(s) missing the v2 hero).`)
  }
  console.error()
  process.exit(1)
}
