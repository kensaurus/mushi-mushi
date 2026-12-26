/**
 * FILE: packages/server/supabase/functions/_shared/pr-check-rules.ts
 * PURPOSE: The static rules of "Mushi check" (ADR 0116), run on every pull
 *          request of a connected repo. They read what a person will see and
 *          what a change can destroy, not whether the code works:
 *
 *            easy to understand
 *              duplicate-sentence   the same sentence twice in one screen file
 *              raw-identifier       an id, hash, snake_case key, API path or
 *                                   ERROR_CODE shown to people outside a
 *                                   details / developer-details / code element
 *              status-vocabulary    two words for one status in one file
 *                                   (Working and Healthy)
 *              box-in-box           a framed box opened inside another
 *            destructive actions
 *              destructive-preselected  a Delete/Remove/Drop… control whose
 *                                   selection starts ticked
 *              destructive-no-confirm   … whose file never asks first
 *              cross-app-ddl        code (not a migration) that builds DROP /
 *                                   TRUNCATE / DELETE FROM statements to run
 *                                   on a database, which may back other apps
 *
 *          A rule fires only on a line the pull request added (or, for a
 *          selection that starts ticked, when the PR added either the control
 *          or the state). The whole head file is read for context: nesting,
 *          the other copy of a sentence, a confirm step elsewhere in the file.
 *
 * Patches and files are written by whoever opened the PR: they are matched
 * against fixed patterns here, never run or rendered. Pure: no I/O, no Deno
 * globals, so vitest and scripts/mushi-check-diff.mjs import it directly.
 */


import type { PrRuleHit, PrRuleId } from './pr-check-types.ts'
import { RAW_ID_PATTERNS, sentenceKey, STATUS_SYNONYMS } from './comprehension-rules.ts'
export type { PrRuleHit, PrRuleId }

export type PrRuleGroup = 'comprehension' | 'destructive'

export const RULE_GROUP: Readonly<Record<PrRuleId, PrRuleGroup>> = {
  'duplicate-sentence': 'comprehension',
  'raw-identifier': 'comprehension',
  'status-vocabulary': 'comprehension',
  'box-in-box': 'comprehension',
  'destructive-preselected': 'destructive',
  'destructive-no-confirm': 'destructive',
  'cross-app-ddl': 'destructive',
}


export interface PrCheckFile {
  filename: string
  /** GitHub's file status ('added', 'modified', 'removed', 'renamed'); absent = modified. */
  status?: string
  /** Unified diff from GitHub; null when it sent none (binary, too large). */
  patch: string | null
  /** The whole file at the PR head; null when it was not read (the patch's new side is used). */
  head: string | null
  /** The path before a rename (GitHub's previous_filename); bug guards follow it (ADR 0129). */
  previous_filename?: string | null
  /** Lines added plus removed, as GitHub counts them (0 for a pure rename, which has no patch). */
  changes?: number | null
}

// ─────────────────────────────────────────────────────────────────────────────
// Which files
// ─────────────────────────────────────────────────────────────────────────────

/** A test folder anywhere in the path, or a test/spec/story file name. */
const TEST_DIR = /(?:^|\/)(?:__tests__|__mocks__|tests?|e2e|fixtures|stories)\//i
const TEST_FILE = /\.(?:test|spec|stories)\.[cm]?[jt]sx?$/i
const TEST_PATH = { test: (path: string): boolean => TEST_DIR.test(path) || TEST_FILE.test(path) }
/** Screen code the JSX/HTML scanner can read. */
const SCREEN_CODE = /\.(tsx|jsx|vue|svelte|astro|html|mdx)$/i
/** Source code that can run against a database at runtime (migrations excluded). */
const RUNTIME_CODE = /\.([cm]?[jt]sx?|py|go|rb|php)$/i
const MIGRATION_PATH = /(^|\/)(migrations?|migrate|seeds?|db\/schema)(\/|$)|\.sql$/i

export function isScreenCode(path: string): boolean {
  return SCREEN_CODE.test(path) && !TEST_PATH.test(path)
}

export function isRuntimeCode(path: string): boolean {
  return RUNTIME_CODE.test(path) && !TEST_PATH.test(path) && !MIGRATION_PATH.test(path)
}

// ─────────────────────────────────────────────────────────────────────────────
// The patch: which head lines were added
// ─────────────────────────────────────────────────────────────────────────────

/** Head line numbers the patch added, and the patch's new side (line number → text) for files not read. */
export function addedLines(patch: string): { added: Set<number>; newSide: Map<number, string> } {
  const added = new Set<number>()
  const newSide = new Map<number, string>()
  let n = 0
  let inHunk = false
  for (const raw of patch.split('\n')) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
    if (h) { n = Number(h[1]); inHunk = true; continue }
    if (!inHunk || raw.startsWith('\\')) continue
    if (raw.startsWith('-')) continue
    if (raw.startsWith('+')) { added.add(n); newSide.set(n, raw.slice(1)); n++; continue }
    newSide.set(n, raw.startsWith(' ') ? raw.slice(1) : raw)
    n++
  }
  return { added, newSide }
}

/** The text to scan: the head file, or the patch's new side with blank lines for the gaps. */
function sourceOf(f: PrCheckFile, newSide: Map<number, string>): string {
  if (f.head !== null) return f.head
  const last = Math.max(0, ...newSide.keys())
  const out: string[] = []
  for (let i = 1; i <= last; i++) out.push(newSide.get(i) ?? '')
  return out.join('\n')
}

// ─────────────────────────────────────────────────────────────────────────────
// A small JSX / HTML scanner: elements with their ancestors, text, strings
// ─────────────────────────────────────────────────────────────────────────────

export interface ScanElement {
  name: string
  attrs: string
  line: number
}

export interface ScanText {
  kind: 'text' | 'expr' | 'string' | 'attr'
  /** Text node, `{expression}` source, string literal value, or attribute value. */
  value: string
  /** The attribute's name for kind 'attr' (and for a string literal inside an attribute expression). */
  attr: string | null
  line: number
  /** Enclosing elements, outermost first. */
  stack: readonly ScanElement[]
  /** For a string literal: the code character before it (`?` `:` `{` mean it is shown; `(` `,` mean an argument). */
  before?: string
}

export interface ScanResult {
  opens: Array<ScanElement & { stack: readonly ScanElement[] }>
  texts: ScanText[]
  /** False when the scanner lost its place (unbalanced tags): rules that need nesting then stay quiet. */
  balanced: boolean
}

const TAG_START = /[A-Za-z>]/
const RAW_TEXT_TAG = /^(script|style)$/
const IDENT = /[\w$]/
/** After one of these (or a keyword below), `<` starts an element; after an identifier it is a comparison or a generic. */
const BEFORE_TAG = new Set(['(', ',', '=', '?', ':', '&', '|', '{', '}', '>', ';', '[', '!', '\n', ''])
const KEYWORDS_BEFORE_TAG = /(?:^|[^\w$])(return|yield|default|case|in|of|else|do)$/
const BEFORE_REGEX = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '\n', ''])

function lineAt(starts: number[], i: number): number {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid]! <= i) lo = mid
    else hi = mid - 1
  }
  return lo + 1
}

/**
 * Scan JSX/TSX (and plain HTML) well enough to know, for each piece of text a
 * person may see, which elements enclose it. Not a parser: when it loses its
 * place it says so (`balanced: false`) rather than guess.
 */
