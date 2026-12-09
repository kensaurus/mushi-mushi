#!/usr/bin/env node
/**
 * check-positioning-consistency.mjs
 *
 * The anti-drift guard for the *constitution* (docs/VISION.md §1). The tagline guard
 * (check-tagline-consistency.mjs) keeps the hero line honest; this one keeps the
 * deeper positioning — the product sentence, the category we own, the primary
 * buyer, and the three "will not"s — identical across the surfaces that an LLM
 * or a human is most likely to drift:
 *
 *   - /VISION.md         the source of truth (must carry every anchor)
 *   - /AGENTS.md         the compressed copy coding agents load
 *   - /README.md         the repo front door (hero + buyer)
 *   - /package.json      the npm/GitHub fixed-width description
 *
 * Every canonical string is read from `@mushi-mushi/brand` (packages/brand),
 * so the brand package stays the single source — change a tagline there and the
 * surfaces are required to follow.
 *
 * One name per idea (owner's review 2026-12-09, P1-4): the one sentence is the
 * "product sentence" (what we build); "north star" names only the experience
 * promise (ADR 0131, the test for how we build). Rule 7 keeps the old label
 * from coming back in AGENTS.md and docs/VISION.md.
 *
 * Run: node scripts/check-positioning-consistency.mjs
 * Exit 0 = consistent. Exit 1 = drift (actionable list printed to stderr).
 */

import { readFileSync } from 'fs'
import { join } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'

const __dir = fileURLToPath(new URL('.', import.meta.url))
const ROOT = join(__dir, '..')

const brand = await import(
  pathToFileURL(join(ROOT, 'packages/brand/src/index.js')).href
)
const V2 = brand.MUSHI_TAGLINE_V2

const failures = []

function read(rel) {
  try {
    return readFileSync(join(ROOT, rel), 'utf8')
  } catch {
    failures.push(`MISSING FILE  ${rel}`)
    return null
  }
}

/**
 * Normalize markdown prose so a wrapped, blockquoted, bold-wrapped sentence
 * still matches the canonical single-line brand string. Strips blockquote
 * prefixes (`> `), bold/italic markers (`**`, `_`, `*`), and collapses all
 * runs of whitespace (including newlines) to a single space. This tolerates
 * formatting differences while still catching real wording drift.
 */
function normalize(s) {
  return s
    .replace(/^\s*>\s?/gm, '')
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function mustContain(rel, needle, label) {
  const content = read(rel)
  if (content === null) return
  if (!normalize(content).includes(normalize(needle))) {
    const preview = needle.length > 88 ? needle.slice(0, 88) + '…' : needle
    failures.push(`${rel}\n      missing ${label}:\n      "${preview}"`)
  }
}

// 1. Fixed-width one-liner: byte-for-byte from the brand source. This is the
//    npm `description` + GitHub repo description + og:description fallback.
const rootPkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
if (rootPkg.description !== V2.oneLiner) {
  failures.push(
    `package.json "description" drifted from MUSHI_TAGLINE_V2.oneLiner\n` +
      `      have: "${rootPkg.description}"\n` +
      `      want: "${V2.oneLiner}"`,
  )
}

// 2. The one sentence (ADR 0075 §1) — the source, the agent guidance and the
//    README front door must carry it verbatim (the README splits it across the
//    bold hero and the next paragraph; normalize() joins them).
mustContain('docs/VISION.md', V2.productSentence, 'the product sentence (MUSHI_TAGLINE_V2.productSentence)')
mustContain('AGENTS.md', V2.productSentence, 'the product sentence (MUSHI_TAGLINE_V2.productSentence)')
mustContain('README.md', V2.sentence, 'the one sentence (MUSHI_TAGLINE_V2.sentence)')

// 3. The category we own — verbatim where positioning is declared.
mustContain('docs/VISION.md', V2.category, 'category line (MUSHI_TAGLINE_V2.category)')
mustContain('AGENTS.md', V2.category, 'category line (MUSHI_TAGLINE_V2.category)')

// 4. The v2 hero must lead primary surfaces (reinforces the tagline guard).
//    JSX/MDX may split the sentence across tags — match the two anchors.
const HERO_A = 'The bug button for apps'
const HERO_B = 'built with AI'
function mustContainHero(rel, label) {
  const content = read(rel)
  if (content === null) return
  const n = normalize(content)
  if (!n.includes(HERO_A) || !n.includes(HERO_B)) {
    failures.push(
      `${rel}\n      missing ${label} (need both "${HERO_A}" and "${HERO_B}")`,
    )
  }
}
mustContain('README.md', V2.hero, 'v2 hero (MUSHI_TAGLINE_V2.hero)')
// The landing H1 is JSX in index.mdx; marketing-ui's Hero.tsx was removed on
// 2026-11-11 (nothing rendered it since PublicHomePage went in #380).
mustContainHero('apps/docs/content/index.mdx', 'v2 hero on docs landing')

// 5. Primary-buyer anchor — every positioning surface names the buyer
//    (ADR 0075 §2: the solo builder with an AI editor first).
for (const f of ['docs/VISION.md', 'AGENTS.md', 'README.md']) {
  mustContain(f, 'solo builder', 'primary-buyer anchor ("solo builder")')
}

// 6. The three "will not"s — the drift tripwires from docs/VISION.md §1.7, mirrored
//    into the agent constitution.
const WILL_NOTS = [
  'will not require a monitoring stack',
  'will not make you rip anything out',
  'will not let the surfaces diverge',
]
for (const w of WILL_NOTS) {
  mustContain('docs/VISION.md', w, `"will not" tripwire`)
  mustContain('AGENTS.md', w, `"will not" tripwire`)
}

// 7. One north star (owner's review 2026-12-09, P1-4). The one sentence is the
//    product sentence; "north star" is the experience promise (ADR 0131). Both
//    constitutions say how the two relate, and neither labels the product
//    sentence a north star again.
mustContain(
  'AGENTS.md',
  'The product sentence says what we build; the north star (the experience promise) is the test for how we build it.',
  'the line relating the product sentence and the north star',
)
mustContain('docs/VISION.md', '### 1.3 The product sentence', 'the §1.3 heading "The product sentence"')
const OLD_LABELS = [/north[- ]star \(the one sentence\)/i, /one-sentence north star/i, /north-star sentence/i]
for (const rel of ['AGENTS.md', 'docs/VISION.md']) {
  const content = read(rel)
  if (content === null) continue
  for (const re of OLD_LABELS) {
    const hit = normalize(content).match(re)
    if (hit) failures.push(`${rel}\n      calls the product sentence a north star ("${hit[0]}"); "north star" names only the experience promise (ADR 0131)`)
  }
}

if (failures.length === 0) {
  console.log(
    '\u2713  Positioning consistency: the product sentence, category, buyer, and the three "will not"s are aligned across docs/VISION.md, AGENTS.md, README.md, and package.json; "north star" names only the experience promise.',
  )
  process.exit(0)
}

console.error('Positioning drift detected — fix against /VISION.md (the constitution):\n')
for (const f of failures) console.error(`FAIL  ${f}\n`)
console.error(
  `${failures.length} positioning inconsistency(ies). Canonical copy lives in packages/brand/src/index.js (MUSHI_TAGLINE_V2) and /VISION.md.`,
)
process.exit(1)
