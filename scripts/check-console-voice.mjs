#!/usr/bin/env node
/**
 * check-console-voice.mjs
 *
 * Bans corporate / AI-slop lexicon from apps/admin user-facing string literals,
 * mirroring docs/marketing/VOICE.md (same word list as check-public-voice.mjs).
 *
 * Usage: node scripts/check-console-voice.mjs
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const SCAN_ROOT = join(ROOT, 'apps/admin/src')

/**
 * Marketing and AI-slop words: the one list in
 * packages/server/supabase/functions/_shared/prose-lexicon.json, shared with
 * check-public-voice.mjs and the runtime counter on model output
 * (_shared/prose-tells.ts), so the lists cannot drift apart. An entry marked
 * `console: false` is not banned here, and one marked `consoleProseOnly` is
 * checked only in text of two or more words ('elevated' is also a variant
 * name); the JSON says why. Every other entry is checked in any readable
 * string, a one-word label included.
 */
const LEXICON = JSON.parse(
  readFileSync(join(ROOT, 'packages/server/supabase/functions/_shared/prose-lexicon.json'), 'utf8'),
)
const LEXICON_BANNED = LEXICON.marketing
  .filter((e) => e.console !== false)
  .map((e) => ({ re: new RegExp(e.pattern, 'i'), proseOnly: e.consoleProseOnly === true }))
const PROSE_RE = /[A-Za-z]{2,}[,;:]?\s+[A-Za-z]{2,}/

/** The banned lexicon entry a readable string hits, if any. */
function lexiconHit(text) {
  const prose = PROSE_RE.test(text)
  return LEXICON_BANNED.find((e) => (prose || !e.proseOnly) && e.re.test(text))?.re
}

const BANNED = [
  // Leftover internal words the owner's re-check found (2026-12-01, R20). Plain words instead:
  // "Start a fix" or "Send to my worker", "review changes", "the apps on your own computer",
  // "setup items", "Each app at a glance". Code words (mode=dispatch, review-followup) stay legal.
  /\bDispatch(ed|es|ing)?\b/,
  /\b(to|then|or|and|you|can|Mushi) dispatch(es|ed|ing)?\b/,
  /\bdispatch(es|ed|ing)? (a|the|fixes|one)\b/,
  /\bfollow-ups?\b/i,
  /\bwork lanes?\b/i,
  /\bblueprint parts?\b/i,
  /\bapps by signal\b/i,
]

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) walk(p, out)
    else if (/\.(tsx|ts)$/.test(name) && !name.endsWith('.test.ts') && !name.endsWith('.test.tsx')) {
      out.push(p)
    }
  }
  return out
}

const files = walk(SCAN_ROOT)
const hits = []

/**
 * The string literals and JSX text a user can read, with comments left out: a
 * comment that quotes an old word ("Dispatch fix" read …) is history, not copy.
 * A small lexer, not a parser: strings, templates, comments and regex literals.
 */
function readableText(src) {
  const out = []
  let code = ''
  let i = 0
  const n = src.length
  let prev = ''
  while (i < n) {
    const c = src[i]
    const d = src[i + 1]
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue }
    if (c === '/' && d === '*') { const end = src.indexOf('*/', i + 2); i = end < 0 ? n : end + 2; continue }
    if (c === '/' && /[(,=:[!&|?{};]|^$/.test(prev)) {
      // A regex literal: skip it so its quotes are not read as strings.
      let j = i + 1
      let cls = false
      while (j < n && src[j] !== '\n') {
        if (src[j] === '\\') { j += 2; continue }
        if (src[j] === '[') cls = true
        else if (src[j] === ']') cls = false
        else if (src[j] === '/' && !cls) break
        j++
      }
      i = j + 1
      prev = '/'
      code += ' '
      continue
    }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1
      let text = ''
      while (j < n && src[j] !== c) {
        if (src[j] === '\\') { text += src.slice(j, j + 2); j += 2; continue }
        if (c !== '`' && src[j] === '\n') break
        text += src[j]
        j++
      }
      out.push(text)
      i = j + 1
      prev = 'x'
      code += ' '
      continue
    }
    code += c
    if (!/\s/.test(c)) prev = c
    i++
  }
  // JSX text between tags, outside code-looking runs.
  for (const m of code.matchAll(/>([^<>{}]*[A-Za-z][^<>{}]*)</g)) {
    const t = m[1]
    if (/[=;()]|\.\w|=>/.test(t)) continue
    out.push(t.replace(/\s+/g, ' ').trim())
  }
  return out
}

for (const file of files) {
  const src = readFileSync(file, 'utf8')
  for (const raw of readableText(src)) {
    const text = raw ?? ''
    if (text.length < 4) continue
    // Skip import paths and className-like utility soup
    if (text.includes('/') && !text.includes(' ')) continue
    if (/^(bg-|text-|border-|flex|grid|px-|py-|gap-|rounded)/.test(text)) continue
    const re = lexiconHit(text) ?? BANNED.find((r) => r.test(text))
    if (re) hits.push({ file: relative(ROOT, file), match: text.slice(0, 80), re: String(re) })
  }
}

