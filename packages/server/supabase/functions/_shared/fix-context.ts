/**
 * FILE: packages/server/supabase/functions/_shared/fix-context.ts
 * PURPOSE: The "Relevant code" the fix model sees: which files, in what
 *          order, and their FULL current contents from the base branch the
 *          PR will branch from.
 *
 * Why (2026-10-03): the context used to be codebase-index previews (RAG
 * chunks, `content_preview`), which are truncated. Eight real Sentry
 * dispatches ended in review_failed with the model saying "the retrieved
 * context truncates <file>" and "the code that emits 'fetch_patterns_failed'
 * was not in the context". Two changes fix that:
 *   1. distinctive literals from the report (quoted strings, snake/dotted/
 *      colon identifiers, the Sentry culprit, the route, stack-frame files)
 *      find the files that emit the error, ahead of weaker RAG hits;
 *   2. the top candidates are shown whole, with line numbers. A file that
 *      cannot be fetched falls back to its preview and is labelled so; a
 *      preview is never presented as the whole file.
 *
 * Pure: the GitHub read is injected, so vitest covers caps and labels
 * without a network. No Deno globals, no npm: specifiers.
 */

import type { BaseFileState } from './fix-file-guard.ts'
import { indexAgeLine } from './index-age.ts'
import { reportFramePaths } from './report-seeds.ts'

// ---------------------------------------------------------------------------
// Literal extraction
// ---------------------------------------------------------------------------

export const MAX_REPORT_LITERALS = 6

/**
 * Build output, deploy bundles and hashed chunks: a stack frame here names a
 * file that is not in the repo (e.g. Supabase's `dist-bundle/index.mjs`).
 */
export function isBundledPath(path: string): boolean {
  const p = path.replace(/\\/g, '/')
  return (
    /(?:^|\/)(?:dist|dist-[\w-]+|build|out|\.output|\.vercel|\.netlify|\.svelte-kit|bundle|bundles)\//i.test(p) ||
    /(?:^|\/)[^/]*bundle[^/]*\.[cm]?js$/i.test(p) ||
    /\.(?:min|chunk|bundle)\.[cm]?js$/i.test(p) ||
    /[-.][0-9a-f]{8,}\.[cm]?js$/i.test(p) ||
    /^(?:var\/task|tmp|deno|ext:|node:)/i.test(p)
  )
}

/** Built-in error class names and generic keys: they match everywhere. */
const STOP_WORDS = new Set(
  [
    'error', 'typeerror', 'referenceerror', 'syntaxerror', 'rangeerror', 'aborterror', 'networkerror',
    'chunkloaderror', 'securityerror', 'domexception', 'fetcherror', 'httperror', 'axioserror',
    'unhandledrejection', 'promiserejection', 'undefined', 'null', 'true', 'false', 'object',
    'request_id', 'user_id', 'project_id', 'report_id', 'error_code', 'status_code', 'created_at',
    'updated_at', 'event_id', 'trace_id', 'span_id', 'session_id',
  ].map((w) => w.toLowerCase()),
)