export function scanMarkup(src: string): ScanResult {
  const starts = [0]
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1)
  const opens: ScanResult['opens'] = []
  const texts: ScanText[] = []
  const stack: ScanElement[] = []
  // Modes: 'js' (code), 'children' (between an element's tags). `braces` counts { } of an expression container.
  const modes: Array<{ mode: 'js' | 'children'; braces: number }> = [{ mode: 'js', braces: 0 }]
  let balanced = true
  let i = 0
  let prevSig = ''
  const top = () => modes[modes.length - 1]!
  const prevWord = (at: number) => {
    let j = at - 1
    while (j >= 0 && /[ \t\r]/.test(src[j]!)) j--
    const end = j + 1
    while (j >= 0 && IDENT.test(src[j]!)) j--
    return src.slice(Math.max(0, j - 1), end)
  }

  const readString = (q: string, from: number): { value: string; end: number } => {
    let j = from + 1
    let value = ''
    while (j < src.length) {
      const ch = src[j]!
      if (ch === '\\') { value += src[j + 1] ?? ''; j += 2; continue }
      if (q === '`' && ch === '$' && src[j + 1] === '{') {
        // Skip the interpolation, keeping a placeholder.
        let depth = 1
        j += 2
        while (j < src.length && depth > 0) {
          if (src[j] === '{') depth++
          else if (src[j] === '}') depth--
          j++
        }
        value += '…'
        continue
      }
      if (ch === q) return { value, end: j + 1 }
      if (q !== '`' && ch === '\n') return { value, end: j }
      value += ch
      j++
    }
    return { value, end: j }
  }

  /** Parse an element tag at `<`; returns where it ends, or null when it is not a tag. */
  const readTag = (at: number): { name: string; attrs: string; closing: boolean; selfClosing: boolean; end: number } | null => {
    let j = at + 1
    const closing = src[j] === '/'
    if (closing) j++
    const nameStart = j
    while (j < src.length && /[\w$.:-]/.test(src[j]!)) j++
    const name = src.slice(nameStart, j)
    if (!closing && !name && src[j] !== '>') return null
    // A generic arrow function's type parameters (`<K extends string>(…) =>`, `<T,>(…)`), not an element.
    if (!closing && name && (/^\s+extends\b/.test(src.slice(j, j + 12)) || src[j] === ',')) return null
    // A generic component (`<DataTable<Row> …>`): skip its type arguments.
    if (name && src[j] === '<') {
      let angle = 0
      do {
        if (src[j] === '<') angle++
        else if (src[j] === '>') angle--
        j++
      } while (j < src.length && angle > 0)
    }
    const attrStart = j
    let depth = 0
    while (j < src.length) {
      const ch = src[j]!
      if (depth === 0 && (ch === '"' || ch === "'")) { j = readString(ch, j).end; continue }
      if (depth > 0 && (ch === '"' || ch === "'" || ch === '`')) { j = readString(ch, j).end; continue }
      if (ch === '{') depth++
      else if (ch === '}') depth--
      else if (depth === 0 && ch === '>') {
        const selfClosing = src[j - 1] === '/'
        return { name, attrs: src.slice(attrStart, selfClosing ? j - 1 : j), closing, selfClosing, end: j + 1 }
      }
      j++
    }
    return null
  }

  /** Attribute values of a tag, with string literals inside `{…}` values. */
  const attrTexts = (attrs: string, line: number, at: readonly ScanElement[]) => {
    const re = /(?<![\w:-])([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(attrs))) {
      const attr = m[1]!
      if (m[2] !== undefined || m[3] !== undefined) {
        texts.push({ kind: 'attr', value: m[2] ?? m[3] ?? '', attr, line, stack: at })
        continue
      }
      // A {…} value: its string literals.
      let k = re.lastIndex
      let depth = 1
      while (k < attrs.length && depth > 0) {
        const ch = attrs[k]!
        if (ch === '"' || ch === "'" || ch === '`') {
          let e = k + 1
          let v = ''
          while (e < attrs.length && attrs[e] !== ch) { v += attrs[e] === '\\' ? attrs[++e] ?? '' : attrs[e]; e++ }
          texts.push({ kind: 'attr', value: v.replace(/\$\{[^}]*\}/g, '…'), attr, line, stack: at })
          k = e + 1
          continue
        }
        if (ch === '{') depth++
        else if (ch === '}') depth--
        k++
      }
      re.lastIndex = k
    }
  }

  /** A <script> or <style> body is code or CSS, never text a person reads: skip to its end tag. */
  const skipRawText = (name: string, from: number): number => {
    const end = src.toLowerCase().indexOf(`</${name.toLowerCase()}`, from)
    if (end < 0) return src.length
    const close = src.indexOf('>', end)
    return close < 0 ? src.length : close + 1
  }

  while (i < src.length) {
    const m = top()
    const ch = src[i]!
    if (m.mode === 'children') {
      if (ch === '{') {
        // An expression container: its source (one level) is recorded, then code mode until its }.
        let k = i + 1
        let depth = 1
        while (k < src.length && depth > 0) {
          if (src[k] === '{') depth++
          else if (src[k] === '}') depth--
          if (depth > 0) k++
        }
        const expr = src.slice(i + 1, k).trim()
        if (expr && !expr.startsWith('/*')) texts.push({ kind: 'expr', value: expr, attr: null, line: lineAt(starts, i), stack: [...stack] })
        modes.push({ mode: 'js', braces: 1 })
        i++
        prevSig = '{'
        continue
      }
      if (ch === '<' && (TAG_START.test(src[i + 1] ?? '') || src[i + 1] === '/')) {
        const tag = readTag(i)
        if (!tag) { i++; continue }
        const line = lineAt(starts, i)
        if (tag.closing) {
          stack.pop()
          modes.pop()
          if (modes.length === 0) { balanced = false; modes.push({ mode: 'js', braces: 0 }) }
        } else {
          const el = { name: tag.name, attrs: tag.attrs, line }
          opens.push({ ...el, stack: [...stack] })
          attrTexts(tag.attrs, line, [...stack, el])
          if (RAW_TEXT_TAG.test(tag.name) && !tag.selfClosing) { i = skipRawText(tag.name, tag.end); prevSig = '>'; continue }
          if (!tag.selfClosing) { stack.push(el); modes.push({ mode: 'children', braces: 0 }) }
        }
        i = tag.end
        prevSig = '>'
        continue
      }
      // Text up to the next tag or expression (a `<` that starts no tag, as in "a < b", is text).
      let k = ch === '<' ? i + 1 : i
      while (k < src.length && src[k] !== '<' && src[k] !== '{') k++
      const raw = src.slice(i, k)
      const value = raw.replace(/\s+/g, ' ').trim()
      if (value) {
        const lead = raw.length - raw.trimStart().length
        texts.push({ kind: 'text', value, attr: null, line: lineAt(starts, i + lead), stack: [...stack] })
      }
      i = k
      continue
    }

    // Code mode.
    if (ch === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue }
    if (ch === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 2; continue }
    if (ch === '"' || ch === "'" || ch === '`') {
      const s = readString(ch, i)
      texts.push({ kind: 'string', value: s.value, attr: null, line: lineAt(starts, i), stack: [...stack], before: prevSig })
      i = s.end
      prevSig = 'a'
      continue
    }
    if (ch === '/' && BEFORE_REGEX.has(prevSig)) {
      // A regex literal: skip to its closing slash (outside a class).
      let k = i + 1
      let inClass = false
      while (k < src.length && src[k] !== '\n') {
        if (src[k] === '\\') { k += 2; continue }
        if (src[k] === '[') inClass = true
        else if (src[k] === ']') inClass = false
        else if (src[k] === '/' && !inClass) break
        k++
      }
      i = k + 1
      prevSig = 'a'
      continue
    }
    if (ch === '{') { m.braces++; i++; prevSig = '{'; continue }
    if (ch === '}') {
      m.braces--
      if (m.braces <= 0 && modes.length > 1) {
        modes.pop()
        i++
        prevSig = '}'
        continue
      }
      i++
      prevSig = '}'
      continue
    }
    if (ch === '<' && (TAG_START.test(src[i + 1] ?? '')) && (BEFORE_TAG.has(prevSig) || KEYWORDS_BEFORE_TAG.test(prevWord(i)))) {
      const tag = readTag(i)
      if (tag && !tag.closing) {
        const line = lineAt(starts, i)
        const el = { name: tag.name, attrs: tag.attrs, line }
        opens.push({ ...el, stack: [...stack] })
        attrTexts(tag.attrs, line, [...stack, el])
        if (RAW_TEXT_TAG.test(tag.name) && !tag.selfClosing) { i = skipRawText(tag.name, tag.end); prevSig = '>'; continue }
        if (!tag.selfClosing) { stack.push(el); modes.push({ mode: 'children', braces: 0 }) }
        i = tag.end
        prevSig = '>'
        continue
      }
    }
    if (!/\s/.test(ch)) prevSig = IDENT.test(ch) ? 'a' : ch
    else if (ch === '\n' && prevSig === '') prevSig = '\n'
    i++
  }
  if (stack.length > 0) balanced = false
  return { opens, texts, balanced }
}

// ─────────────────────────────────────────────────────────────────────────────
// Rules
// ─────────────────────────────────────────────────────────────────────────────

function cut(s: string): string {
  const t = s.trim()
  return t.length > 160 ? `${t.slice(0, 159)}…` : t
}

/** Elements whose contents are meant to show technical values. */
const TECH_CONTAINER = /^(details|summary|code|pre|kbd|samp|var|DeveloperDetails|Details|Disclosure\w*|DisclosurePanel|CodeValue|CodeBlock|Code|InlineCode|CopyButton|CopyField)$/
/** Attributes a person reads on screen. aria-* and alt are spoken copies of what is visible, so they may repeat it. */
const VISIBLE_ATTR = /^(title|placeholder|label|description|purpose|detail|hint|message|emptyText|helperText|subtitle|heading|caption|summary|text|tooltip|confirmLabel|confirmText)$/

const inTechContainer = (stack: readonly ScanElement[]) => stack.some((e) => TECH_CONTAINER.test(e.name))
const inSrOnly = (stack: readonly ScanElement[]) => stack.some((e) => /\bsr-only\b/.test(e.attrs))

