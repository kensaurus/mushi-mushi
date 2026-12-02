/**
 * FILE: packages/server/supabase/functions/_shared/native-config/config-parse.ts
 * PURPOSE: Read the `plugins` block of a Capacitor config statically (ADR 0086):
 *          which keys the app sets for each native plugin, with their line.
 *
 * The config is never run. capacitor.config.ts is ordinary TypeScript that may
 * read env files and call functions, so a small scanner walks the object
 * literal instead: strings, template literals and comments are skipped, nested
 * brackets are balanced. What it cannot see is marked, never guessed:
 *
 *   - `plugins: somePlugins` (an identifier or a call) → the whole block is opaque.
 *   - `GoogleAuth: googleConfig()` → that plugin is opaque (no keys known).
 *   - `...extra` (a spread of a variable) inside a plugin → that plugin is
 *     `partial`: the keys we see are still set, others may be too.
 *   - `...(cond ? { iosClientId: x } : {})` → the keys inside are read and
 *     marked `conditional`; they are set on some builds.
 *   - `[computed]: x` → skipped, the plugin is `partial`.
 *
 * capacitor.config.json is a JSON object, which this scanner also reads.
 * Pure: no Deno or npm imports.
 */

export interface ConfigKey {
  key: string
  /** 1-based line of the key in the config file. */
  line: number
  /** Set only on some builds (inside a conditional spread). */
  conditional: boolean
}

export interface ConfigPlugin {
  /** The registered plugin id, e.g. `GoogleAuth`. */
  id: string
  line: number
  keys: ConfigKey[]
  /** The value is not an object literal: no key is known. */
  opaque: boolean
  /** A spread or computed key adds keys we cannot see. */
  partial: boolean
}

export interface ParsedCapacitorConfig {
  /** No `plugins` object literal was found (absent, or built elsewhere). */
  pluginsOpaque: boolean
  /** Why the block could not be read, in plain words. */
  reason: string | null
  plugins: ConfigPlugin[]
}

const IDENT_START = /[A-Za-z_$]/
const IDENT = /[A-Za-z0-9_$]/

/** Replace comments with spaces (newlines kept) so offsets and lines stay true. */
export function stripComments(src: string): string {
  const out = src.split('')
  let i = 0
  const n = src.length
  while (i < n) {
    const c = src[i]
    if (c === '"' || c === "'" || c === '`') {
      i = skipString(src, i)
      continue
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') out[i++] = ' '
      continue
    }
    if (c === '/' && src[i + 1] === '*') {
      out[i] = out[i + 1] = ' '
      i += 2
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] !== '\n') out[i] = ' '
        i++
      }
      if (i < n) out[i] = out[i + 1] = ' '
      i += 2
      continue
    }
    i++
  }
  return out.join('')
}

/** Index just past the string or template literal starting at `i`. */
function skipString(src: string, i: number): number {
  const q = src[i]
  let j = i + 1
  while (j < src.length) {
    const c = src[j]
    if (c === '\\') {
      j += 2
      continue
    }
    if (q === '`' && c === '$' && src[j + 1] === '{') {
      j = skipBalanced(src, j + 1)
      continue
    }
    if (c === q) return j + 1
    j++
  }
  return j
}

/** `i` at an opening bracket; returns the index just past its match. */
function skipBalanced(src: string, i: number): number {
  const open = src[i]
  const close = open === '{' ? '}' : open === '[' ? ']' : ')'
  let depth = 0
  let j = i
  while (j < src.length) {
    const c = src[j]
    if (c === '"' || c === "'" || c === '`') {
      j = skipString(src, j)
      continue
    }
    if (c === open) depth++
    else if (c === close) {
      depth--
      if (depth === 0) return j + 1
    } else if ((c === '{' || c === '[' || c === '(') && c !== open) {
      j = skipBalanced(src, j)
      continue
    }
    j++
  }
  return j
}

