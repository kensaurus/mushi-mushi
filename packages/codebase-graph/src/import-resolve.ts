/**
 * FILE: packages/codebase-graph/src/import-resolve.ts (hand copy of
 *       packages/server/supabase/functions/_shared/import-resolve.ts; the
 *       server's codebase-graph-parity test runs both)
 * PURPOSE: Which indexed file an import points at. Shared by the analyze
 *          worker's graph build, the Explore files view, and the fix
 *          context's repo map.
 *
 * The index stores no config files (`shouldIndex` skips .json), so
 * tsconfig `paths` and workspace package names are not available. The
 * resolver works from the indexed paths alone and only ever returns a path
 * that exists in the index, so a guess can miss but never invents a file:
 *   - relative specifiers, with `.js` → `.ts` (TS ESM) and index files;
 *   - `@/`, `~/`, `~~/`, `@@/`, `#/` and `$lib/` aliases, tried against
 *     `<ancestor>/src/` and `<ancestor>/` from the importing file upward;
 *   - workspace packages: `@scope/name[/sub]` → `packages/name` (or apps/,
 *     libs/ …), but only for a scope whose names mostly exist as workspace
 *     folders (`@testing-library/react` must not land on `packages/react`);
 *   - tsconfig-style `@alias/x` → `<ancestor>/src/alias/x`, and baseUrl-style
 *     `components/x` → `<ancestor>/src/components/x`, when that file exists.
 *
 * Pure: no Deno globals, no npm imports.
 */

/** Specifiers kept per file at index time. */
export const MAX_STORED_IMPORTS = 120

function isSpace(ch: string | undefined): boolean {
  return ch !== undefined && /\s/.test(ch)
}

function isQuote(ch: string | undefined): boolean {
  return ch === '"' || ch === "'" || ch === '`'
}

function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[\w$]/.test(ch)
}

/**
 * Every import specifier in `src`, duplicates included, in source order.
 * One left-to-right scan (no backtracking regex), so the cost stays linear:
 *   import x from './a'    import './side'    import('./lazy')
 *   export { a } from './b'    export * from './c'    export type { T } from './t'
 *   require('./d')
 */
export function scanImportSpecifiers(src: string): string[] {
  const n = src.length
  if (src.indexOf('import') === -1 && src.indexOf('require') === -1 && src.indexOf('export') === -1) return []

  const nextQuote = new Int32Array(n + 1)
  nextQuote[n] = n
  for (let i = n - 1; i >= 0; i--) nextQuote[i] = isQuote(src[i]) ? i : nextQuote[i + 1]
  const spaceRunStart = new Int32Array(n + 1)
  for (let i = 1; i <= n; i++) spaceRunStart[i] = isSpace(src[i - 1]) ? spaceRunStart[i - 1] : i

  // The next quote of each kind and the next newline, so finding a
  // literal's end is a lookup, not a scan (an unclosed quote after many
  // `import x from` tokens would otherwise make this quadratic).
  const nextOf = (pred: (ch: string) => boolean): Int32Array => {
    const arr = new Int32Array(n + 2)
    arr[n] = n
    arr[n + 1] = n
    for (let i = n - 1; i >= 0; i--) arr[i] = pred(src[i]) ? i : arr[i + 1]
    return arr
  }
  const nextByQuote: Record<string, Int32Array> = {
    "'": nextOf((ch) => ch === "'"),
    '"': nextOf((ch) => ch === '"'),
    '`': nextOf((ch) => ch === '`'),
  }
  const nextNewline = nextOf((ch) => ch === '\n')

  const literalAt = (q: number): { spec: string; end: number } | null => {
    const quote = src[q]
    const close = nextByQuote[quote][q + 1]
    if (close >= n || close > nextNewline[q + 1] || close === q + 1) return null
    const spec = src.slice(q + 1, close)
    // A template literal with a placeholder is not a static specifier.
    if (quote === '`' && spec.includes('${')) return null
    return { spec, end: close + 1 }
  }

  /** `<clause> from '<spec>'` starting at `j` (the clause's first character). */
  const fromClause = (j: number): { spec: string; end: number } | null => {
    const q = nextQuote[j]
    if (q >= n || src[q] === '`') return null
    if (q > j) {
      const e = Math.max(spaceRunStart[q], j)
      if (!(e < q && e - 4 > j && src.slice(e - 4, e) === 'from' && isSpace(src[e - 5]))) return null
    }
    return literalAt(q)
  }

  /** `( '<spec>' )` at `j`: dynamic import and require. */
  const callAt = (j: number): { spec: string; end: number } | null => {
    while (isSpace(src[j])) j++
    if (src[j] !== '(') return null
    j++
    while (isSpace(src[j])) j++
    const lit = isQuote(src[j]) ? literalAt(j) : null
    if (!lit) return null
    let k = lit.end
    while (isSpace(src[k])) k++
    return src[k] === ')' || src[k] === ',' ? { spec: lit.spec, end: k + 1 } : null
  }

  const importAt = (at: number): { spec: string; end: number } | null => {
    if (isIdentChar(src[at - 1]) || src[at - 1] === '.') return null
    const j = at + 'import'.length
    if (src[j] === '(' || (isSpace(src[j]) && src[nextNonSpace(j)] === '(')) return callAt(j)
    if (!isSpace(src[j])) return null
    return fromClause(nextNonSpace(j))
  }

  const exportAt = (at: number): { spec: string; end: number } | null => {
    if (isIdentChar(src[at - 1]) || src[at - 1] === '.') return null
    let j = at + 'export'.length
    if (!isSpace(src[j])) return null
    j = nextNonSpace(j)
    // Only re-exports: `export {`, `export *`, `export type {`, `export type *`.
    if (src.startsWith('type', j) && isSpace(src[j + 4])) j = nextNonSpace(j + 4)
    if (src[j] !== '{' && src[j] !== '*') return null
    return fromClause(j)
  }

  const requireAt = (at: number): { spec: string; end: number } | null => {
    if (isIdentChar(src[at - 1]) || src[at - 1] === '.') return null
    return callAt(at + 'require'.length)
  }

  function nextNonSpace(j: number): number {
    while (isSpace(src[j])) j++
    return j
  }

  const out: string[] = []
  const words: Array<[string, (at: number) => { spec: string; end: number } | null]> = [
    ['import', importAt],
    ['export', exportAt],
    ['require', requireAt],
  ]
  const next = words.map(([w]) => src.indexOf(w))
  let i = 0
  while (i < n) {
    let best = -1
    for (let w = 0; w < words.length; w++) {
      if (next[w] !== -1 && next[w] < i) next[w] = src.indexOf(words[w][0], i)
      if (next[w] !== -1 && (best === -1 || next[w] < next[best])) best = w
    }
    if (best === -1) break
    const at = next[best]
    const hit = words[best][1](at)
    if (hit) {
      out.push(hit.spec)
      i = hit.end
    } else {
      i = at + 1
    }
  }
  return out
}

