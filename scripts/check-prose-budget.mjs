#!/usr/bin/env node
/**
 * Console prose budget (owner, 2026-12-15: "are you sure we are good uiux? text walls? I thought we
 * discussed about this already?"). The console is a triage dashboard: a state is a colour and a
 * glyph, a number is a bar or a mark, a repeat is grouped, and prose is kept for an instruction the
 * person must act on, one line at most (console-status-visual-language, ADR 0118 amendment).
 *
 * A finding is static body text over MAX_WORDS words in apps/admin/src/pages or src/components:
 *   - the text an element shows directly (JSX text and string literals among its children), and
 *   - a string or template literal given to a prop that is drawn as body text (BODY_PROPS).
 * Tooltips are not body text: `title`, `hint`, `content` (InfoHint), aria-* and placeholders are
 * never counted. Help drawers, empty states and legal copy are allowed (ALLOWED_COMPONENTS,
 * ALLOWED_FILES), each with its reason.
 *
 * Ratchet: scripts/prose-budget-baseline.json holds each file's count when the guard landed. A file
 * over its count, or a new file with any finding, fails. `--update` rewrites the baseline but never
 * raises a count or adds a file: it can only shrink.
 *
 * Codes (owner's console audit, 2026-12-16: counting words rewarded cryptic text, so "7d · n3" and
 * "+1 baseline only" replaced sentences). A second finding is a unit code glued to a number in source:
 * `${days}d`, `{n} d` in JSX, `n${count}`, or a percentile like "p95". Units every reader knows are
 * allowed (CODE_UNITS_ALLOWED). It scans .ts and .tsx (chips are often worded in lib/), has its own
 * shrink-only baseline (scripts/prose-codes-baseline.json), and a line may opt out with a comment
 * `// mushi-mushi-allowlist: <reason>` right above it (an API parameter like "7d", not a word).
 *
 * Run: pnpm check:prose-budget (part of check:design). check-prose-budget.test.mjs keeps it honest.
 */

import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// TypeScript through the admin app, which depends on it (the workspace root does not list it).
const ts = createRequire(join(ROOT, 'apps/admin/package.json'))('typescript')
const BASELINE = join(ROOT, 'scripts', 'prose-budget-baseline.json')
const CODES_BASELINE = join(ROOT, 'scripts', 'prose-codes-baseline.json')
// Every file that renders a route or a drawer: the pages, their components, the .tsx helpers in lib
// and the router itself (text walls round 3: App.tsx held a 20-word paragraph no scan saw).
const DIRS = ['apps/admin/src/pages', 'apps/admin/src/components', 'apps/admin/src/lib']
const FILES = ['apps/admin/src/App.tsx', 'apps/admin/src/main.tsx']

/** Over this many words, static body text is a wall (one line at about 11px is ~18 words). */
export const MAX_WORDS = 18

/** Props drawn as body text. Tooltip props (title, hint, content) are not here on purpose. */
export const BODY_PROPS = new Set(['description', 'subtitle', 'sentence', 'detail', 'body', 'message', 'line', 'text', 'lead', 'explanation'])

/** Where long words belong, with why. */
export const ALLOWED_COMPONENTS = new Map([
  ['PageHelp', 'help drawer: read on request'],
  ['HelpPopover', 'help drawer: read on request'],
  ['EmptyState', 'empty state: the one place a first step is explained'],
  ['EmptySectionMessage', 'empty state: the one place a first step is explained'],
  ['PageFirstStep', 'empty state: the one place a first step is explained'],
  ['InfoHint', 'tooltip'],
  ['HelpNote', 'an explanation behind an (i), read on request'],
  ['Tooltip', 'tooltip'],
  ['Details', 'closed disclosure: read on request'],
  ['DeveloperDetails', 'closed disclosure: read on request'],
  ['ConfirmDialog', 'a confirmation must say what will happen'],
  ['LegalCopy', 'legal copy'],
])

/** Components that draw a string in this prop as an (i) tooltip, not as body text. */
export const TOOLTIP_PROPS = new Map([
  ['SettingsList', new Set(['description'])],
])

