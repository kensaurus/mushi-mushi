/**
 * FILE: scripts/ia-guards-lib.mjs
 * PURPOSE: Shared JSX scanning for the console IA guards (r13, "one job per view"):
 *          check-disclosure-defaults, check-long-code and check-status-forms. Regex and bracket
 *          matching like check-page-copy: no TypeScript dependency at the repo root.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

export const ADMIN_SRC = 'apps/admin/src'

/** Form controls a person fills in. Search and filter fields are told apart by isSearchOrFilter. */
export const CONTROL_TAGS = [
  'input', 'select', 'textarea', 'form',
  'Input', 'Textarea', 'SecretInput', 'SelectField', 'Checkbox', 'Toggle', 'ChatComposer', 'FilterSelect',
]
/** Code shown as a block. CodeBlock is the collapsed primitive, so only raw blocks count. */
export const CODE_TAGS = ['pre', 'LogBlock']

/** Every .tsx under dir, tests and stories left out, as repo-relative posix paths. */
export function listTsx(root, dir = ADMIN_SRC) {
  const out = []
  const walk = (d) => {
    for (const name of readdirSync(join(root, d))) {
      const rel = `${d}/${name}`
      if (statSync(join(root, rel)).isDirectory()) walk(rel)
      else if (name.endsWith('.tsx') && !/\.(test|stories|spec)\.tsx$/.test(name)) out.push(rel)
    }
  }
  walk(dir)
  return out.sort()
}

export const read = (root, rel) => readFileSync(join(root, rel), 'utf8')
export const posix = (p) => p.split(sep).join('/')
export const relPosix = (root, abs) => posix(relative(root, abs))

/** 1-based line of a character offset. */
export const lineAt = (src, i) => src.slice(0, i).split('\n').length

/**
 * The end of a JSX opening tag that starts at `start` (the `<`): skips quoted strings and
 * `{...}` attribute expressions. Returns the index just after `>` and whether it self-closes.
 */
export function openTagEnd(src, start) {
  let depth = 0
  let quote = null
  for (let i = start + 1; i < src.length; i += 1) {
    const c = src[i]
    if (quote) { if (c === quote && src[i - 1] !== '\\') quote = null; continue }
    if (depth > 0 && (c === '"' || c === "'" || c === '`')) { quote = c; continue }
    if (depth === 0 && (c === '"' || c === "'")) { quote = c; continue }
    if (c === '{') depth += 1
    else if (c === '}') depth -= 1
    else if (c === '>' && depth === 0) return { end: i + 1, selfClosing: src[i - 1] === '/' }
  }
  return { end: src.length, selfClosing: true }
}

/**
 * Every JSX element named `tag` in src: its attributes text, the text between its tags (inner),
 * and where it starts. Nested elements of the same name are matched to their own closing tag.
 */
export function elements(src, tag) {
  const out = []
  const openRe = new RegExp(`<${tag}(?=[\\s>/])`, 'g')
  for (const m of src.matchAll(openRe)) {
    const { end, selfClosing } = openTagEnd(src, m.index)
    const attrs = src.slice(m.index + tag.length + 1, selfClosing ? end - 2 : end - 1)
    if (selfClosing) { out.push({ tag, attrs, inner: '', start: m.index, end }); continue }
    const re = new RegExp(`<${tag}(?=[\\s>/])|</${tag}\\s*>`, 'g')
    re.lastIndex = end
    let depth = 1
    let close = src.length
    for (let x = re.exec(src); x; x = re.exec(src)) {
      if (x[0].startsWith('</')) { if (--depth === 0) { close = x.index; break } } else {
        const t = openTagEnd(src, x.index)
        if (!t.selfClosing) depth += 1
      }
    }
    out.push({ tag, attrs, inner: src.slice(end, close), start: m.index, end: close })
  }
  return out
}

/** Names of components defined in this file: `function X(` or `const X = (` with an uppercase name. */
export function localComponents(src) {
  const out = new Map()
  const re = /(?:^|\n)(?:export\s+)?(?:function\s+([A-Z]\w*)\s*\(|const\s+([A-Z]\w*)\s*=\s*(?:\([^)]*\)|\w+)\s*=>)/g
  const starts = [...src.matchAll(re)].map((m) => ({ name: m[1] ?? m[2], at: m.index }))
  starts.forEach((s, i) => out.set(s.name, src.slice(s.at, starts[i + 1]?.at ?? src.length)))
  return out
}

const tagRe = (tags) => new RegExp(`<(${tags.join('|')})(?=[\\s>/])`, 'g')

/** Tags from `tags` used in text, plus those used by this file's own components that the text renders (one level). */
export function usesTags(text, tags, locals = new Map()) {
  const found = new Set([...text.matchAll(tagRe(tags))].map((m) => m[1]))
  for (const m of text.matchAll(/<([A-Z]\w*)(?=[\s>/])/g)) {
    const body = locals.get(m[1])
    if (body) for (const x of body.matchAll(tagRe(tags))) found.add(x[1])
  }
  return found
}

/** A search box or a list filter: allowed on a status page (rule 5). */
export function isSearchOrFilter(attrs, tag) {
  if (tag === 'FilterSelect') return true
  // Picking rows of a list for a bulk action: a list control, not setup.
  if (/type=["']checkbox["']/.test(attrs) && /aria-label=\{?[`"']Select:/.test(attrs)) return true
  // A control that only rewrites the URL's view params (window, filters, sort) changes the view, not the setup.
  if (/onChange=\{[^]*?\b(setFilter|updateParam|setParam|setSearchParams|setSort|setView|setWindow)\(/.test(attrs)) return true
  return /type=["']search["']|role=["']searchbox["']|placeholder=["'{][^>]*?(search|filter)/i.test(attrs) || /aria-label=["'][^"']*(search|filter)/i.test(attrs)
}