/** Specifiers that can never be a repo file. */
const EXTERNAL_SPEC = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i

/**
 * The import specifiers worth storing for one file: relative and bare
 * (aliases and workspace packages are bare until resolved), without URLs,
 * `node:` / `npm:` / `jsr:` schemes or duplicates, capped.
 */
export function extractImportSpecifiers(content: string): string[] {
  const seen = new Set<string>()
  for (const raw of scanImportSpecifiers(content)) {
    const spec = raw.trim()
    if (!spec || /\s/.test(spec) || EXTERNAL_SPEC.test(spec) || spec.length > 200) continue
    seen.add(spec)
    if (seen.size >= MAX_STORED_IMPORTS) break
  }
  return [...seen]
}

function normalize(path: string): string {
  const out: string[] = []
  for (const seg of path.replace(/\\/g, '/').split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') out.pop()
    else out.push(seg)
  }
  return out.join('/')
}

function dirOf(path: string): string {
  const i = path.lastIndexOf('/')
  return i === -1 ? '' : path.slice(0, i)
}

function join(dir: string, rest: string): string {
  return normalize(dir ? `${dir}/${rest}` : rest)
}

const FILE_SUFFIXES = [
  '', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte',
  '/index.ts', '/index.tsx', '/index.js', '/index.jsx', '/index.mjs',
]

/** TS ESM imports name the emitted file: `./x.js` is `./x.ts` on disk. */
const EMITTED_EXT: Array<[RegExp, string[]]> = [
  [/\.js$/, ['.ts', '.tsx']],
  [/\.jsx$/, ['.tsx']],
  [/\.mjs$/, ['.mts']],
  [/\.cjs$/, ['.cts']],
]

const PREFIX_ALIASES: Array<{ prefix: string; under: string[] }> = [
  { prefix: '@/', under: ['src', ''] },
  { prefix: '~/', under: ['src', ''] },
  { prefix: '~~/', under: ['', 'src'] },
  { prefix: '@@/', under: ['', 'src'] },
  { prefix: '#/', under: ['src', ''] },
  { prefix: '$lib/', under: ['src/lib'] },
]

/** Folders whose children are workspace packages. */
const WORKSPACE_ROOTS = new Set(['packages', 'apps', 'libs', 'modules', 'services', 'tools', 'plugins', 'workspaces'])

const PACKAGE_ENTRIES = ['src/index', 'index', 'src/main', 'src/mod', 'mod', 'lib/index', 'src/lib']

export interface ImportResolver {
  /** The indexed path `spec` imported from `fromPath` points at, or undefined. */
  resolve(fromPath: string, spec: string): string | undefined
}

/**
 * A resolver over `paths` (every indexed file). `specifiers` is every bare
 * specifier the project imports; it decides which `@scope/*` names are
 * workspace packages. Without it, scoped imports are never mapped to a
 * workspace folder.
 */