/** Skip an expression up to (not including) a top-level `,` or the closing `}`. */
function skipExpression(src: string, i: number): number {
  let j = i
  while (j < src.length) {
    const c = src[j]
    if (c === ',' || c === '}') return j
    if (c === '"' || c === "'" || c === '`') {
      j = skipString(src, j)
      continue
    }
    if (c === '{' || c === '[' || c === '(') {
      j = skipBalanced(src, j)
      continue
    }
    j++
  }
  return j
}

function skipWs(src: string, i: number): number {
  while (i < src.length && /\s/.test(src[i])) i++
  return i
}

function lineAt(src: string, i: number): number {
  let line = 1
  for (let k = 0; k < i && k < src.length; k++) if (src[k] === '\n') line++
  return line
}

function readStringValue(src: string, i: number): { value: string; end: number } | null {
  const q = src[i]
  if (q !== '"' && q !== "'") return null
  const end = skipString(src, i)
  const raw = src.slice(i + 1, end - 1)
  if (raw.includes('\\')) return null
  return { value: raw, end }
}

interface ObjectEntry {
  key: string
  keyIndex: number
  /** Index of the value's first character, or -1 for a shorthand / method. */
  valueIndex: number
  conditional: boolean
}

interface ObjectScan {
  entries: ObjectEntry[]
  partial: boolean
  end: number
}

/** Object literals at the top level of a spread expression (`(c ? {a} : {b})`, `c && {a}`, `{a}`). */
function objectsInSpread(src: string, start: number, end: number): Array<{ index: number; conditional: boolean }> {
  const found: Array<{ index: number; conditional: boolean }> = []
  let j = start
  let hasOperator = false
  while (j < end) {
    const c = src[j]
    if (c === '?' || c === '&' || c === '|') hasOperator = true
    if (c === '"' || c === "'" || c === '`') {
      j = skipString(src, j)
      continue
    }
    if (c === '(') {
      // Look inside one level of parentheses.
      const close = skipBalanced(src, j)
      for (const o of objectsInSpread(src, j + 1, close - 1)) found.push({ index: o.index, conditional: true })
      j = close
      continue
    }
    if (c === '{') {
      found.push({ index: j, conditional: false })
      j = skipBalanced(src, j)
      continue
    }
    if (c === '[') {
      j = skipBalanced(src, j)
      continue
    }
    j++
  }
  return found.map((o) => ({ index: o.index, conditional: o.conditional || hasOperator }))
}

/** True when a spread expression is only object literals joined by `?:`, `&&`, `||` and literals. */
function spreadIsLiteralOnly(src: string, start: number, end: number): boolean {
  let t = maskNested(src, start, end).trim()
  while (t.startsWith('(') && t.endsWith(')')) t = t.slice(1, -1).trim()
  const LIT = String.raw`(?:\{\}|""|null|undefined|false)`
  return t === '{}'
    || new RegExp(String.raw`^[^?]+\?\s*${LIT}\s*:\s*${LIT}$`).test(t)
    || new RegExp(String.raw`^[^&|]+(?:&&|\|\|)\s*\{\}$`).test(t)
}

/** The text of [start, end) with every {…} replaced by `{}`. */
function maskNested(src: string, start: number, end: number): string {
  let out = ''
  let j = start
  while (j < end) {
    const c = src[j]
    if (c === '"' || c === "'" || c === '`') {
      const e = skipString(src, j)
      out += '""'
      j = e
      continue
    }
    if (c === '{') {
      j = skipBalanced(src, j)
      out += '{}'
      continue
    }
    out += c
    j++
  }
  return out
}