/** Shown as it is, not passed to a function: `{ok ? 'Saved' : 'Not saved'}`, `{ label: 'Saved' }`. */
const SHOWN_AFTER = new Set(['?', ':', '{', '&', '|', '>'])

/** Is this piece of text something a person sees in the page? */
function visible(t: ScanText): boolean {
  if (t.kind === 'text') return true
  if (t.kind === 'attr') return t.attr !== null && VISIBLE_ATTR.test(t.attr)
  return t.kind === 'string' && t.stack.length > 0 && SHOWN_AFTER.has(t.before ?? '')
}



/** A top-level declaration (`function X`, `const X = …`) starts at column 0: line → the declaration's first line. */
export function declarationOf(lines: readonly string[]): (line: number) => number {
  const starts: number[] = []
  lines.forEach((l, i) => {
    if (/^(export\s+)?(default\s+)?(async\s+)?(function\b|const\s|let\s|class\s)/.test(l)) starts.push(i + 1)
  })
  return (line) => {
    let d = 0
    for (const s of starts) {
      if (s > line) break
      d = s
    }
    return d
  }
}

function duplicateSentences(file: string, scan: ScanResult, added: Set<number>, lines: string[]): PrRuleHit[] {
  const declOf = declarationOf(lines)
  const seen = new Map<string, Array<{ line: number; decl: number; root: number }>>()
  for (const t of scan.texts) {
    // A hover title repeating a disabled reason is not a second sentence on the page.
    // Field labels repeat across separate forms by design.
    if (!visible(t) || inSrOnly(t.stack) || (t.kind === 'attr' && /^(title|tooltip|label|placeholder)$/.test(t.attr ?? ''))) continue
    const s = sentenceKey(t.value)
    if (!s) continue
    const at = seen.get(s) ?? []
    at.push({ line: t.line, decl: declOf(t.line), root: t.stack[0]?.line ?? t.line })
    seen.set(s, at)
  }
  // Two copies are on one screen when they share a tree, or sit in two components. Two trees of ONE
  // component are alternatives (`if (phone) return <ul…>; return <table…>`): only one renders.
  const together = (a: { decl: number; root: number }, b: { decl: number; root: number }) => a.root === b.root || a.decl !== b.decl
  const hits: PrRuleHit[] = []
  for (const [s, at] of seen) {
    if (at.length < 2) continue
    const fresh = at.find((o) => added.has(o.line) && at.some((p) => p !== o && together(o, p)))
    if (fresh === undefined) continue
    const other = at.find((p) => p !== fresh && together(fresh, p))!.line
    hits.push({
      rule: 'duplicate-sentence',
      file,
      line: fresh.line,
      text: cut(lines[fresh.line - 1] ?? s),
      message: `Says the same sentence twice ("${cut(s).slice(0, 80)}", also on line ${other}). Say it once.`,
    })
  }
  return hits
}

/** `{row.id}`, `{f.ruleId}`, `{run.headSha.slice(0, 7)}`: a raw id rendered as a child. */
const RAW_EXPR_TAIL = /(?:^|\.)(id|uuid|sha|hash|ruleId|rule_id|\w+Id|\w+_id|\w+Sha|\w+Uuid|\w+Key|\w+_key)$/