/** Code-search qualifiers: report text is untrusted, never let it steer the query. */
const SEARCH_QUALIFIER_RE = /(?:^|[\s"'])(?:repo|org|user|path|in|language|filename|extension|size|fork|is):/i

function isUrlish(s: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^www\./i.test(s) || /@[\w-]+\.[a-z]{2,}$/i.test(s)
}

function isNoise(s: string): boolean {
  return (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s) || // uuid
    /^[0-9a-f]{12,}$/i.test(s) || // hash
    /^v?\d+(?:\.\d+)+$/.test(s) || // version
    /^[\d\W_]+$/.test(s) // no letters
  )
}

/** A bare token is distinctive enough to search for. */
function isDistinctiveToken(t: string): boolean {
  if (t.length < 6 || t.length > 100) return false
  if (STOP_WORDS.has(t.toLowerCase()) || isUrlish(t) || isNoise(t)) return false
  if (/^(?:https?|ftp|mailto|file|data):/i.test(t)) return false
  if (t.includes('/')) return false // paths come from stack frames
  if (/\.(?:[cm]?[jt]sx?|json|py|rb|go|rs|md|css|html)$/i.test(t)) return false // a file name
  const snake = /^[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+$/.test(t)
  // fetchPartner / PartnerCard: one hump is enough once the name is long.
  const humps = (t.match(/[a-z0-9][A-Z]/g) ?? []).length
  const camel = /^[a-z]+(?:[A-Z][a-z0-9]+)+$/.test(t) && (humps >= 2 || t.length >= 10)
  const pascal = /^[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+$/.test(t) && (humps >= 2 || t.length >= 10) &&
    !/(?:Error|Exception)$/.test(t)
  const compound = /^[A-Za-z_$][\w$]*(?:[.:-][\w$]+)+$/.test(t) && /[a-z]/i.test(t) &&
    (/[_:]/.test(t) || /[a-z][A-Z]/.test(t) || (/-/.test(t) && /\d/.test(t)))
  return snake || camel || pascal || compound
}

/** A quoted string from the report is worth searching for. */
function isDistinctiveQuoted(q: string): boolean {
  const s = q.trim()
  if (s.length < 4 || s.length > 100) return false
  if (isUrlish(s) || isNoise(s) || SEARCH_QUALIFIER_RE.test(s)) return false
  if (/\s/.test(s)) return s.length >= 12 && s.split(/\s+/).length <= 8
  return isDistinctiveToken(s) || (s.length >= 6 && /[_.:-]/.test(s) && /[a-z]/i.test(s))
}

const QUOTED_RE = /(?:^|[\s([{:=,])(["'`])([^"'`\n]{3,100}?)\1(?=$|[\s)\]},.:;!?])/g
const TOKEN_RE = /[A-Za-z_$][\w$]*(?:[.:-][\w$]+)*/g

function quotedStrings(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(QUOTED_RE)) {
    const s = m[2].trim()
    if (isDistinctiveQuoted(s)) out.push(s)
  }
  return out
}

function tokens(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(TOKEN_RE)) {
    const t = m[0].replace(/[.:-]+$/, '')
    if (isDistinctiveToken(t)) out.push(t)
  }
  return out
}

/** `/checkout/[id]/confirm?x=1` → `/checkout/confirm`; null for `/` or a Sentry link. */
function routeLiteral(raw: string): string | null {
  let path = raw.trim()
  if (!path) return null
  if (/^https?:\/\//i.test(path)) {
    try {
      const u = new URL(path)
      if (/sentry\.io$/i.test(u.hostname)) return null
      path = u.pathname
    } catch {
      return null
    }
  }
  path = path.split(/[?#]/)[0] ?? ''
  const segments = path
    .split('/')
    .filter((s) => s && !/^[[:(]/.test(s) && !/^\d+$/.test(s) && !isNoise(s) && s.length <= 40)
    .slice(0, 3)
  if (segments.length === 0) return null
  const route = `/${segments.join('/')}`
  return route.length >= 4 ? route : null
}

export interface ReportForLiterals {
  summary?: unknown
  description?: unknown
  console_logs?: unknown
  custom_metadata?: unknown
  environment?: unknown
  /** The SDK's network log: a failed request's path names the handler and the code that calls it. */
  network_logs?: unknown
}

/**
 * The paths of a report's failed requests (status 400 or more), most frequent first, as route
 * literals (`/api/posts`). user-walk 2026-12-06: a fixer answered "the supplied code does not
 * include the frontend file or symbols that load /api/posts" four times while the report's
 * network log held 30 failed /api/posts calls that were never searched.
 */
export function failedRequestRoutes(networkLogs: unknown, max = 2): string[] {
  if (!Array.isArray(networkLogs)) return []
  const counts = new Map<string, number>()
  for (const l of networkLogs as Array<Record<string, unknown> | null>) {
    if (!l || typeof l !== 'object' || !(Number(l.status) >= 400) || typeof l.url !== 'string') continue
    const route = routeLiteral(l.url)
    if (route) counts.set(route, (counts.get(route) ?? 0) + 1)
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([r]) => r)
}

export interface ReportLiterals {
  /** Strings to search the code for, most distinctive first. */
  literals: string[]
  /** Repo-relative paths from the stack, bundle output removed. */
  framePaths: string[]
}

/**
 * Distinctive literals and stack-frame paths from a report, in priority
 * order: quoted strings, then identifiers from the title and error
 * messages, then the Sentry culprit, then the route.
 */
export function extractReportLiterals(report: ReportForLiterals): ReportLiterals {
  const str = (v: unknown) => (typeof v === 'string' ? v : '')
  const meta = (report.custom_metadata ?? {}) as { culprit?: unknown }
  const env = (report.environment ?? {}) as { url?: unknown }
  const logs = Array.isArray(report.console_logs) ? report.console_logs : []
  const logText = logs
    .filter((l) => {
      const level = (l as { level?: unknown } | null)?.level
      return level === 'error' || level === 'warn'
    })
    .slice(0, 10)
    .map((l) => {
      const entry = l as { message?: unknown; stack?: unknown }
      // The first stack line is "Type: message"; frame lines are paths.
      return [str(entry.message), str(entry.stack).split('\n')[0] ?? ''].join('\n')
    })
    .join('\n')
  const summary = str(report.summary)
  const description = str(report.description).slice(0, 4000)
  const culprit = str(meta.culprit)

  const ordered: string[] = [
    ...quotedStrings(`${summary}\n${description}\n${logText}\n${culprit}`),
    // The requests that failed, right after what the reporter quoted (the UI text).
    ...failedRequestRoutes(report.network_logs),
    ...tokens(`${summary}\n${description.split('\n')[0] ?? ''}\n${logText}`),
    ...tokens(culprit),
    ...tokens(description),
  ]
  const route = routeLiteral(str(env.url)) ?? routeLiteral(culprit.match(/(?:^|\s)(\/[\w\-/[\]:.]+)/)?.[1] ?? '')
  if (route) ordered.push(route)

  const literals: string[] = []
  const seen = new Set<string>()
  for (const l of ordered) {
    const key = l.toLowerCase()
    if (seen.has(key) || SEARCH_QUALIFIER_RE.test(` ${l}`)) continue
    // A token inside an already-kept quoted string adds nothing.
    if (literals.some((kept) => kept.includes(l))) continue
    seen.add(key)
    literals.push(l)
    if (literals.length >= MAX_REPORT_LITERALS) break
  }

  const framePaths = reportFramePaths({
    custom_metadata: report.custom_metadata,
    console_logs: report.console_logs,
  }).filter((p) => !isBundledPath(p))

  return { literals, framePaths: [...new Set(framePaths)].slice(0, 10) }
}

/**
 * What to search for, in order, for one literal: the literal itself, then
 * stems for strings the app builds at runtime. glot.it reports
 * `ota:manifest-504`, but its source holds `` `ota:${reason}` `` and
 * `` `manifest-${res.status}` ``, so only the stem `manifest-` is in the code.
 *   - a trailing number is cut, keeping the separator (`ota:manifest-`);
 *   - a namespace prefix before `:` or `.` is cut (`manifest-504`,
 *     `get_partner_failed`), then its trailing number too (`manifest-`).
 * Every term keeps at least 6 characters and a letter run of 3+, and the
 * caller verifies whichever term matched against the full file text.
 */
export function literalSearchTerms(literal: string): string[] {
  const out: string[] = [literal]
  const stripNumber = (s: string): string | null => {
    const m = /^(.*?[A-Za-z][^\d]*?[-_:./]?)\d{2,}$/.exec(s)
    return m && m[1] !== s ? m[1] : null
  }
  const tails = (s: string): string[] => {
    const t: string[] = []
    const colon = s.lastIndexOf(':')
    if (colon > 0 && colon < s.length - 1) t.push(s.slice(colon + 1))
    const dot = s.indexOf('.')
    if (dot > 0 && dot < s.length - 1 && !/\s/.test(s)) t.push(s.slice(dot + 1))
    return t
  }
  const add = (s: string | null) => {
    if (!s || s.length < 6 || !/[A-Za-z]{3,}/.test(s) || out.includes(s)) return
    out.push(s)
  }
  add(stripNumber(literal))
  for (const t of tails(literal)) {
    add(t)
    add(stripNumber(t))
  }
  return out.slice(0, 4)
}

// ---------------------------------------------------------------------------
// Candidate ranking
// ---------------------------------------------------------------------------

export interface PreviewChunk {
  text: string
  lineStart: number | null
  lineEnd: number | null
  readAt?: string
}

export interface ContextCandidate {
  path: string
  /** Literals a search said this file contains (verified against the full text later). */
  literals: string[]
  /** The file appears in the report's stack trace. */
  inStack: boolean
  /** Best RAG similarity, when the index matched it. */
  ragSimilarity: number | null
  /** Index preview chunks: the fallback when the full file cannot be read. */
  previews: PreviewChunk[]
  /** Import-graph closeness to the evidence files (repo-map.ts), 0 to 1.5. */
  repoMapScore?: number
  /** The evidence file this one is connected to by an import. */
  neighbourOf?: { path: string; relation: 'imported by' | 'imports' }
  /** Why the file was put first regardless of score (pinContextCandidate). */
  pinned?: string
}

// ---------------------------------------------------------------------------
// Repo attribution
// ---------------------------------------------------------------------------

/**
 * Which linked repo an index path belongs to. The codebase index
 * (`project_codebase_files`, `match_codebase_files`) is keyed by project, not
 * repo, so in a multi-repo project a RAG hit may be another repo's file:
 * solo-boss-cloud's frontend and backend both own `src/**`.
 *   - target:  only the target repo's path globs cover it;
 *   - other:   the target's globs do not cover it (it cannot be the target's);
 *   - unknown: another linked repo claims it too. Usable only after a read
 *              from the target repo succeeds, and its index preview (which
 *              may be the other repo's text) is never shown.
 */
export type RepoAttribution = 'target' | 'other' | 'unknown'

export interface LinkedRepoScope {
  /** The target repo's `path_globs`; null or empty = the whole repo. */
  targetGlobs: readonly string[] | null
  /** `path_globs` of every OTHER repo linked to the project. */
  otherRepoGlobs: ReadonlyArray<readonly string[] | null>
}

/** `src/**` → `src`, `./apps/web/*` → `apps/web`; '' covers everything. */
export function globRoot(glob: string): string {
  return glob.trim().replace(/\\/g, '/').replace(/\/\*\*?$/, '').replace(/^\.?\//, '').replace(/\/+$/, '')
}

/** True when `path` is under one of `globs` (null or empty = everything). */
export function underRepoGlobs(path: string, globs: readonly string[] | null): boolean {
  if (!globs || globs.length === 0) return true
  const p = path.replace(/\\/g, '/').replace(/^\.?\/+/, '')
  return globs.some((g) => {
    const root = globRoot(g)
    return root === '' || p === root || p.startsWith(`${root}/`)
  })
}

export function attributeIndexPath(path: string, scope: LinkedRepoScope): RepoAttribution {
  if (!underRepoGlobs(path, scope.targetGlobs)) return 'other'
  if (scope.otherRepoGlobs.length === 0) return 'target'
  return scope.otherRepoGlobs.some((g) => underRepoGlobs(path, g)) ? 'unknown' : 'target'
}

export interface CandidateSources {
  /** path → literals found in it by code search on the TARGET repo. */
  literalHits: ReadonlyMap<string, readonly string[]>
  /** path → literals found in it by the project-wide index (attributed). */
  indexLiteralHits?: ReadonlyMap<string, readonly string[]>
  /** Stack-frame paths taken as-is (only ever read from the target repo). */
  framePaths: readonly string[]
  /** Stack-frame paths matched in the project-wide index (attributed). */
  indexFramePaths?: readonly string[]
  /** RAG rows from the project-wide index (one per chunk; attributed). */
  rag: ReadonlyArray<{
    filePath: string
    preview: string
    similarity: number
    lineStart?: number | null
    lineEnd?: number | null
    /** The last time this was the file's text (withReadTimes). */
    readAt?: string
  }>
  /**
   * Attribution for index-derived paths. Omitted = single-repo project:
   * every index path is the target's.
   */
  attribute?: (path: string) => RepoAttribution
  /**
   * Files the report itself names as the place to fix (a native_config
   * report's config file, ADR 0086). Each goes first, in the order given,
   * labelled with `why` and merged with any other evidence for the same path,
   * and seeds the repo map (repo-map.ts), so the files that import it rank
   * near it. A path another linked repo owns is dropped, unless `anyScope`:
   * the AI and agents scan read that very file from this repo (ADR 0101), so a
   * root file like `.claude/settings.json` is the repo's even when its
   * path_globs name only source folders.
   */
  pinnedPaths?: ReadonlyArray<PinnedFile>
}

/** A file the report itself names as the place to fix (CandidateSources.pinnedPaths). */
export interface PinnedFile {
  path: string
  why: string
  anyScope?: boolean
  /** Text the file is read around when it is over the per-file cap (a lockfile: the package's name). */
  literals?: readonly string[]
}

/**
 * Merge every source into one list per path, strongest first: each literal
 * the file contains (up to 3) outweighs a stack frame, which outweighs any
 * RAG similarity. Ties keep the order the sources arrived in.
 *
 * Index-derived paths another linked repo owns are dropped; paths of
 * unknown ownership are kept without their index previews, so they appear
 * only if the read from the target repo finds them.
 */
/**
 * Tests, specs and docs repeat the strings a report quotes, but the fix
 * belongs in the source that renders them: the-wanting-mind's AppNudge.tsx
 * lost its context slot to a unit test, a Playwright spec and a README that
 * contain "Read on the app". They rank below source with the same evidence.
 */
export const TEST_OR_DOC_PENALTY = 2.5
const TEST_OR_DOC = /(^|\/)(__tests__|__mocks__|tests?|e2e|specs?|docs?)\/|\.(test|spec|stories)\.[cm]?[jt]sx?$|\.(md|mdx)$/i

export function isTestOrDocPath(path: string): boolean {
  return TEST_OR_DOC.test(path)
}

export function rankContextCandidates(sources: CandidateSources): ContextCandidate[] {
  const attribute = sources.attribute ?? (() => 'target' as const)
  const byPath = new Map<string, ContextCandidate>()
  const get = (raw: string): ContextCandidate => {
    const path = raw.replace(/\\/g, '/').replace(/^\.?\/+/, '')
    let c = byPath.get(path)
    if (!c) {
      c = { path, literals: [], inStack: false, ragSimilarity: null, previews: [] }
      byPath.set(path, c)
    }
    return c
  }
  const addLiterals = (path: string, lits: readonly string[]) => {
    const c = get(path)
    for (const l of lits) if (!c.literals.includes(l)) c.literals.push(l)
  }
  for (const [path, lits] of sources.literalHits) addLiterals(path, lits)
  for (const [path, lits] of sources.indexLiteralHits ?? []) {
    if (attribute(path) !== 'other') addLiterals(path, lits)
  }
  for (const p of sources.framePaths) get(p).inStack = true
  for (const p of sources.indexFramePaths ?? []) {
    if (attribute(p) !== 'other') get(p).inStack = true
  }
  for (const r of sources.rag) {
    const owner = attribute(r.filePath)
    if (owner === 'other') continue
    const c = get(r.filePath)
    c.ragSimilarity = Math.max(c.ragSimilarity ?? 0, r.similarity)
    // An unknown-owner preview may be another repo's text: never show it.
    if (r.preview && owner === 'target') {
      c.previews.push({ text: r.preview, lineStart: r.lineStart ?? null, lineEnd: r.lineEnd ?? null, ...(r.readAt ? { readAt: r.readAt } : {}) })
    }
  }
  const pinOrder = new Map<string, number>()
  for (const p of sources.pinnedPaths ?? []) {
    if (!p.anyScope && attribute(p.path) === 'other') continue
    const c = get(p.path)
    if (pinOrder.has(c.path)) continue
    c.pinned = p.why
    if (p.literals) addLiterals(c.path, p.literals)
    pinOrder.set(c.path, pinOrder.size)
  }
  const pinRank = (c: ContextCandidate) => pinOrder.get(c.path) ?? pinOrder.size
  const score = (c: ContextCandidate) =>
    3 * Math.min(c.literals.length, 3) + (c.inStack ? 2 : 0) + (c.ragSimilarity ?? 0) -
    (isTestOrDocPath(c.path) ? TEST_OR_DOC_PENALTY : 0)
  return [...byPath.values()]
    .map((c, i) => ({ c, i, s: score(c) }))
    .sort((a, b) => pinRank(a.c) - pinRank(b.c) || b.s - a.s || a.i - b.i)
    .map(({ c }) => {
      c.previews.sort((a, b) => (a.lineStart ?? 0) - (b.lineStart ?? 0))
      return c
    })
}

/**
 * The config file a native_config report (ADR 0086) is about: the file that
 * sets a key the plugin never reads. The fix is an edit to that file, yet no
 * literal, stack frame or RAG hit points at it (glot.it's capacitor.config.ts
 * set GoogleAuth.serverClientId; the error came from Play services). Null for
 * any other report, and for a path that is not a plain repo-relative one.
 */
export function nativeConfigPath(report: { source?: unknown; environment?: unknown }): string | null {
  if (report.source !== 'native_config') return null
  const env = report.environment
  if (!env || typeof env !== 'object') return null
  const raw = (env as { configPath?: unknown }).configPath
  if (typeof raw !== 'string') return null
  const path = raw.trim().replace(/\\/g, '/').replace(/^\.?\/+/, '')
  if (!path || /^[a-z]:/i.test(path) || path.split('/').some((seg) => seg === '..' || seg === '')) return null
  return path
}

/**
 * The file an AI and agents scan finding names (ADR 0101): an agent rules file,
 * an MCP config, a model-call file. Like a config check's file, nothing else
 * finds it (`.claude/settings.json` has no stack frame and no RAG chunk), so the
 * fix model never saw it and asked a person instead. Null for any other report.
 */
export function scanFlaggedPath(report: { source?: unknown; environment?: unknown }): string | null {
  if (report.source !== 'ai_scan') return null
  const raw = ((report.environment ?? null) as { aiScan?: { file?: unknown } } | null)?.aiScan?.file
  if (typeof raw !== 'string') return null
  const path = raw.trim().replace(/\\/g, '/').replace(/^\.?\/+/, '')
  if (!path || /^[a-z]:/i.test(path) || path.split('/').some((seg) => seg === '..' || seg === '')) return null
  return path
}

/** A lockfile's manifest, in the same folder (lockfiles/index.ts MANIFEST_FOR, without its parsers). */
const LOCKFILE_MANIFEST: Readonly<Record<string, string>> = {
  'pnpm-lock.yaml': 'package.json',
  'package-lock.json': 'package.json',
  'npm-shrinkwrap.json': 'package.json',
  'yarn.lock': 'package.json',
  'bun.lock': 'package.json',
  'composer.lock': 'composer.json',
  'poetry.lock': 'pyproject.toml',
  'uv.lock': 'pyproject.toml',
  'Pipfile.lock': 'Pipfile',
  'Cargo.lock': 'Cargo.toml',
  'Gemfile.lock': 'Gemfile',
  'go.sum': 'go.mod',
}
/** The npm lockfiles tried at the root when an advisory names none. */
const ROOT_NPM_LOCKFILES = ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock'] as const
/** Most files an advisory pins: the fix model reads FULL_CONTEXT_LIMITS.maxFiles in all. */
const MAX_DEPENDENCY_PINS = 5

function safeRepoPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const path = raw.trim().replace(/\\/g, '/').replace(/^\.?\/+/, '')
  if (!path || /^[a-z]:/i.test(path) || path.split('/').some((seg) => seg === '..' || seg === '')) return null
  return path
}

/**
 * The files a dependency advisory's fix edits (vuln-watch, source `security_advisory`): each
 * lockfile the package was found in (`environment.sources`), the manifest beside it, and the
 * root package.json of an npm app. Nothing else points at them: no stack frame, no literal in
 * code, no RAG hit, so the fix model was given none and answered "The provided code does not
 * include package.json or package-lock.json" (report a3cfe2c9, cross-spawn 7.0.6, 2026-12-09,
 * F31). Manifests come first (small, and where the bump goes), then the lockfiles, read around the
 * package's name when over the per-file cap. Empty for any other report.
 */
export function dependencyFilePins(report: { source?: unknown; environment?: unknown }): PinnedFile[] {
  const env = (report.environment && typeof report.environment === 'object' ? report.environment : {}) as {
    package?: unknown
    ecosystem?: unknown
    sources?: unknown
  }
  // Only the report's own source: the environment of a widget report is written by whoever sends it.
  if (report.source !== 'security_advisory') return []
  const pkg = typeof env.package === 'string' && env.package.trim() ? env.package.trim() : null
  const literals = pkg ? [pkg] : []
  const npm = env.ecosystem === 'npm' || env.ecosystem == null
  const sources = (Array.isArray(env.sources) ? env.sources : []).map(safeRepoPath).filter((p): p is string => p !== null)
  const locks = sources.length > 0 ? sources : npm ? [...ROOT_NPM_LOCKFILES] : []
  const manifests: PinnedFile[] = []
  const lockPins: PinnedFile[] = []
  const name = pkg ?? 'the package'
  for (const src of locks) {
    const slash = src.lastIndexOf('/')
    const dir = slash < 0 ? '' : src.slice(0, slash + 1)
    const manifest = LOCKFILE_MANIFEST[src.slice(slash + 1)]
    if (manifest) manifests.push({ path: `${dir}${manifest}`, why: `the manifest that pins ${name}'s version`, literals })
    lockPins.push({ path: src, why: manifest ? `the lockfile that installs ${name}` : `the file that pins ${name}`, literals })
  }
  if (npm) manifests.push({ path: 'package.json', why: "the app's root manifest", literals })
  const seen = new Set<string>()
  return [...manifests, ...lockPins].filter((p) => (seen.has(p.path) ? false : (seen.add(p.path), true))).slice(0, MAX_DEPENDENCY_PINS)
}

/**
 * For a cloud agent (it has the whole repo, and "Relevant Code" is only a RAG hint): the files a
 * dependency advisory's fix edits, named so it opens them. Report a3cfe2c9 went to a cloud agent,
 * which answered "The provided code does not include package.json or package-lock.json" (F31).
 * Empty for any other report.
 */
export function dependencyFilesNote(report: { source?: unknown; environment?: unknown }): string {
  const pins = dependencyFilePins(report)
  if (pins.length === 0) return ''
  return `This is a dependency advisory. The fix is a version change in the app's manifests and lockfiles, not in the code below. Open these in your checkout (skip any that do not exist): ${pins.map((p) => '`' + p.path + '`').join(', ')}. Change the manifest that pins the package, or add an override, then regenerate the lockfile with the repository's own package manager.`
}

const FIX_TEST_PATHS = [/__tests__\//, /\.test\./, /\.spec\./, /^test\//, /^tests\//]

/**
 * May a fix write `path`? Every glob of the target repo counts, matched on whole
 * path segments; test files are allowed anywhere. `scanPath` is the one file an
 * AI and agents scan finding names (ADR 0101): the scan read it from this repo,
 * so its fix may write it even when the globs name only source folders
 * (`.claude/settings.json`, `.mcp.json`). No other path gets that pass.
 */
export function fixPathInScope(path: string, pathGlobs: readonly string[] | null, scanPath: string | readonly string[] | null = null): boolean {
  if (!pathGlobs || pathGlobs.length === 0) return true
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.?\/+/, '')
  const p = norm(path)
  // The report's own files (a scan finding's file; a dependency advisory's manifests and lockfiles).
  const own = scanPath == null ? [] : typeof scanPath === 'string' ? [scanPath] : scanPath
  if (own.some((o) => o && p === norm(o))) return true
  if (FIX_TEST_PATHS.some((re) => re.test(p))) return true
  return underRepoGlobs(p, pathGlobs)
}

/** The npm package an "MCP server runs an unpinned package" finding names (its subject is `server:package[@tag]`), or null. */
export function unpinnedPackage(report: { source?: unknown; environment?: unknown }): string | null {
  if (report.source !== 'ai_scan') return null
  const scan = ((report.environment ?? null) as { aiScan?: { ruleId?: unknown; subject?: unknown } } | null)?.aiScan
  if (scan?.ruleId !== 'mcp_unpinned' || typeof scan.subject !== 'string') return null
  const spec = scan.subject.slice(scan.subject.indexOf(':') + 1)
  const m = /^(@[a-z0-9][\w.-]*\/[a-z0-9][\w.-]*|[a-z0-9][\w.-]*)(@[^@/\s]*)?$/i.exec(spec)
  return m ? m[1]! : null
}

/**
 * `path` first, ahead of every scored candidate, labelled with `why`. An
 * existing candidate for it keeps its signals and moves up; otherwise a bare
 * one is added. Call after the repo map, which re-sorts by score.
 */
export function pinContextCandidate(candidates: readonly ContextCandidate[], path: string, why: string, literals: readonly string[] = []): ContextCandidate[] {
  const existing = candidates.find((c) => c.path === path)
  const pinned: ContextCandidate = existing
    ? { ...existing, pinned: why, literals: [...new Set([...existing.literals, ...literals])] }
    : { path, literals: [...literals], inStack: false, ragSimilarity: null, previews: [], pinned: why }
  return [pinned, ...candidates.filter((c) => c.path !== path)]
}

// ---------------------------------------------------------------------------
// Full-file context
// ---------------------------------------------------------------------------

export const FULL_CONTEXT_LIMITS = {
  maxFiles: 8,
  maxFileBytes: 60_000,
  maxTotalBytes: 200_000,
} as const

export interface FullContextOptions {
  maxFiles?: number
  maxFileBytes?: number
  maxTotalBytes?: number
  /** Lines of context on each side of a literal in an excerpt of an oversized file. */
  excerptRadius?: number
  /**
   * The repo-map section (repo-map.ts `renderRepoMap`), given the files read
   * in full or in part and a byte cap. Its bytes come out of maxTotalBytes.
   */
  repoMap?: (exclude: ReadonlySet<string>, maxBytes: number) => string
  /** Byte cap for the repo map (default 6 KB). */
  repoMapMaxBytes?: number
  /**
   * A section the prompt shows beside the files: the known native error
   * playbook (ADR 0086). Its bytes come out of maxTotalBytes like the repo
   * map's, at most a tenth; a longer one is cut at a line end and says so.
   */
  playbook?: string
}

export interface ContextFileOutcome {
  path: string
  shown: 'full' | 'excerpt' | 'preview' | 'omitted'
  /** Why the file is not shown in full (absent for `full`). */
  reason?: string
}

export interface FullFileContext {
  /** The "Relevant code" section body. Empty when nothing could be shown. */
  text: string
  outcomes: ContextFileOutcome[]
  /** Files shown in any form (full, excerpt or preview). */
  shownCount: number
  /** Every base-branch state read (the same commit the PR branches from). */
  states: Map<string, BaseFileState>
  /** Bytes of the repo-map section (0 when there is none). */
  repoMapBytes: number
  /** The playbook as it fits the budget ('' when there is none): put this in the prompt. */
  playbook: string
  /** Bytes of `playbook`, counted in the total. */
  playbookBytes: number
}

const SECTION_CUT_NOTE = '(The rest is cut to fit the context budget.)'

/** `text` trimmed, cut at a line end to at most `maxBytes` with a note when it is longer. */
function fitSection(text: string, maxBytes: number): string {
  const t = text.trim()
  if (!t || utf8Bytes(t) <= maxBytes) return t
  const kept: string[] = []
  let used = utf8Bytes(SECTION_CUT_NOTE)
  for (const line of t.split('\n')) {
    const bytes = utf8Bytes(line) + 1
    if (used + bytes > maxBytes) break
    kept.push(line)
    used += bytes
  }
  return kept.length > 0 ? `${kept.join('\n')}\n${SECTION_CUT_NOTE}` : ''
}

const utf8Bytes = (s: string) => new TextEncoder().encode(s).length
const kb = (n: number) => `${Math.round(n / 1000)} KB`

function splitLines(text: string): string[] {
  const lines = text.split('\n').map((l) => l.replace(/\r$/, ''))
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

function numbered(lines: readonly string[], firstLine: number, width: number): string {
  return lines.map((l, i) => `${String(firstLine + i).padStart(width)} | ${l}`).join('\n')
}

function describeSignals(c: ContextCandidate, verified: readonly string[]): string {
  const parts: string[] = []
  if (c.pinned) parts.push(c.pinned)
  if (verified.length > 0) parts.push(`contains ${verified.map((l) => `\`${l}\``).join(', ')}`)
  if (c.inStack) parts.push('in the stack trace')
  if (c.neighbourOf && verified.length === 0 && !c.inStack) {
    parts.push(`${c.neighbourOf.relation} ${c.neighbourOf.path}`)
  }
  return parts.length > 0 ? `; ${parts.join('; ')}` : ''
}

function renderPreview(c: ContextCandidate, why: string): string | null {
  if (c.previews.length === 0) return null
  const blocks = c.previews.map((p) => {
    const lines = splitLines(p.text)
    return p.lineStart != null
      ? numbered(lines, p.lineStart, String(p.lineStart + lines.length).length)
      : lines.join('\n')
  })
  // Every part of a file was read at the same time.
  const age = indexAgeLine(c.previews.find((p) => p.readAt)?.readAt)
  const lineCount = c.previews.reduce((n, p) => n + splitLines(p.text).length, 0)
  return [
    `--- ${c.path} (preview only, ${lineCount} lines; ${why}. This is NOT the whole file: do not write edits for text you cannot see here) ---`,
    ...(age ? [age] : []),
    blocks.join('\n…\n'),
  ].join('\n')
}

/** The longest enclosing function an excerpt shows whole (lines and bytes). */
export const ENCLOSING_MAX_LINES = 200
export const ENCLOSING_MAX_BYTES = 8_000

// A line that starts a function, method or class in the languages the index holds (JS/TS, Python,
// Go, Rust, Swift, Kotlin, Java, Dart, Ruby, PHP). A heuristic: when nothing matches, the excerpt
// keeps its ±radius window.
const DECLARATION_RE =
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\b|class\b|def\s|fn\s|func\s|fun\s|(?:public|private|protected|internal|static|override|final)\s|(?:const|let|var)\s+[\w$]+\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[\w$]+\s*=>)|(?!(?:if|for|while|switch|catch|with|else|return|await|new)\b)[\w$]+\s*\([^)]*\)\s*\{\s*$)/

const indentOf = (l: string) => l.length - l.trimStart().length
/** A line's braces, without the text of strings and line comments. */
function braceDelta(line: string): number {
  const code = line.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""').replace(/\/\/.*$/, '').replace(/#.*$/, (m) => (/^#\s*(include|define)/.test(m) ? m : ''))
  let d = 0
  for (const ch of code) d += ch === '{' ? 1 : ch === '}' ? -1 : 0
  return d
}

/**
 * @internal Exported for tests only. The lines [start, end] of the function or class around
 * `anchor`, found by the nearest declaration above it (at the anchor's indentation or less) and
 * its matching close: braces, or for an indented language the next line back at the
 * declaration's indentation. Null when none is found or it is over the caps.
 */
export function enclosingBlock(lines: readonly string[], anchor: number, maxLines = ENCLOSING_MAX_LINES, maxBytes = ENCLOSING_MAX_BYTES): [number, number] | null {
  const anchorIndent = lines[anchor]?.trim() ? indentOf(lines[anchor]!) : Number.MAX_SAFE_INTEGER
  let start = -1
  for (let i = anchor; i >= Math.max(0, anchor - maxLines); i--) {
    const l = lines[i]!
    if (l.trim() && DECLARATION_RE.test(l) && indentOf(l) <= anchorIndent) {
      start = i
      break
    }
  }
  if (start < 0) return null
  let end = -1
  if (lines.slice(start, Math.min(lines.length, start + 3)).some((l) => l.includes('{'))) {
    let depth = 0
    let opened = false
    for (let i = start; i < Math.min(lines.length, start + maxLines); i++) {
      depth += braceDelta(lines[i]!)
      if (depth > 0) opened = true
      if (opened && depth <= 0) {
        end = i
        break
      }
    }
  } else {
    const base = indentOf(lines[start]!)
    for (let i = start + 1; i < Math.min(lines.length, start + maxLines + 1); i++) {
      if (lines[i]!.trim() && indentOf(lines[i]!) <= base) {
        end = i - 1
        break
      }
      if (i === lines.length - 1) end = i
    }
  }
  if (end < anchor || end - start + 1 > maxLines) return null
  if (utf8Bytes(lines.slice(start, end + 1).join('\n')) > maxBytes) return null
  return [start, end]
}

/**
 * Windows around each line containing a verified literal (or, with `chunkAnchors`, each index
 * chunk the search matched): the whole enclosing function when it fits the caps, else ±radius
 * lines. A window cut through a function made the agent refuse ("the retry branch is truncated").
 */
function renderExcerpt(c: ContextCandidate, lines: readonly string[], verified: readonly string[], radius: number, maxBytes: number, why: string, chunkAnchors: readonly number[] = []): string | null {
  const anchors: number[] = []
  lines.forEach((l, i) => {
    if (verified.some((lit) => l.includes(lit))) anchors.push(i)
  })
  const fromChunks = anchors.length === 0
  if (fromChunks) anchors.push(...chunkAnchors.filter((a) => a >= 0 && a < lines.length))
  if (anchors.length === 0) return null
  const ranges = anchors.map((a) => ({ a, block: enclosingBlock(lines, a) }))
  // A search chunk alone is shown this way only when it lands in a function; else its preview.
  if (fromChunks && ranges.every((r) => !r.block)) return null
  const windows: Array<[number, number]> = []
  for (const { a, block } of ranges.sort((x, y) => (x.block?.[0] ?? x.a - radius) - (y.block?.[0] ?? y.a - radius))) {
    const lo = block ? block[0] : Math.max(0, a - radius)
    const hi = block ? block[1] : Math.min(lines.length - 1, a + radius)
    const last = windows[windows.length - 1]
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi)
    else windows.push([lo, hi])
  }
  const width = String(lines.length).length
  const parts: string[] = []
  let used = 0
  const shownRanges: string[] = []
  for (const [lo, hi] of windows) {
    const block = numbered(lines.slice(lo, hi + 1), lo + 1, width)
    if (used + block.length > maxBytes && parts.length > 0) break
    parts.push(block)
    shownRanges.push(`${lo + 1}-${hi + 1}`)
    used += block.length
  }
  return [
    `--- ${c.path} (excerpt only, lines ${shownRanges.join(', ')} of ${lines.length}${ranges.some((r) => r.block) ? ', each hit shown with its whole function' : ''}; ${why}${describeSignals(c, verified)}. Edits are allowed only for text shown here) ---`,
    parts.join('\n…\n'),
  ].join('\n')
}

/**
 * Read the top candidates in full from the base branch and render them.
 *
 * Caps: `maxFiles` candidates are read; each shown whole only when it is at
 * most `maxFileBytes` and the running total stays within `maxTotalBytes`.
 * A file over a cap is shown as an excerpt around the literals it contains,
 * else as its index preview, and the header says which and why. A file the
 * base branch does not have is dropped (a stale index path must never invite
 * edits). A literal-search hit whose text does not actually contain the
 * literal, with no other signal, is dropped as a false positive.
 *
 * `readFile` null means no GitHub access: every file falls back to its preview.
 */
export async function buildFullFileContext(
  candidates: readonly ContextCandidate[],
  readFile: ((path: string) => Promise<BaseFileState>) | null,
  opts: FullContextOptions = {},
): Promise<FullFileContext> {
  const maxFiles = opts.maxFiles ?? FULL_CONTEXT_LIMITS.maxFiles
  const maxFileBytes = opts.maxFileBytes ?? FULL_CONTEXT_LIMITS.maxFileBytes
  const maxTotalBytes = opts.maxTotalBytes ?? FULL_CONTEXT_LIMITS.maxTotalBytes
  const radius = opts.excerptRadius ?? 30

  const picked = candidates.slice(0, maxFiles)
  const states = new Map<string, BaseFileState>()
  if (readFile) {
    const read = await Promise.all(
      picked.map(async (c) => {
        try {
          return await readFile(c.path)
        } catch (err) {
          return { kind: 'unreadable', detail: String(err).slice(0, 120) } as BaseFileState
        }
      }),
    )
    picked.forEach((c, i) => states.set(c.path, read[i]))
  }

  const blocks: string[] = []
  const outcomes: ContextFileOutcome[] = []
  // The repo map and the playbook are counted first, so their bytes come out
  // of the same budget as the files (each at most a tenth of it).
  const mapText = opts.repoMap
    ? opts.repoMap(new Set(picked.map((c) => c.path)), Math.min(opts.repoMapMaxBytes ?? 6_000, Math.floor(maxTotalBytes / 10)))
    : ''
  const repoMapBytes = mapText ? utf8Bytes(mapText) : 0
  const playbook = fitSection(opts.playbook ?? '', Math.floor(maxTotalBytes / 10))
  const playbookBytes = playbook ? utf8Bytes(playbook) : 0
  let totalBytes = repoMapBytes + playbookBytes

  const fallback = (c: ContextCandidate, why: string, lines?: string[], verified: string[] = []) => {
    // A search hit without a literal (RAG) anchors on the middle of each index chunk it matched.
    const chunkAnchors = c.previews
      .filter((p) => p.lineStart != null)
      .map((p) => Math.floor(((p.lineStart ?? 1) + (p.lineEnd ?? p.lineStart ?? 1)) / 2) - 1)
    const excerpt = lines ? renderExcerpt(c, lines, verified, radius, Math.min(maxFileBytes, 20_000), why, chunkAnchors) : null
    if (excerpt) {
      blocks.push(excerpt)
      outcomes.push({ path: c.path, shown: 'excerpt', reason: why })
      return
    }
    const preview = renderPreview(c, why)
    if (preview) {
      blocks.push(preview)
      outcomes.push({ path: c.path, shown: 'preview', reason: why })
      return
    }
    outcomes.push({ path: c.path, shown: 'omitted', reason: why })
  }

  for (const c of picked) {
    const state = states.get(c.path)
    if (!state) {
      fallback(c, 'full file unavailable: no GitHub access')
      continue
    }
    if (state.kind === 'absent') {
      outcomes.push({ path: c.path, shown: 'omitted', reason: 'not found on the base branch' })
      continue
    }
    if (state.kind === 'unreadable') {
      fallback(c, `full file unavailable: ${state.detail}`)
      continue
    }
    const verified = c.literals.filter((l) => state.contents.includes(l))
    if (verified.length === 0 && c.literals.length > 0 && !c.inStack && c.ragSimilarity == null && !c.pinned) {
      outcomes.push({ path: c.path, shown: 'omitted', reason: 'search hit does not contain the literal' })
      continue
    }
    const bytes = utf8Bytes(state.contents)
    const lines = splitLines(state.contents)
    if (bytes > maxFileBytes) {
      fallback(c, `file is ${kb(bytes)}, over the ${kb(maxFileBytes)} per-file cap`, lines, verified)
      continue
    }
    if (totalBytes + bytes > maxTotalBytes) {
      fallback(c, `the ${kb(maxTotalBytes)} total context cap was reached`, lines, verified)
      continue
    }
    totalBytes += bytes
    blocks.push(
      [
        `--- ${c.path} (full file, ${lines.length} lines${describeSignals(c, verified)}) ---`,
        numbered(lines, 1, String(lines.length).length),
      ].join('\n'),
    )
    outcomes.push({ path: c.path, shown: 'full' })
  }

  for (const c of candidates.slice(maxFiles)) {
    outcomes.push({ path: c.path, shown: 'omitted', reason: `over the ${maxFiles}-file cap` })
  }

  const notShown = outcomes.filter((o) => o.shown === 'omitted')
  if (notShown.length > 0 && blocks.length > 0) {
    blocks.push(`Not shown: ${notShown.map((o) => `${o.path} (${o.reason})`).join('; ')}.`)
  }
  if (mapText) blocks.push(mapText)

  return {
    text: blocks.join('\n\n'),
    outcomes,
    shownCount: outcomes.filter((o) => o.shown !== 'omitted').length,
    states,
    repoMapBytes,
    playbook,
    playbookBytes,
  }
}

// ---------------------------------------------------------------------------
// i18n hop. A report quotes on-screen text ("Read on the app"); in a
// translated app that text lives only in a locale file, and the component
// says t("readOnApp"). Searching the text finds the locale file, never the
// code that renders it (the-wanting-mind 08d0ecde: the fix agent got the
// locale strings but not AppNudge.tsx, twice). These helpers find the key so
// the worker can search for its use.
// ---------------------------------------------------------------------------

const LOCALE_DIR = /(^|\/)(locales?|i18n|lang|langs|translations?|messages)\//i

/** A JSON translation file: under a locales/i18n/lang/messages folder. */
export function isLocaleFile(path: string): boolean {
  return path.toLowerCase().endsWith('.json') && LOCALE_DIR.test(path)
}

/**
 * Keys in a translation file whose string value contains `text`
 * (case-insensitive): each as its dotted path and, when nested, its leaf
 * name too, since code calls either `t("a.b")` or `t("b", { ns })`.
 */
export function localeKeysForText(json: string, text: string, max = 3): string[] {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch {
    return []
  }
  const needle = text.trim().toLowerCase()
  if (needle.length < 4) return []
  const out: string[] = []
  const walk = (node: unknown, path: string[]) => {
    if (out.length >= max * 2) return
    if (typeof node === 'string') {
      if (node.toLowerCase().includes(needle) && path.length > 0) {
        const dotted = path.join('.')
        if (!out.includes(dotted)) out.push(dotted)
        const leaf = path[path.length - 1]
        if (path.length > 1 && /^[A-Za-z_][\w-]{2,}$/.test(leaf) && !out.includes(leaf)) out.push(leaf)
      }
      return
    }
    if (node && typeof node === 'object' && !Array.isArray(node)) {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) walk(v, [...path, k])
    }
  }
  walk(data, [])
  return out.slice(0, max)
}