/** Entries of the object literal whose `{` is at `open`. */
function scanObject(src: string, open: number, conditional = false): ObjectScan {
  const entries: ObjectEntry[] = []
  let partial = false
  let i = open + 1
  while (i < src.length) {
    i = skipWs(src, i)
    const c = src[i]
    if (c === undefined) break
    if (c === '}') return { entries, partial, end: i + 1 }
    if (c === ',') {
      i++
      continue
    }
    if (src.startsWith('...', i)) {
      const start = i + 3
      const end = skipExpression(src, start)
      const objects = objectsInSpread(src, start, end)
      if (objects.length === 0 || !spreadIsLiteralOnly(src, start, end)) partial = true
      for (const o of objects) {
        const inner = scanObject(src, o.index, conditional || o.conditional)
        entries.push(...inner.entries)
        if (inner.partial) partial = true
      }
      i = end
      continue
    }
    let key: string | null = null
    const keyIndex = i
    if (c === '"' || c === "'") {
      const s = readStringValue(src, i)
      if (!s) {
        i = skipExpression(src, i)
        partial = true
        continue
      }
      key = s.value
      i = s.end
    } else if (c === '[') {
      i = skipExpression(src, skipBalanced(src, i))
      partial = true
      continue
    } else if (IDENT_START.test(c) || /[0-9]/.test(c)) {
      let j = i
      while (j < src.length && IDENT.test(src[j])) j++
      key = src.slice(i, j)
      i = j
    } else {
      // Unknown syntax: skip to the next entry, and say we could not read all of it.
      partial = true
      i = skipExpression(src, i + 1)
      continue
    }
    i = skipWs(src, i)
    if (src[i] === ':') {
      const valueIndex = skipWs(src, i + 1)
      entries.push({ key, keyIndex, valueIndex, conditional })
      i = skipExpression(src, valueIndex)
    } else if (src[i] === '(') {
      // A method: not a config value.
      i = skipExpression(src, i)
    } else {
      // Shorthand `{ key }`: the key is set from a variable.
      entries.push({ key, keyIndex, valueIndex: -1, conditional })
      i = skipExpression(src, i)
    }
  }
  return { entries, partial: true, end: src.length }
}

/**
 * The `plugins` block of a capacitor.config.ts / .js / .json. Only the first
 * `plugins:` whose value is an object literal counts; a nested `plugins` key
 * elsewhere in the file is not the Capacitor block.
 */
export function parseCapacitorConfig(text: string): ParsedCapacitorConfig {
  const src = stripComments(text)
  const re = /(^|[\s{,])(["']?)plugins\2\s*:/g
  let m: RegExpExecArray | null
  let firstOpaque: string | null = null
  while ((m = re.exec(src)) !== null) {
    const valueIndex = skipWs(src, m.index + m[0].length)
    if (src[valueIndex] !== '{') {
      firstOpaque ??= src.slice(valueIndex, valueIndex + 40).split(/[\n,}]/)[0].trim()
      continue
    }
    const scan = scanObject(src, valueIndex)
    const plugins: ConfigPlugin[] = []
    for (const e of scan.entries) {
      const line = lineAt(src, e.keyIndex)
      if (e.valueIndex < 0 || src[e.valueIndex] !== '{') {
        plugins.push({ id: e.key, line, keys: [], opaque: true, partial: true })
        continue
      }
      const inner = scanObject(src, e.valueIndex, e.conditional)
      const keys: ConfigKey[] = []
      const seen = new Set<string>()
      for (const k of inner.entries) {
        if (seen.has(k.key)) continue
        seen.add(k.key)
        keys.push({ key: k.key, line: lineAt(src, k.keyIndex), conditional: k.conditional })
      }
      plugins.push({ id: e.key, line, keys, opaque: false, partial: inner.partial })
    }
    return { pluginsOpaque: false, reason: scan.partial ? 'Part of the plugins block is built from variables.' : null, plugins }
  }
  if (/\bplugins\b\s*[,}]/.test(src)) return { pluginsOpaque: true, reason: 'The plugins block comes from a variable (`plugins,`).', plugins: [] }
  return {
    pluginsOpaque: true,
    reason: firstOpaque ? `The plugins block is built elsewhere (\`plugins: ${firstOpaque}\`).` : 'The config sets no plugins block.',
    plugins: [],
  }
}

/** Config files Capacitor reads, by preference: ts, js, json. Generated copies under android/ and ios/ are not the source. */
export const CONFIG_FILE_RE = /(^|\/)capacitor\.config\.(ts|mts|js|mjs|cjs|json)$/
const GENERATED_RE = /(^|\/)(android|ios|node_modules|dist|build|out|www)\//

export function isCapacitorConfigPath(path: string): boolean {
  return CONFIG_FILE_RE.test(path) && !GENERATED_RE.test(path)
}