function rawIdentifiers(file: string, scan: ScanResult, added: Set<number>, lines: string[]): PrRuleHit[] {
  const hits: PrRuleHit[] = []
  for (const t of scan.texts) {
    if (!added.has(t.line) || inTechContainer(t.stack) || inSrOnly(t.stack)) continue
    let what: string | null = null
    if (t.kind === 'text') {
      what = RAW_ID_PATTERNS.find((r) => r.re.test(t.value))?.what ?? null
    } else if (t.kind === 'expr') {
      const bare = t.value.replace(/\.(slice|substring|substr)\([^)]*\)$/, '').replace(/\?\./g, '.').replace(/!$/, '')
      // A whole literal shown as a child (`{'live_only'}`); a key passed to a function (`{t('a_b')}`) is not shown.
      const literal = /^(['"`])([^'"`]*)\1$/.exec(t.value.trim())?.[2] ?? null
      if (literal !== null && (/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(literal) || /^[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+$/.test(literal))) what = 'a raw key'
      else if (/^[\w$.]+$/.test(bare) && RAW_EXPR_TAIL.test(bare)) what = `a raw value (${bare})`
    }
    if (!what) continue
    hits.push({
      rule: 'raw-identifier',
      file,
      line: t.line,
      text: cut(lines[t.line - 1] ?? t.value),
      message: `Shows ${what} to people. Say it in words, show it as code, or move it into a developer-details disclosure.`,
    })
  }
  return hits
}


function statusVocabulary(file: string, scan: ScanResult, added: Set<number>, lines: string[]): PrRuleHit[] {
  const hits: PrRuleHit[] = []
  for (const g of STATUS_SYNONYMS) {
    const used = new Map<string, number[]>()
    for (const t of scan.texts) {
      if (!visible(t) && t.kind !== 'string') continue
      const v = t.value.trim()
      if (!g.words.includes(v)) continue
      const at = used.get(v) ?? []
      at.push(t.line)
      used.set(v, at)
    }
    if (used.size < 2) continue
    const fresh = [...used.values()].flat().find((l) => added.has(l))
    if (fresh === undefined) continue
    const words = [...used.keys()]
    hits.push({
      rule: 'status-vocabulary',
      file,
      line: fresh,
      text: cut(lines[fresh - 1] ?? ''),
      message: `Says one status ${words.length} ways (${words.map((w) => `"${w}"`).join(', ')}). Use one word for "${g.state}".`,
    })
  }
  return hits
}

const LAYOUT_TAG = /^(div|section|article|aside|ul|ol|li|form|fieldset|header|footer|main|nav)$/
const BOX_COMPONENT = /^(Callout|Well)$/
const CLS_EDGE = '(?:^|[\\s"\'`{(])'
const CLS_END = '(?=[\\s"\'`})]|$)'
/** A full border (not a single-side rule like border-t), rounded corners larger than a chip's, and padding. */
const FULL_BORDER = new RegExp(`${CLS_EDGE}border(?:-[0-9])?${CLS_END}`)
const BOX_ROUNDED = new RegExp(`${CLS_EDGE}rounded(?:-(?:md|lg|xl|2xl|3xl|card))?${CLS_END}`)
const PADDED = new RegExp(`${CLS_EDGE}p[xy]?-(?:[1-9]|\\[)`)

/** An element that draws a frame: a padded layout tag with a full border and rounded corners, or a framed component. */
export function isBox(el: ScanElement): boolean {
  if (BOX_COMPONENT.test(el.name)) return true
  if (el.name === 'ContainedBlock') return /\bboxed\b/.test(el.attrs)
  if (!LAYOUT_TAG.test(el.name)) return false
  const cls = /class(?:Name)?\s*=/.test(el.attrs) ? el.attrs : ''
  return FULL_BORDER.test(cls) && BOX_ROUNDED.test(cls) && PADDED.test(cls)
}

function boxInBox(file: string, scan: ScanResult, added: Set<number>, lines: string[]): PrRuleHit[] {
  if (!scan.balanced) return []
  const hits: PrRuleHit[] = []
  for (const el of scan.opens) {
    if (!isBox(el)) continue
    const outer = [...el.stack].reverse().find(isBox)
    if (!outer) continue
    if (!added.has(el.line) && !added.has(outer.line)) continue
    hits.push({
      rule: 'box-in-box',
      file,
      line: added.has(el.line) ? el.line : outer.line,
      text: cut(lines[el.line - 1] ?? ''),
      message: `A framed box inside another framed box (line ${outer.line}). Use one frame, or rows split by a hairline.`,
    })
  }
  return hits
}

const DESTRUCTIVE_LABEL = /^(Delete|Remove|Drop|Revoke|Wipe|Purge|Erase|Destroy|Discard|Uninstall|Deactivate)\b/
/** Elements that act: a label inside one (or one level below it) names what the control does. */
const CONTROL = /^(button|Btn|Button|IconButton|MenuItem|DropdownMenuItem|ActionPill|a|Link|input|Checkbox|Switch|Toggle)$/
/** An onClick that sends the destructive request itself, with no step in between. */
const DIRECT_MUTATION = /onClick=\{[^]*?(apiFetch|apiFetchMutate|\bfetch\(|\.delete\(|\.rpc\(|\.from\(|\bmutate\w*\(|\.invoke\(|\b(?:delete|remove|drop|revoke|purge|wipe)\w*\()/
const CONFIRM_STEP = /confirm|alertdialog|AlertDialog|areYouSure|are you sure|\bUndo\b|undo\(|typeToConfirm/i
/** A selection or flag the destructive action acts on. */
const DESTRUCTIVE_STATE_NAME = /remove|delete|drop|purge|wipe|revoke|erase|toRemove|selected|picked|chosen|ticked|checked/i

/** Does this `useState(...)` start with something chosen? `new Set()` / `[]` / `false` start empty. */
export function startsChosen(init: string): boolean {
  const v = init.trim().replace(/^\(\)\s*=>\s*/, '').trim()
  if (/^true$/.test(v)) return true
  const set = /^new (?:Set|Map)(?:<[^>]*>)?\(([\s\S]*)\)$/.exec(v)
  if (set) {
    const arg = set[1]!.trim()
    return arg !== '' && arg !== '[]' && arg !== 'undefined' && arg !== 'null'
  }
  const arr = /^\[([\s\S]*)\]$/.exec(v)
  if (arr) return arr[1]!.trim() !== ''
  return false
}

/** `const [remove, setRemove] = useState<…>(…)`, on one line. */
const USE_STATE = /const\s*\[\s*([\w$]+)\s*,\s*set[\w$]*\s*\]\s*=\s*(?:React\.)?useState\s*(?:<.*?>)?\s*\(([\s\S]*)\)\s*;?\s*$/

function destructiveControls(file: string, scan: ScanResult, added: Set<number>, src: string, lines: string[]): PrRuleHit[] {
  // A destructive label on a control (its text, a shown string, or its aria-label / label).
  const controlOf = (t: ScanText): ScanElement | null => t.stack.slice(-2).reverse().find((e) => CONTROL.test(e.name)) ?? null
  const labels = scan.texts.filter((t) => {
    const labelled = t.kind === 'text' || (t.kind === 'string' && visible(t)) || (t.kind === 'attr' && /^(aria-label|label|confirmLabel)$/.test(t.attr ?? ''))
    return labelled && DESTRUCTIVE_LABEL.test(t.value.trim()) && controlOf(t) !== null
  })
  if (labels.length === 0) return []
  const freshLabel = labels.find((t) => added.has(t.line))
  // The no-confirm rule needs a control that sends the request on click.
  const direct = labels.find((t) => added.has(t.line) && DIRECT_MUTATION.test(controlOf(t)!.attrs))
  const hits: PrRuleHit[] = []

  // A selection that starts ticked.
  lines.forEach((l, idx) => {
    const n = idx + 1
    const m = USE_STATE.exec(l)
    const preTicked = m && DESTRUCTIVE_STATE_NAME.test(m[1]!) && startsChosen(m[2]!)
    const defaultChecked = /\bdefaultChecked(?!\s*=\s*\{?\s*false)/.test(l)
    if (!preTicked && !defaultChecked) return
    if (!added.has(n) && !freshLabel) return
    hits.push({
      rule: 'destructive-preselected',
      file,
      line: n,
      text: cut(l),
      message: `"${cut(labels[0]!.value).slice(0, 40)}" acts on a selection that starts ticked${m ? ` (${m[1]})` : ''}. Start it empty: a person ticks what to destroy.`,
    })
  })

  // No step that asks first: the click itself sends the request.
  if (direct && !CONFIRM_STEP.test(src)) {
    hits.push({
      rule: 'destructive-no-confirm',
      file,
      line: direct.line,
      text: cut(lines[direct.line - 1] ?? direct.value),
      message: `"${cut(direct.value).slice(0, 40)}" destroys something on one click and nothing asks first. Confirm it, and say what and where (which app, which project).`,
    })
  }
  return hits
}

/** DDL or a bulk delete written in a string, in code that runs at runtime. */
const DDL_IN_STRING = /['"`][^'"`]*\b(drop\s+(?:policy|function|table|trigger|view|schema|index|type|role)|truncate\s+(?:table\s+)?[\w."]|delete\s+from)\b/i

function crossAppDdl(f: PrCheckFile, added: Set<number>, newSide: Map<number, string>): PrRuleHit[] {
  const hits: PrRuleHit[] = []
  for (const n of [...added].sort((a, b) => a - b)) {
    const l = newSide.get(n) ?? ''
    if (/^\s*(\/\/|\*|#)/.test(l)) continue
    const m = DDL_IN_STRING.exec(l)
    if (!m) continue
    // A string handed to RegExp is a pattern that reads SQL, not SQL that runs (sieve S-r8-2: a
    // migration-safety rule's `new RegExp(\`^drop table …\`)`), also when `RegExp(` ends the line above.
    if (/\bRegExp\s*\([^)]*$/.test(l.slice(0, m.index)) || /\bRegExp\s*\(\s*$/.test((newSide.get(n - 1) ?? '').trimEnd())) continue
    // Likewise a string only matched against SQL it reads (`.startsWith('drop table ')`, `.test(`, `.includes(`).
    if (/\.(?:test|exec|match|matchAll|search|startsWith|includes)\(\s*$/.test(l.slice(0, m.index))) continue
    hits.push({
      rule: 'cross-app-ddl',
      file: f.filename,
      line: n,
      text: cut(l),
      message: `Builds "${m[1]!.toUpperCase().replace(/\s+/g, ' ')}" to run on a database. One database can back several apps or projects: scope it to this app's own objects and show that scope before it runs.`,
    })
  }
  return hits.slice(0, 5)
}

// ─────────────────────────────────────────────────────────────────────────────
// All rules on a change
// ─────────────────────────────────────────────────────────────────────────────

export interface PrRulesResult {
  hits: PrRuleHit[]
  /** Screen files whose diff GitHub did not send: not checked. */
  unread: string[]
  /** Screen files read but whose markup the scanner could not follow (nesting rules skipped). */
  unbalanced: string[]
}

export function prRuleHits(files: readonly PrCheckFile[]): PrRulesResult {
  const hits: PrRuleHit[] = []
  const unread: string[] = []
  const unbalanced: string[] = []
  for (const f of files) {
    const screen = isScreenCode(f.filename)
    const runtime = isRuntimeCode(f.filename)
    if (!screen && !runtime) continue
    if (f.patch === null) {
      if (screen) unread.push(f.filename)
      continue
    }
    const { added, newSide } = addedLines(f.patch)
    if (added.size === 0) continue
    if (runtime && !/\.(tsx|jsx)$/i.test(f.filename)) hits.push(...crossAppDdl(f, added, newSide))
    if (!screen) continue
    const src = sourceOf(f, newSide)
    const lines = src.split('\n')
    const scan = scanMarkup(src)
    if (!scan.balanced) {
      // The scanner lost its place: its texts and nesting cannot be trusted, so only the line rule runs (the file is listed).
      unbalanced.push(f.filename)
      hits.push(...destructiveControls(f.filename, scan, added, src, lines).filter((h) => h.rule === 'destructive-preselected'))
    } else {
      hits.push(
        ...duplicateSentences(f.filename, scan, added, lines),
        ...rawIdentifiers(f.filename, scan, added, lines),
        ...statusVocabulary(f.filename, scan, added, lines),
        ...boxInBox(f.filename, scan, added, lines),
        ...destructiveControls(f.filename, scan, added, src, lines),
      )
    }
    if (/\.(tsx|jsx)$/i.test(f.filename)) hits.push(...crossAppDdl(f, added, newSide))
  }
  return { hits, unread, unbalanced }
}

// ─────────────────────────────────────────────────────────────────────────────
// Content facts (ADR 0116): a confident wrong fact passes every layout check
// ─────────────────────────────────────────────────────────────────────────────

/** Legal, terms, privacy and tax text: any change of it waits for the owner. */
const LEGAL_PATH = /(^|\/)(legal|terms|tos|privacy|cookies?|eula|dpa|imprint|impressum|refunds?|subprocessors?|gdpr|tokushoho|tax|vat|gst)([-_./][^/]*)?(\/|$)/i
/** Source code (as opposed to content): legal names on these files do not make them legal text. */
const CODE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|go|rb|php|swift|kt|dart)$/i
/** Plans, prices, entitlements and limits as configuration: a changed number there waits for the owner. */
const PLAN_PATH = /(^|\/)(plans?|pricing|prices?|entitlements?|tiers?|billing|subscriptions?|quotas?|limits?|skus?)([-_.][^/]*)?\.(json|ya?ml|toml|[cm]?[jt]s)$|(^|\/)(pricing|plans|entitlements)\//i
/** Copy people read: locale and message files, and the app's own content files. */
const COPY_PATH = /(^|\/)(locales?|i18n|translations|messages|lang|content|copy)\/(?:[^/]+\/)*[^/]+\.(json|ya?ml|po|[cm]?[jt]s|md|mdx)$|(^|\/)(copy|strings)[^/]*\.(json|[cm]?[jt]s|xml)$/i

const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?'
/** Thai months, short (`ต.ค.`) and in full; `\b` knows no Thai letters, so the digits around them bound the match. */
const THAI_MONTHS =
  '(?:ม\\.\\s?ค|ก\\.\\s?พ|มี\\.\\s?ค|เม\\.\\s?ย|พ\\.\\s?ค|มิ\\.\\s?ย|ก\\.\\s?ค|ส\\.\\s?ค|ก\\.\\s?ย|ต\\.\\s?ค|พ\\.\\s?ย|ธ\\.\\s?ค)\\.?|มกราคม|กุมภาพันธ์|มีนาคม|เมษายน|พฤษภาคม|มิถุนายน|กรกฎาคม|สิงหาคม|กันยายน|ตุลาคม|พฤศจิกายน|ธันวาคม'
/**
 * Facts written in text: money, percentages, dates, times of day, durations and amounts with a unit.
 * A number is read from its first digit only, so a data line of thousands of digits takes one pass.
 */
const FACT_RES: ReadonlyArray<RegExp> = [
  /(?:[$€£¥₹฿₩]\s?\d[\d,.]*|(?<!\d[,.]?)\d[\d,.]*\s?(?:usd|eur|gbp|jpy|thb|cny|krw|円|元|บาท|dollars?|euros?|yen|baht))(?:\s?\/\s?(?:mo(?:nth)?|yr|year|月|年))?/gi,
  /(?<!\d)\d+(?:[.,]\d+)?\s?%/g,
  /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b|\d{4}年\d{1,2}月(?:\d{1,2}日)?/g,
  new RegExp(`\\b(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s*\\d{4})?\\b|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTHS})\\b(?:,?\\s+\\d{4}\\b)?`, 'gi'),
  // `22 ต.ค. 2026`, `22 ตุลาคม พ.ศ. 2569`, `ต.ค. 2026`: a day before the month or a year after it, never a month alone.
  new RegExp(`(?<!\\d)\\d{1,2}\\s?(?:${THAI_MONTHS})(?:\\s?(?:พ\\.\\s?ศ\\.\\s?)?\\d{4})?|(?:${THAI_MONTHS})\\s?(?:พ\\.\\s?ศ\\.\\s?)?\\d{4}`, 'g'),
  /\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\b|\b\d{1,2}:\d{2}\b|\d{1,2}時(?:\d{1,2}分)?/gi,
  // A digit inside a name ("FSRS-6 word bank", "GPT-4 users") is not an amount (glot.it #1710).
  // The number ends in a digit: `Math.pow(rate / 100, years)` is a calculation, not "100 years".
  /(?<![A-Za-z][-.]|(?<![A-Za-z][-.])\b\d{1,9}[,.])\b\d(?:[\d,.]*\d)?\s?(?:days?|hours?|hrs?|minutes?|mins?|weeks?|months?|years?|seats?|users?|members?|projects?|apps?|credits?|reports?|requests?|messages?|lessons?|words?|gb|mb|tb)\b(?![-[])|(?<!\d)(?!1\s?[人件回](?:あたり|当たり|当り))\d+\s?(?:日間|時間|分間|か月|ヶ月|年間|件|人|回)/gi,
]

/**
 * An i18n plural form's key (`receiptsReady_one`, `groupA11yOne`, `count_two`): its own number ("1件",
 * "1 time") is grammar, not a fact (yen-yen #698, help-her-take-photo #434).
 */
const PLURAL_KEY = /^\s*["']?[\w$-]*?(?:_(zero|one|two)|(Zero|One|Two))["']?\s*[:=]/
const PLURAL_NUMBER: Record<string, string> = { zero: '0', one: '1', two: '2' }
const HAS_DIGIT = /\d/

/** Pure: the facts written in one line, normalised ("$ 9" and "$9" are one fact). */
export function factsIn(line: string): string[] {
  // Every fact has a digit; most lines of a change have none.
  if (!HAS_DIGIT.test(line)) return []
  const out: string[] = []
  for (const re of FACT_RES) for (const m of line.matchAll(re)) out.push(m[0].replace(/\s+/g, '').toLowerCase())
  const plural = PLURAL_KEY.exec(line)
  if (plural) {
    const n = PLURAL_NUMBER[(plural[1] ?? plural[2] ?? '').toLowerCase()]!
    return out.filter((x) => (/^\d[\d,.]*/.exec(x)?.[0] ?? '') !== n)
  }
  return out
}

/** One changed fact: what the line said before and after, side by side. */
export interface FactChange {
  file: string
  line: number
  before: string
  after: string
  facts: { removed: string[]; added: string[] }
  why: 'legal' | 'plan' | 'copy'
  /**
   * A date-metadata key (lastUpdated, updatedAt, modified...) moved to within a day of the head
   * commit, with nothing else on its line changed: a routine bump, shown as information, never a hold.
   */
  auto?: boolean
  /**
   * The copy went with its file: a screen or copy file the change deletes whole (a feature removed).
   * Noted, never a hold (#1411). Legal and plan files deleted whole still hold.
   */
  deletedFile?: boolean
  /**
   * The copy went with its panel: a JSX block or component the change removes whole from a screen
   * file it keeps, nothing written in its place. Noted like deletedFile; a fact edited in a block
   * that stays still holds (#1411).
   */
  deletedBlock?: boolean
}

/** A JSX tag that opens (`<dl`, `<>`), closes (`</dl>`, `</>`), or closes itself (`/>`); `Record<string` is a type. */
const JSX_TAG = /<\/[\w.:-]*>|\/>|(?<![\w$.\])])<(?:[A-Za-z][\w.:-]*|>)/g
/** A quoted string; an apostrophe inside a word (`don't`) does not open one. */
const QUOTED = /(?<!\w)(['"`])(?:\\.|(?!\1)[^\\])*\1/g

/**
 * Pure: removed lines that are whole JSX, one or more elements or a component, each bracket and
 * tag that opens in them closed in them, none closing what they did not open (#1411: a panel
 * removed whole). At least three lines and one element: a single line taken out of a list that
 * stays, or rows of data, are not a panel. Strings and comments do not count.
 */
function wholeJsxBlock(lines: readonly string[]): boolean {
  if (lines.filter((l) => l.trim() !== '').length < 3) return false
  let brackets = 0
  let tags = 0
  let elements = 0
  for (const raw of withoutBlockComments(lines)) {
    const line = raw.replace(QUOTED, '""').replace(/\/\/.*$/, '')
    for (const ch of line) {
      if (ch === '{' || ch === '(' || ch === '[') brackets++
      else if (ch === '}' || ch === ')' || ch === ']') brackets--
      if (brackets < 0) return false
    }
    for (const m of line.matchAll(JSX_TAG)) {
      if (m[0].startsWith('</') || m[0] === '/>') tags--
      else { tags++; elements++ }
      if (tags < 0) return false
    }
  }
  return brackets === 0 && tags === 0 && elements > 0
}

/** A line that only sets when something was last changed: `lastUpdated: "2026-12-05",`. */
const DATE_META_LINE = /^\s*["']?(?:last_?updated|updated_?at|date_?modified|modified(?:_?at)?|last_?modified)["']?\s*[:=]/i
const ISO_DAY = /\b\d{4}-\d{2}-\d{2}\b/g
const DAY_MS = 86_400_000

/** Import and export-from lines are code, never copy (`import { extractToc } from "../utils/extract-toc"`). */
const MODULE_LINE = /^\s*(?:import\b|export\s+(?:type\s+)?(?:\*|\{[^}]*\})\s+from\b)/

/**
 * Pure: the facts of one hunk changed only as a routine date bump. Every line that carries a fact
 * is a date-metadata line, it reads the same with its dates masked as a line on the other side,
 * and every new date is within a day of the head commit (lead ruling 2026-12-05). A price,
 * version or any other change on such a line keeps it a fact.
 */
function autoDateBump(before: readonly string[], after: readonly string[], fresh: readonly string[], headDate: string | null | undefined): boolean {
  if (!headDate || fresh.length === 0) return false
  const head = Date.parse(headDate)
  if (!Number.isFinite(head)) return false
  const mask = (l: string) => l.replace(ISO_DAY, '<day>').replace(/\s+/g, ' ').trim()
  const carrying = (lines: readonly string[]) => lines.filter((l) => factsIn(l).length > 0)
  const b = carrying(before)
  const a = carrying(after)
  if (b.length === 0 || a.length !== b.length) return false
  if (![...a, ...b].every((l) => DATE_META_LINE.test(l))) return false
  const masked = new Set(b.map(mask))
  if (!a.every((l) => masked.has(mask(l)))) return false
  return fresh.every((x) => /^\d{4}-\d{2}-\d{2}$/.test(x) && Math.abs(Date.parse(`${x}T00:00:00Z`) - head) <= DAY_MS)
}

const SHOWN = (l: string) => cut(l).slice(0, 140)

/** One class token: utility classes with variants and arbitrary values (`min-[1400px]:w-auto`, `h-8`). */
const CLASS_TOKEN = /^(?:[a-z0-9-]+(?:\[[^\]\s]+\])?:)*!?-?[a-z][a-z0-9]*(?:-[a-z0-9.]+|-\[[^\]\s]+\]|\/[\d.]+)*$/i

/**
 * Pure: the line with its class-name strings blanked (sieve S-r8-3). A quoted string whose every
 * word is a class token (`'relative h-8 w-8 min-[1400px]:w-auto'`) styles the page: its numbers
 * ("8 min") are not facts. Copy with a word that is not a class token ("Save 8 min") stays.
 * @internal Exported for tests.
 */
export function withoutClassStrings(line: string): string {
  return line.replace(/(['"`])([^'"`]*)\1/g, (whole, _q: string, body: string) => {
    const words = body.trim().split(/\s+/).filter(Boolean)
    return words.length >= 2 && words.every((w) => CLASS_TOKEN.test(w)) && words.some((w) => w.includes('-')) ? '""' : whole
  })
}

/**
 * Pure: each line of one run with its block comments removed, `/* … *\/` and JSX `{/* … *\/}`
 * that span lines included (sieve S-r8-3: the tail line of a JSX comment carried a date). A run
 * that starts inside a comment is seen by its first `*\/` with no `/*` before it.
 * @internal Exported for tests.
 */
export function withoutBlockComments(lines: readonly string[]): string[] {
  let open = false
  return lines.map((line) => {
    let out = ''
    let rest = line
    if (!open) {
      const end = rest.indexOf('*/')
      const start = rest.indexOf('/*')
      if (end >= 0 && (start < 0 || end < start)) rest = rest.slice(end + 2).replace(/^\s*\}/, '')
    }
    while (rest.length) {
      if (open) {
        const end = rest.indexOf('*/')
        if (end < 0) { rest = ''; break }
        open = false
        rest = rest.slice(end + 2).replace(/^\s*\}/, '')
        continue
      }
      const start = rest.indexOf('/*')
      if (start < 0) { out += rest; break }
      out += rest.slice(0, start).replace(/\{\s*$/, '')
      open = true
      rest = rest.slice(start + 2)
    }
    return out
  })
}

/** A copy kept byte for byte from elsewhere (its own header says so, or a vendor folder): not this change's facts. */
const VENDORED_PATH = /(^|\/)(vendor|vendored|third[_-]party)\//i
// Only a copy that says it is vendored byte for byte: generated price or locale files are where prices live.
const VENDORED_HEADER = /\bvendor(?:s|ed)?\b[^\n]{0,80}\bbyte for byte\b|\bbyte for byte\b[^\n]{0,80}\bvendor|\bvendored copy\b/i

function vendoredFile(f: PrCheckFile): boolean {
  if (VENDORED_PATH.test(f.filename)) return true
  // Read only the top of the file: its first hunk when that starts at line 1.
  const first = /^@@ -\d+(?:,\d+)? \+1(?:,\d+)? @@[^\n]*\n((?:[^\n]*\n){0,25})/.exec(f.patch ?? '')
  return first ? VENDORED_HEADER.test(first[1]!) : false
}

/** A comment in markup, up to its end or the end of the text, a line break inside included. */
const HTML_COMMENT = /<!--[\s\S]*?(?:-->|$)/g

/**
 * Keyframe steps (`0%, 100% {`), only where CSS stands: at the start of a line or straight after a brace,
 * with a property and a colon, or nothing, after the step's own brace. "Save 50% {plan.name}" is a sentence
 * with a value in it. Each search starts at a brace, so a long list of percentages is read once.
 */
const KEYFRAME_STEP = /(^|[{}])\s*\d+(?:\.\d+)?%(?:\s*,\s*\d+(?:\.\d+)?%)*\s*\{(?=\s*(?:$|[\w-]+\s*:))/g

/**
 * Where `re` (global) is found next at or after a place. The last find is remembered, so a line
 * of thousands of openings is read once. Ask for places in rising order.
 */
function nextFinder(text: string, re: RegExp): (from: number) => number {
  let at = -1
  return (from) => {
    if (at < from) {
      re.lastIndex = from
      at = re.exec(text)?.index ?? Infinity
    }
    return at
  }
}

/** The line without class values in brackets (`top-[22%]`): up to 200 characters, no space in them. */
function withoutClassValues(line: string): string {
  const endOf = nextFinder(line, /[\]\s]/g)
  let out = ''
  let from = 0
  for (const m of line.matchAll(/[\w)]-\[/g)) {
    if (m.index < from) continue
    const start = m.index + m[0].length
    const end = endOf(start)
    if (end - start > 200 || line[end] !== ']') continue
    out += `${line.slice(from, m.index)} `
    from = end + 1
  }
  return out + line.slice(from)
}

const STYLE_PROPERTY = /\b(?:left|right|top|bottom|inset\w*|width|height|min[WH]\w*|max[WH]\w*|flex(?:Basis)?|gap|margin\w*|padding\w*|transform\w*|translate|backgroundPosition|backgroundSize|objectPosition|opacity|zIndex)\s*:\s*/g

/**
 * The line without a position, size or transform set as an expression with a percentage in its first 300 characters
 * (`width: columns === 3 ? '33.333%' : '50%'`), up to the next property (help-her-take-photo #434).
 */
function withoutPercentValues(line: string): string {
  const percentAt = nextFinder(line, /%/g)
  const endOf = nextFinder(line, /[,;}\n]/g)
  let out = ''
  let from = 0
  for (const m of line.matchAll(STYLE_PROPERTY)) {
    if (m.index < from) continue
    const start = m.index + m[0].length
    const percent = percentAt(start)
    const end = Math.min(endOf(start), line.length)
    if (percent - start > 300 || percent >= end) continue
    out += `${line.slice(from, m.index)} `
    from = end
  }
  return out + line.slice(from)
}

/** Markdown links and pictures as their words (`[Terms](/terms)` is "Terms"): words up to 500 characters, an address up to 1,000. */
function linksAsWords(text: string): string {
  const wordsEnd = nextFinder(text, /\]/g)
  const addressEnd = nextFinder(text, /\)/g)
  let out = ''
  let from = 0
  for (const m of text.matchAll(/!?\[/g)) {
    if (m.index < from) continue
    const start = m.index + m[0].length
    const mid = wordsEnd(start)
    if (mid - start > 500 || text[mid + 1] !== '(') continue
    const end = addressEnd(mid + 2)
    if (end - (mid + 2) > 1000) continue
    out += text.slice(from, m.index) + text.slice(start, mid)
    from = end + 1
  }
  return out + text.slice(from)
}

/** Style objects and CSS colour functions are styling, never facts (`hsla(…, 45%, 48%)`); class strings: withoutClassStrings. */
function withoutStyling(line: string): string {
  const noClasses = withoutClassValues(line
    // Gradients, whole: their stops are percentages (`linear-gradient(135deg, var(--a) 0%, transparent 60%)`).
    .replace(/\b(?:repeating-)?(?:linear|radial|conic)-gradient\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/gi, ' ')
    .replace(KEYFRAME_STEP, '$1 '))
  return withoutPercentValues(noClasses
    .replace(HTML_COMMENT, ' ')
    // A slide offset (`x: "-100%"`): only a percentage, so never words.
    .replace(/(?<![\w$])[xy]\s*:\s*(['"`])-?\d+(?:\.\d+)?%\1/g, ' ')
    .replace(/\bstyle\s*=\s*(?:"[^"]*"|'[^']*'|\{\{[^{}]*\}\})/g, ' ')
    // CSS and SVG functions: colours, sizes and transforms (`translate(-50%, calc(-100% - 8px))`).
    .replace(/\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|calc|clamp|min|max|color-mix|translate[XYZ3d]*|scale[XYZ3d]*|rotate[XYZ3d]*|skew[XY]?|matrix3?d?|perspective)\((?:[^()]|\([^()]*\))*\)/gi, ' ')
    // A position, size or transform set as a style property (`left: '80%'`, `transform: '…'`), one per line in a style object (#1411).
    .replace(/\b(?:left|right|top|bottom|inset\w*|width|height|min[WH]\w*|max[WH]\w*|flex(?:Basis)?|gap|margin\w*|padding\w*|transform\w*|translate|border\w*Radius|backgroundPosition|backgroundSize|objectPosition|opacity|zIndex)\s*:\s*(['"`])[^'"`]*\1/g, ' '))
    // SVG geometry attributes (`<stop offset="0%">`, `x1="50%"`) (#1411).
    .replace(/\b(?:offset|x|y|x1|x2|y1|y2|cx|cy|fx|fy|r|rx|ry|dx|dy|width|height|stopOpacity|stop-opacity|opacity)\s*=\s*(["'])[^"']*\1/g, ' ')
}

/** Markup is not wording: a link around the same words, bold, or an id on a heading reads the same (twm #506, SBC #1445). */
function wordsOf(text: string): string {
  return linksAsWords(text)
    .replace(/<\/?[A-Za-z][^<>]*>/g, ' ')
    .replace(/(\*\*|__|\*|_|`)/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** A plan or limit line that sets a value (`reports: 50`, `{ free: 1 }`, `const VAT = 0.1`), not arithmetic (`(n ?? 0) + 5`). */
// A declaration counts only as an exported or SCREAMING_CASE constant (`export const VAT = 0.1`,
// `const MAX_SEATS = 5`); a local `let sum = 0` is code (yen-yen #705).
const CONFIG_VALUE = /(?:^\s*|[{,]\s*)["']?(?!(?:let|var|const)\b)[\w$-]+["']?\s*[:=]\s*-?\d|^\s*(?:export\s+(?:const|let|var)\s+[\w$]+|const\s+[A-Z][A-Z0-9_]*)(?:\s*:\s*[^=]+)?\s*=\s*-?\d/

/**
 * What a moved fact travels in: each string of a line long enough to be a sentence (20+ characters),
 * and each `key: number` pair, normalised without spaces (facts are compared without spaces too).
 */
function movableKeys(line: string): string[] {
  return [...sentenceKeys(line), ...pairKeys(line)]
}

function sentenceKeys(line: string): string[] {
  const out: string[] = []
  // Two quotes and 20 characters between them.
  if (line.length < 22 || !/["'`]/.test(line)) return out
  const squash = (s: string) => s.replace(/\s+/g, '').toLowerCase()
  for (const m of line.matchAll(/"((?:[^"\\]|\\.){20,})"|'((?:[^'\\]|\\.){20,})'|`([^`]{20,})`/g)) out.push(`s:${squash(m[1] ?? m[2] ?? m[3] ?? '')}`)
  return out
}

function pairKeys(line: string): string[] {
  const out: string[] = []
  if (!HAS_DIGIT.test(line)) return out
  for (const m of line.matchAll(/["']?(?<![\w$-])([\w$-]+)["']?\s*[:=]\s*(-?\d[\d,._]*)/g)) out.push(`k:${m[1]!.toLowerCase()}=${m[2]!.replace(/[,._]+$/, '')}`)
  return out
}

/** Whether a file is one the content facts are read from: legal, plan and copy files, and screens. */
export function carriesFacts(path: string): boolean {
  return !TEST_PATH.test(path) && !VENDORED_PATH.test(path) && (LEGAL_PATH.test(path) || PLAN_PATH.test(path) || COPY_PATH.test(path) || isScreenCode(path))
}

/**
 * The content facts a change rewrites, file by file and hunk by hunk: a fact
 * removed from a hunk and not written back the same, or (in legal, plan and
 * copy files) a fact added. Legal text holds on any change of its words. Code
 * comments, class and style strings, test files and vendored copies never
 * count; a sentence or a key-value pair moved elsewhere in the change is not a
 * change, a value swapped between keys or files is. Strongest first: legal,
 * then plans, then copy, by facts changed. (Agent sample of 40 holds, lead
 * 2026-12-06: 9 of 19 facts holds were wrong.)
 */
export function factChanges(files: readonly PrCheckFile[], opts: { headDate?: string | null } = {}): FactChange[] {
  const out: FactChange[] = []
  // Moved word for word: the same line, the same sentence, or the same key with the same value,
  // removed in one place and added in another. Never a bare fact: a price swapped between two tiers,
  // or a limit set to a number some other line also uses, is a change.
  const norm = (l: string) => l.replace(/\s+/g, ' ').trim()
  // Only a sentence-length line, or one that says no fact, travels as a move: a short line such as
  // `<Price label='$9 a month' />` swapped between two files is two changes.
  const movable = (l: string, normed: string) => normed.length >= 40 || !HAS_DIGIT.test(l) || factsIn(withoutStyling(l)).length === 0
  const movedTo = (l: string, otherSide: ReadonlySet<string>) => {
    const normed = norm(l)
    return otherSide.has(normed) && movable(l, normed)
  }
  const removedLines = new Set<string>()
  const addedLines = new Set<string>()
  const removedKeys = new Set<string>()
  const addedKeys = new Set<string>()
  // A sentence the change leaves in place elsewhere (an unchanged locale line) still says the fact:
  // removing a hard-coded copy of it loses nothing (yen-yen #692).
  const keptKeys = new Set<string>()
  // Each added line's words with its numbers masked, and the facts it carries: a line removed with
  // its panel or file but written back elsewhere in the same words with another fact was edited on
  // the way (a panel extracted into a component, 30 days made 7), never only removed.
  const masked = (l: string) => wordsOf(l).replace(/\d[\d,.:/]*/g, '#').toLowerCase().replace(/\s+/g, ' ').trim()
  const factsOfLine = (l: string) => factsIn(withoutStyling(withoutClassStrings(l))).join('|')
  const addedWithNumbers: string[] = []
  let byMask: Map<string, Set<string>> | null = null
  const addedByMask = () => {
    if (byMask) return byMask
    byMask = new Map()
    for (const text of addedWithNumbers) {
      const m = masked(text)
      byMask.set(m, (byMask.get(m) ?? new Set<string>()).add(factsOfLine(text)))
    }
    return byMask
  }
  for (const f of files) {
    if (!f.patch || TEST_PATH.test(f.filename)) continue
    for (const raw of f.patch.split('\n')) {
      if (raw.startsWith('+++') || raw.startsWith('---')) continue
      const text = raw.slice(1)
      if (raw.startsWith(' ')) { for (const k of sentenceKeys(text)) keptKeys.add(k); continue }
      const side = raw.startsWith('-') ? 'removed' : raw.startsWith('+') ? 'added' : null
      if (!side) continue
      if (side === 'added' && HAS_DIGIT.test(text)) addedWithNumbers.push(text)
      const normed = norm(text)
      if (normed.length >= 12) (side === 'removed' ? removedLines : addedLines).add(normed)
      for (const k of movableKeys(text)) {
        ;(side === 'removed' ? removedKeys : addedKeys).add(k)
        if (side === 'added') keptKeys.add(k)
      }
    }
  }
  /** The facts of one line that sit in a sentence or a key-value pair also found on the other side of the change. */
  const movedFacts = (line: string, facts: readonly string[], other: ReadonlySet<string>): Set<string> => {
    const keys = [...new Set(movableKeys(line))].filter((k) => other.has(k))
    return new Set([...new Set(facts)].filter((x) => keys.some((k) => k.includes(x))))
  }
  /** A removed line with a fact, written back elsewhere in the change in the same words with another fact. */
  const rewrittenElsewhere = (line: string) => {
    const own = factsOfLine(line)
    if (own === '') return false
    const written = addedByMask().get(masked(line))
    return written !== undefined && [...written].some((x) => x !== own)
  }
  const keyOf = (l: string) => /^\s*["']?([\w$.-]+)["']?\s*:/.exec(l)?.[1] ?? null
  for (const f of files) {
    if (!f.patch || TEST_PATH.test(f.filename) || vendoredFile(f)) continue
    // Deleted whole: GitHub says so, or every hunk leaves nothing on the new side.
    const deletedWhole = f.status === 'removed' || (/^@@ -\d+(?:,\d+)? \+0,0 @@/m.test(f.patch) && !/^\+(?!\+\+)/m.test(f.patch))
    // Legal wording lives in content files. A component or module whose name says "legal"
    // (legal-section-nav.tsx) is code: an import or a prop there is not legal text (SBC #1442,
    // 2026-12-05). Such code holds only when a number or fact that was there changes (a tax rate).
    const legalPath = LEGAL_PATH.test(f.filename)
    const legalCode = legalPath && CODE_FILE.test(f.filename)
    const legal = legalPath && !legalCode
    const plan = !legal && !legalCode && PLAN_PATH.test(f.filename)
    const copy = !legal && !legalCode && !plan && COPY_PATH.test(f.filename)
    const screen = !legal && !legalCode && !plan && !copy && isScreenCode(f.filename)
    if (!legal && !legalCode && !plan && !copy && !screen) continue
    const codeFile = CODE_FILE.test(f.filename)
    const hashComments = codeFile || /\.(?:ya?ml|toml|po|ini|sh)$/i.test(f.filename)
    // Walk hunk by hunk: removed and added lines of one hunk are one edit.
    let n = 0
    let removed: Array<{ text: string }> = []
    let added: Array<{ n: number; text: string }> = []
    // What this edit must have to hold: any words in legal text; a fact (so a digit) added or removed in plans
    // and copy; one removed anywhere else. Most edits have none and are not read further.
    const mayHold = () => legal || removed.some((r) => HAS_DIGIT.test(r.text)) || ((plan || copy) && added.some((a) => HAS_DIGIT.test(a.text)))
    const flush = () => {
      if (removed.length === 0 && added.length === 0) return
      if (!mayHold()) {
        removed = []
        added = []
        return
      }
      // `*` and `#` open a comment only in code and config; in Markdown they are bold and headings (SBC #1445).
      const code = (l: string) => l.trim() === '' || (hashComments && /^\s*(\/\/|\*|\/\*|#)/.test(l)) || MODULE_LINE.test(l)
      // A line found word for word on the other side elsewhere moved (yen-yen #702), unless this edit puts
      // a line with the same key back in its place: then it is a value swapped between files, two changes.
      const keysRemoved = new Set(removed.map((r) => keyOf(r.text)).filter((k): k is string => k !== null))
      const keysAdded = new Set(added.map((a) => keyOf(a.text)).filter((k): k is string => k !== null))
      const movedAway = (text: string, linesThere: ReadonlySet<string>, keysThere: ReadonlySet<string>) => {
        const k = keyOf(text)
        return !(k !== null && keysThere.has(k)) && movedTo(text, linesThere)
      }
      // In code, comments, class-name strings, style objects and colour functions are not copy (sieve S-r8-3).
      const strip = (lines: string[]) =>
        codeFile
          ? withoutBlockComments(lines).map(withoutClassStrings).map(withoutStyling)
          : /\.html?$/i.test(f.filename)
            ? lines.map((l) => l.replace(HTML_COMMENT, ' '))
            : lines
      const keptBefore = removed.filter((r) => !code(r.text) && !movedAway(r.text, addedLines, keysAdded)).map((r) => r.text)
      const keptAfter = added.filter((a) => !code(a.text) && !movedAway(a.text, removedLines, keysRemoved))
      const strippedBefore = strip(keptBefore)
      const strippedAfter = strip(keptAfter.map((a) => a.text))
      const shownBefore = new Map(strippedBefore.map((s, i) => [s, keptBefore[i]!]))
      const before = strippedBefore.filter((l) => l.trim().length > 0)
      const after = keptAfter.map((a, i) => ({ n: a.n, text: strippedAfter[i]! })).filter((a) => a.text.trim().length > 0)
      const original = (l: string) => shownBefore.get(l) ?? l
      const originalAfter = new Map(keptAfter.map((a, i) => [strippedAfter[i]!, a.text]))
      // In plan and limit configuration every number a line sets is a fact (`reports: 50`), not arithmetic.
      const read = (l: string) => (plan || legalCode ? [...factsIn(l), ...(CONFIG_VALUE.test(l) ? (l.match(/\b\d[\d,._]*\b/g) ?? []) : [])] : factsIn(l))
      const factsBefore = before.flatMap(read)
      const factsAfter = after.flatMap((a) => read(a.text))
      // A fact whose sentence or key-value pair was written back elsewhere in the change moved (into a
      // locale file, a new module, a reformatted table): not gone, not new.
      const movedOut = new Set(before.flatMap((l) => [...movedFacts(l, read(l), keptKeys)]))
      const movedIn = new Set(after.flatMap((a) => [...movedFacts(a.text, read(a.text), removedKeys)]))
      const [saidBefore, saidAfter] = [new Set(factsBefore), new Set(factsAfter)]
      const gone = factsBefore.filter((x) => !saidAfter.has(x) && !movedOut.has(x))
      const fresh = factsAfter.filter((x) => !saidBefore.has(x) && !movedIn.has(x))
      // A line keeps its key (`"pro": …`): compare its facts key by key, so two values swapped between
      // keys in one edit are two changes, not none.
      for (const b of before) {
        const k = keyOf(b)
        const a = k ? after.find((x) => keyOf(x.text) === k) : undefined
        if (!a) continue
        const fb = read(b)
        const fa = read(a.text)
        for (const x of fb) if (!fa.includes(x) && !gone.includes(x)) gone.push(x)
        for (const x of fa) if (!fb.includes(x) && !fresh.includes(x)) fresh.push(x)
      }
      // A unit word put on (or taken off) the same number is not a new fact: `'{{count}}/7'` to
      // `'{{count}}/7 days'` (yen-yen #704). A different number with a unit still is one.
      // Bare numbers only: not a price, a percentage or a number already carrying a unit.
      const numbersIn = (lines: readonly string[]) => new Set(lines.flatMap((l) => l.match(/(?<![\w.$€£¥₹฿₩])\d[\d,.]*(?![\d.%\w]|\s?%)/g) ?? []))
      const numBefore = numbersIn(before)
      const numAfter = numbersIn(after.map((a) => a.text))
      const unitOnly = (x: string, other: ReadonlySet<string>) => {
        const m = /^(\d[\d,.]*)[a-z぀-ヿ一-鿿]+$/.exec(x)
        return m !== null && other.has(m[1]!)
      }
      for (let i = fresh.length - 1; i >= 0; i--) if (unitOnly(fresh[i]!, numBefore)) fresh.splice(i, 1)
      for (let i = gone.length - 1; i >= 0; i--) if (unitOnly(gone[i]!, numAfter)) gone.splice(i, 1)
      const textChanged = wordsOf(before.join('\n')) !== wordsOf(after.map((a) => a.text).join('\n'))
      const holds = legal
        ? textChanged
        : legalCode
          ? gone.length > 0
          : plan || copy
          ? gone.length > 0 || fresh.length > 0
          : copy
            ? gone.length > 0 || fresh.length > 0
            // Screen code: only a fact that was there and is now different.
            : gone.length > 0
      if (holds) {
        // Gone with its panel or file only when no line of it was written back elsewhere with another fact.
        const rewritten = removed.some((r) => rewrittenElsewhere(r.text))
        // The example shown is the strongest pair: the line that lost the most facts, and the added
        // line that carries a new fact or shares the most words with it, never an unrelated line.
        const lost = (l: string) => read(l).filter((x) => gone.includes(x)).length
        const lostMost = [...before].sort((a, b) => lost(b) - lost(a))[0]
        const words = (l: string) => new Set(wordsOf(l).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2))
        const shared = (one: string | undefined, other: string) => {
          if (one === undefined) return 0
          const a = words(one)
          return [...words(other)].filter((w) => a.has(w)).length
        }
        const freshLine = after.find((a) => read(a.text).some((x) => fresh.includes(x)))
        // Nothing was lost: the old line is the one with the new line's key or most of its words, or none at all.
        const freshKey = freshLine ? keyOf(freshLine.text) : null
        const shownBefore =
          gone.length > 0 || !freshLine
            ? lostMost
            : (before.find((b) => freshKey !== null && keyOf(b) === freshKey) ??
              [...before].filter((b) => shared(b, freshLine.text) > 0).sort((a, b) => shared(b, freshLine.text) - shared(a, freshLine.text))[0])
        const near = (l: string) => shared(shownBefore, l)
        const shownAfter = freshLine ?? [...after].sort((a, b) => near(b.text) - near(a.text))[0]
        out.push({
          file: f.filename,
          line: shownAfter?.n ?? after[0]?.n ?? n,
          before: SHOWN(shownBefore === undefined ? '(nothing)' : original(shownBefore)),
          after: SHOWN(shownAfter === undefined ? '(removed)' : originalAfter.get(shownAfter.text) ?? shownAfter.text),
          facts: { removed: [...new Set(gone)].slice(0, 6), added: [...new Set(fresh)].slice(0, 6) },
          why: legal || legalCode ? 'legal' : plan ? 'plan' : 'copy',
          ...(!legal && !plan && autoDateBump(before, after.map((a) => a.text), fresh, opts.headDate) ? { auto: true } : {}),
          ...(!legal && !legalCode && !plan && deletedWhole && !rewritten ? { deletedFile: true } : {}),
          // A panel removed whole from a screen file the change keeps, nothing written in its place (#1411).
          ...(screen && codeFile && !deletedWhole && !rewritten && added.every((a) => a.text.trim() === '') && wholeJsxBlock(removed.map((r) => r.text)) ? { deletedBlock: true } : {}),
        })
      }
      removed = []
      added = []
    }
    for (const raw of f.patch.split('\n')) {
      const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
      if (h) { flush(); n = Number(h[1]); continue }
      if (raw.startsWith('\\')) continue
      const text = raw.slice(1)
      if (raw.startsWith('-')) { removed.push({ text }); continue }
      if (raw.startsWith('+')) { added.push({ n, text }); n++; continue }
      // A context line ends one edit.
      flush()
      n++
    }
    flush()
  }
  // Strongest first: legal, then plans, then copy, then by how many facts changed.
  const weight = (c: FactChange) => (c.why === 'legal' ? 3000 : c.why === 'plan' ? 2000 : 1000) + c.facts.removed.length + c.facts.added.length
  return out.sort((a, b) => weight(b) - weight(a)).slice(0, 40)
}