/**
 * Internal jargon in the places a user reads first: sidebar and hub-view
 * names, page titles and their first line, tab names, and status-banner
 * titles (pattern P5, console journeys 2026-10-27). Case-sensitive and only
 * on those surfaces: the terms stay legitimate in help text, tooltips,
 * search keywords and code ("byok" is a tab id).
 */
const HEADER_JARGON = [
  /\bPDCA\b/,
  /\bStage [12]\b/,
  /\bBYOK\b/,
  /\bmSPRT\b/,
  /\bThompson\b/,
  /\bZ-score\b/,
  /\bPage-Hinkley\b/,
  /\b[Dd]eviance score\b/,
  /\bdrift-walker\b/,
  /\b[Cc]ontract edges?\b/,
  /\b[Cc]oherence\b/,
  /\bNL\s*(→|->)\s*SQL\b/,
  /\bRecipe\b/,
  /\bInbox\b/,
  /\bOutbox\b/,
  /\bnodes\b/,
  /\bedges\b/,
]

const ADMIN = (rel) => join(SCAN_ROOT, rel)

/** [file, line number, text] for every header-surface string literal. */
function headerSurfaces() {
  const out = []
  const push = (file, src, re) => {
    const lines = src.split('\n')
    lines.forEach((line, i) => {
      const m = line.match(re)
      if (!m) return
      out.push([file, i + 1, m[1]])
    })
  }
  // Sidebar, palette and hub-view names.
  push(ADMIN('lib/navRegistry.ts'), readFileSync(ADMIN('lib/navRegistry.ts'), 'utf8'), /^\s+label:\s*'([^']*)'/)
  push(ADMIN('lib/pageHubs.ts'), readFileSync(ADMIN('lib/pageHubs.ts'), 'utf8'), /label:\s*'([^']*)'/)
  // Page copy: titles, first lines, tab names and section names (not the help body).
  const copySrc = readFileSync(ADMIN('lib/copy.ts'), 'utf8')
  let block = null
  const copyLines = copySrc.split('\n')
  copyLines.forEach((line, i) => {
    const open = line.match(/^\s+(tabLabels|sections|help|statLabels|actionLabels|bucketLabels|relatedLinks):\s*[{[]/)
    if (open) block = open[1]
    const header = line.match(/^\s+(title|description):\s*'((?:\\'|[^'])*)'/)
    if (header && block !== 'help') out.push([ADMIN('lib/copy.ts'), i + 1, header[2]])
    // `description:` alone on its line: the string is on the next one.
    if (/^\s+(title|description):\s*$/.test(line) && block !== 'help') {
      out.push([ADMIN('lib/copy.ts'), i + 2, (copyLines[i + 1] ?? '').trim()])
    }
    if (block === 'tabLabels' || block === 'sections') {
      const v = line.match(/:\s*'((?:\\'|[^'])*)'/)
      if (v) out.push([ADMIN('lib/copy.ts'), i + 1, v[1]])
    }
    if (/^\s+},?\s*$/.test(line) && block) block = null
  })
  // Tab rows on pages: `{ id: 'x', label: '…', description: '…' }` and multi-line forms.
  for (const file of files.filter((f) => /[\\/]pages[\\/]/.test(f))) {
    const src = readFileSync(file, 'utf8')
    for (const m of src.matchAll(/\bid:\s*'[^']+'(?:\s+as const)?,\s*\n?\s*label:\s*'([^']*)'(?:,\s*\n?\s*description:\s*'((?:\\'|[^'])*)')?/g)) {
      const line = src.slice(0, m.index).split('\n').length
      out.push([file, line, m[1]])
      if (m[2]) out.push([file, line, m[2]])
    }
  }
  // Status banner titles: the first line a page shows.
  for (const file of files.filter((f) => /StatusBanner\.tsx$/.test(f))) {
    const src = readFileSync(file, 'utf8')
    src.split('\n').forEach((line, i) => {
      if (!/\btitle=/.test(line)) return
      for (const s of line.matchAll(/(['"`])((?:\\.|(?!\1)[^\\])*?)\1/g)) out.push([file, i + 1, s[2]])
    })
  }
  return out
}

for (const [file, line, text] of headerSurfaces()) {
  for (const re of HEADER_JARGON) {
    if (re.test(text)) {
      hits.push({ file: `${relative(ROOT, file)}:${line}`, match: text.slice(0, 80), re: `header jargon ${re}` })
      break
    }
  }
}

if (hits.length) {
  console.error(`[console-voice] ${hits.length} banned-lexicon hit(s):`)
  for (const h of hits.slice(0, 40)) {
    console.error(`  ${h.file}: "${h.match}"`)
  }
  if (hits.length > 40) console.error(`  … +${hits.length - 40} more`)
  process.exit(1)
}

console.log(`[console-voice] ok — scanned ${files.length} files, 0 banned hits`)