export function createImportResolver(
  paths: Iterable<string>,
  opts: { specifiers?: Iterable<string> } = {},
): ImportResolver {
  const files = new Set<string>()
  const dirs = new Set<string>([''])
  const packageDirs = new Map<string, string[]>()
  for (const raw of paths) {
    const p = normalize(raw)
    if (!p) continue
    files.add(p)
    const segs = p.split('/')
    for (let i = 1; i < segs.length; i++) dirs.add(segs.slice(0, i).join('/'))
    for (let i = 0; i + 2 < segs.length; i++) {
      if (!WORKSPACE_ROOTS.has(segs[i])) continue
      const scoped = segs[i + 1].startsWith('@') && i + 3 < segs.length
      const name = scoped ? `${segs[i + 1]}/${segs[i + 2]}` : segs[i + 1]
      const dir = segs.slice(0, i + (scoped ? 3 : 2)).join('/')
      const list = packageDirs.get(name) ?? []
      if (!list.includes(dir)) list.push(dir)
      packageDirs.set(name, list)
    }
  }
  for (const list of packageDirs.values()) list.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))

  const tryFile = (base: string): string | undefined => {
    if (!base) return undefined
    const bases = [base]
    for (const [re, exts] of EMITTED_EXT) {
      if (re.test(base)) for (const ext of exts) bases.push(base.replace(re, ext))
    }
    for (const b of bases) {
      // Prune: the file's folder (or the folder itself, for an index) must exist.
      if (!dirs.has(dirOf(b)) && !dirs.has(b)) continue
      for (const suffix of FILE_SUFFIXES) {
        const candidate = b + suffix
        if (files.has(candidate)) return candidate
      }
    }
    return undefined
  }

  /** `<ancestor>/<under>/<rest>` from the importing file's folder up to the root. */
  const searchUp = (fromDir: string, unders: readonly string[], rest: string): string | undefined => {
    let dir: string | null = fromDir
    while (dir !== null) {
      for (const under of unders) {
        const root = join(dir, under)
        if (root && !dirs.has(root)) continue
        const hit = tryFile(join(root, rest))
        if (hit) return hit
      }
      dir = dir === '' ? null : dirOf(dir)
    }
    return undefined
  }

  // A scope is the workspace's own when at least two of the names imported
  // under it exist as workspace folders, and at least half of them do.
  const scopeNames = new Map<string, Set<string>>()
  for (const spec of opts.specifiers ?? []) {
    const m = /^(@[^/]+)\/([^/]+)/.exec(spec)
    if (!m) continue
    const set = scopeNames.get(m[1]) ?? new Set<string>()
    set.add(m[2])
    scopeNames.set(m[1], set)
  }
  const localScopes = new Set<string>()
  for (const [scope, names] of scopeNames) {
    const hits = [...names].filter((nm) => packageDirs.has(nm) || packageDirs.has(`${scope}/${nm}`)).length
    if (hits >= 2 && hits * 2 >= names.size) localScopes.add(scope)
  }

  const resolvePackage = (dir: string, sub: string): string | undefined => {
    if (sub) return tryFile(join(dir, `src/${sub}`)) ?? tryFile(join(dir, sub)) ?? tryFile(join(dir, `lib/${sub}`))
    for (const entry of PACKAGE_ENTRIES) {
      const hit = tryFile(join(dir, entry))
      if (hit) return hit
    }
    return undefined
  }

  const memo = new Map<string, string | null>()
  const resolveUncached = (fromPath: string, rawSpec: string): string | undefined => {
    const spec = rawSpec.split(/[?#]/)[0] ?? ''
    if (!spec || EXTERNAL_SPEC.test(spec)) return undefined
    const fromDir = dirOf(normalize(fromPath))

    if (spec.startsWith('.')) return tryFile(join(fromDir, spec))
    if (spec.startsWith('/')) return undefined

    for (const { prefix, under } of PREFIX_ALIASES) {
      if (spec.startsWith(prefix)) return searchUp(fromDir, under, spec.slice(prefix.length))
    }

    const scoped = /^(@[^/]+)\/([^/]+)(?:\/(.*))?$/.exec(spec)
    if (scoped) {
      const [, scope, name, sub = ''] = scoped
      if (localScopes.has(scope)) {
        const dir = packageDirs.get(`${scope}/${name}`)?.[0] ?? packageDirs.get(name)?.[0]
        if (dir) {
          const hit = resolvePackage(dir, sub)
          if (hit) return hit
        }
      }
      // tsconfig-style alias: `@components/x` → `src/components/x`.
      const aliasDir = scope.slice(1)
      return searchUp(fromDir, ['src', ''], sub ? `${aliasDir}/${name}/${sub}` : `${aliasDir}/${name}`)
    }

    // baseUrl-style: `components/Button` or `utils` → `<ancestor>/src/...`.
    return searchUp(fromDir, ['src'], spec)
  }

  return {
    resolve(fromPath: string, spec: string): string | undefined {
      const key = `${dirOf(normalize(fromPath))}|${spec}`
      const cached = memo.get(key)
      if (cached !== undefined) return cached ?? undefined
      const hit = resolveUncached(fromPath, spec)
      // A file never imports itself; the caller drops self-edges.
      memo.set(key, hit ?? null)
      return hit
    },
  }
}