export const ALLOWED_FILES = new Map([
  ['apps/admin/src/components/ui/page-help.tsx', 'the help drawer itself'],
  ['apps/admin/src/components/ui/help-popover.tsx', 'the help popover itself'],
  ['apps/admin/src/pages/HelpPage.tsx', 'the Help page is reading by design'],
  ['apps/admin/src/pages/TermsPage.tsx', 'legal copy'],
  ['apps/admin/src/pages/PrivacyPage.tsx', 'legal copy'],
])

const wordsIn = (s) => s.replace(/\s+/g, ' ').trim().split(' ').filter((w) => /[A-Za-z]/.test(w)).length

function tagName(node) {
  const opening = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null
  if (!opening) return null
  return opening.tagName.getText()
}

function insideAllowed(node) {
  // A `lead` is the one line a HelpNote keeps on screen: it is body text, not the (i)'s explanation.
  for (let n = node; n; n = n.parent) {
    if (ts.isJsxAttribute(n) && n.name.getText() === 'lead') return false
    if (n !== node && (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n))) {
      const opening = ts.isJsxElement(n) ? n.openingElement : n
      if (node.pos >= opening.pos && node.end <= opening.end) continue
      break
    }
  }
  for (let n = node.parent; n; n = n.parent) {
    const name = tagName(n)
    if (name && ALLOWED_COMPONENTS.has(name.split('.').pop())) return true
    // A closed <details> body is read on request.
    if (name === 'details') return true
  }
  return false
}

/** Static words of a literal: a template counts each `${…}` as one word. */
function literalText(expr) {
  if (!expr) return null
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text
  if (ts.isTemplateExpression(expr)) return [expr.head.text, ...expr.templateSpans.map((s) => `X ${s.literal.text}`)].join('')
  if (ts.isJsxExpression(expr)) return literalText(expr.expression)
  if (ts.isParenthesizedExpression(expr)) return literalText(expr.expression)
  return null
}

/** Findings for one file's source text: [{ line, words, text }]. */
export function findingsIn(source, fileName = 'x.tsx') {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const out = []
  const add = (node, text) => {
    const words = wordsIn(text)
    if (words <= MAX_WORDS || insideAllowed(node)) return
    out.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, words, text: text.replace(/\s+/g, ' ').trim().slice(0, 90) })
  }
  const visit = (node) => {
    if (ts.isJsxElement(node)) {
      const name = tagName(node)
      if (!(name && ALLOWED_COMPONENTS.has(name.split('.').pop()))) {
        // The element's own static text: its JSX text and literal children, nested elements as a gap.
        const text = node.children
          .map((c) => (ts.isJsxText(c) ? c.text : ts.isJsxExpression(c) ? (literalText(c) ?? ' X ') : ' '))
          .join('')
        // An element with no static words of its own (only elements and computed values, e.g. a
        // page root) is layout, not prose: its ' X ' placeholders are not words (2026-12-15: a page
        // root with 34 children read as a 34-word paragraph).
        const ownWords = node.children.some((c) => (ts.isJsxText(c) && /[A-Za-z]/.test(c.text)) || (ts.isJsxExpression(c) && literalText(c) != null))
        if (ownWords) add(node, text)
      }
    }
    if (ts.isJsxAttribute(node) && BODY_PROPS.has(node.name.getText())) {
      const owner = node.parent?.parent ? tagName(ts.isJsxOpeningElement(node.parent.parent) ? node.parent.parent.parent : node.parent.parent) : null
      if (owner && TOOLTIP_PROPS.get(owner.split('.').pop())?.has(node.name.getText()) && ts.isStringLiteral(node.initializer ?? ts.factory.createIdentifier('x'))) {
        ts.forEachChild(node, visit)
        return
      }
      const text = literalText(node.initializer)
      if (text) add(node, text)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

/** Units a person reads without help: these may follow a number. Everything else is spelled out. */
export const CODE_UNITS_ALLOWED = ['ms', 'KB', 'MB', 'GB', 'px', '%']
/** A time unit glued to a number: "7d", "3 h", "2mo". Spell it: "7 days". */
const TIME_CODE = /^\s?(?:d|w|h|mo|y)(?![A-Za-z0-9'’\-/:.[])/
/** "n3", "n 20": spell what was counted ("3 reports"). */
const N_BEFORE = /(?:^|[^A-Za-z0-9])n\s?$/
/** A number written as a code anywhere in a literal. */
const LITERAL_CODES = [
  // Not a class list ("h-5 w-5", "mt-4 w-full"): a unit code is never followed by - / : . or [.
  [/(?<![\w.\-/:[])\d+(?:\.\d+)?\s?(?:d|w|h|mo|y)(?![\w'’\-/:.[])/, 'a time unit as a code'],
  [/(?<![\w])n\s?\d[\d,]*(?![\w])/, 'an "n" count'],
  [/\bp(?:50|75|90|95|99)\b/, 'a percentile code'],
]

function optedOut(sf, node) {
  const start = node.getFullStart()
  const ranges = ts.getLeadingCommentRanges(sf.text, start) ?? []
  if (ranges.some((r) => /mushi-mushi-allowlist:/.test(sf.text.slice(r.pos, r.end)))) return true
  // The comment may sit above the statement or JSX attribute that holds the literal.
  for (let n = node.parent, i = 0; n && i < 4; n = n.parent, i++) {
    const rs = ts.getLeadingCommentRanges(sf.text, n.getFullStart()) ?? []
    if (rs.some((r) => /mushi-mushi-allowlist:/.test(sf.text.slice(r.pos, r.end)))) return true
  }
  return false
}

/** Unit codes in one file's source: [{ line, text, what }]. */
export function codeFindingsIn(source, fileName = 'x.tsx') {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.TSX)
  const out = []
  const add = (node, text, what) => {
    if (optedOut(sf, node)) return
    out.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: text.replace(/\s+/g, ' ').trim().slice(0, 60), what })
  }
  const literal = (node, text) => {
    for (const [re, what] of LITERAL_CODES) if (re.test(text)) return add(node, text, what)
  }
  const visit = (node) => {
    // Import paths, keys and type-level strings are not text anyone reads.
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isLiteralTypeNode(node)) return
    // Class lists are not text anyone reads.
    if (ts.isJsxAttribute(node) && /^(?:className|class)$/.test(node.name.getText())) return
    if (ts.isTemplateExpression(node)) {
      const parts = [node.head.text, ...node.templateSpans.map((x) => x.literal.text)]
      // One finding per template: the glued unit if there is one, else a code in its words.
      let glued = null
      for (let i = 0; i < node.templateSpans.length && !glued; i++) {
        if (TIME_CODE.test(parts[i + 1])) glued = 'a time unit glued to a number'
        else if (N_BEFORE.test(parts[i])) glued = 'an "n" count'
      }
      if (glued) add(node, node.getText(sf), glued)
      else literal(node, parts.join('1'))
    } else if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && !ts.isPropertyAssignment(node.parent) && !ts.isElementAccessExpression(node.parent)) {
      literal(node, node.text)
    } else if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      const kids = node.children
      for (let i = 1; i < kids.length; i++) {
        if (ts.isJsxExpression(kids[i - 1]) && kids[i - 1].expression && ts.isJsxText(kids[i]) && TIME_CODE.test(kids[i].text)) add(kids[i], `{…}${kids[i].text}`, 'a time unit glued to a number')
        if (ts.isJsxExpression(kids[i]) && kids[i].expression && ts.isJsxText(kids[i - 1]) && N_BEFORE.test(kids[i - 1].text)) add(kids[i - 1], `${kids[i - 1].text}{…}`, 'an "n" count')
      }
      for (const k of kids) if (ts.isJsxText(k)) literal(k, k.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

function listSource(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) listSource(p, acc)
    else if (/\.tsx?$/.test(p) && !/\.(test|spec|stories)\.tsx?$/.test(p) && !p.endsWith('.d.ts')) acc.push(p)
  }
  return acc
}

/** Every file's unit codes, keyed by repo-relative path. */
export function scanCodes(root = ROOT) {
  const result = new Map()
  for (const d of DIRS) {
    for (const file of [...listSource(join(root, d)), ...(d === DIRS[0] ? FILES.map((f) => join(root, f)) : [])]) {
      const rel = relative(root, file).split('\\').join('/')
      if (ALLOWED_FILES.has(rel)) continue
      const found = codeFindingsIn(readFileSync(file, 'utf8'), rel)
      if (found.length) result.set(rel, found)
    }
  }
  return result
}

function listTsx(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) listTsx(p, acc)
    else if (p.endsWith('.tsx') && !/\.(test|spec|stories)\.tsx$/.test(p)) acc.push(p)
  }
  return acc
}

/** Every file's findings, keyed by repo-relative path (allowed files left out). */
export function scan(root = ROOT) {
  const result = new Map()
  for (const d of DIRS) {
    for (const file of [...listTsx(join(root, d)), ...(d === DIRS[0] ? FILES.map((f) => join(root, f)) : [])]) {
      const rel = relative(root, file).split('\\').join('/')
      if (ALLOWED_FILES.has(rel)) continue
      const found = findingsIn(readFileSync(file, 'utf8'), rel)
      if (found.length) result.set(rel, found)
    }
  }
  return result
}

/** Compare a scan with the baseline: what grew, what is new, what shrank. */
export function compare(found, baseline) {
  const over = []
  const shrunk = []
  for (const [file, list] of found) {
    const was = baseline[file]
    if (was === undefined || list.length > was) over.push({ file, was: was ?? 0, now: list.length, list })
    else if (list.length < was) shrunk.push({ file, was, now: list.length })
  }
  for (const [file, was] of Object.entries(baseline)) if (!found.has(file) && was > 0) shrunk.push({ file, was, now: 0 })
  return { over, shrunk }
}

/** The ratchet's only write: every count may go down, never up, and no file is added. */
export function shrinkBaseline(found, baseline) {
  const next = {}
  for (const [file, was] of Object.entries(baseline)) {
    const now = found.get(file)?.length ?? 0
    if (now > 0) next[file] = Math.min(was, now)
  }
  return next
}

function main() {
  const found = scan()
  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'))
  const codes = scanCodes()
  const codesBaseline = JSON.parse(readFileSync(CODES_BASELINE, 'utf8'))
  if (process.argv.includes('--update')) {
    writeFileSync(BASELINE, `${JSON.stringify(shrinkBaseline(found, baseline), null, 2)}\n`)
    writeFileSync(CODES_BASELINE, `${JSON.stringify(shrinkBaseline(codes, codesBaseline), null, 2)}\n`)
    console.log('prose-budget: baselines rewritten (counts can only go down).')
    return
  }
  const codeCheck = compare(codes, codesBaseline)
  if (codeCheck.over.length) {
    console.error(`✗ prose-budget: a unit code where words belong. Spell it ("7 days", "3 reports", "95th percentile"); only ${CODE_UNITS_ALLOWED.join(', ')} may follow a number.`)
    for (const o of codeCheck.over) {
      console.error(`  ${o.file}: ${o.now} (baseline ${o.was})`)
      for (const f of o.list) console.error(`    :${f.line}  ${f.what}  "${f.text}"`)
    }
    process.exit(1)
  }
  const { over, shrunk } = compare(found, baseline)
  const total = [...found.values()].reduce((n, l) => n + l.length, 0)
  if (over.length) {
    console.error(`✗ prose-budget: body text over ${MAX_WORDS} words. Make it a mark, a chip or a bar, move it into a tooltip (InfoHint) or help, or cut it.`)
    for (const o of over) {
      console.error(`  ${o.file}: ${o.now} (baseline ${o.was})`)
      for (const f of o.list) console.error(`    :${f.line}  ${f.words} words  "${f.text}"`)
    }
    process.exit(1)
  }
  const codeTotal = [...codes.values()].reduce((n, l) => n + l.length, 0)
  const anyShrunk = shrunk.length + codeCheck.shrunk.length
  console.log(`✓ prose-budget: ${total} known findings in ${found.size} files and ${codeTotal} known unit codes, none new.${anyShrunk ? ` ${anyShrunk} file(s) shrank: run node scripts/check-prose-budget.mjs --update to lock it in.` : ''}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
