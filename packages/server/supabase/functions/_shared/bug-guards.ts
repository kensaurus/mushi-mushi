/**
 * FILE: packages/server/supabase/functions/_shared/bug-guards.ts
 * PURPOSE: Bug guards (ADR 0129), the pure part. A guard is a test that the
 *          host's Mushi verify run saw fail on a bug's code and pass on its
 *          fix's code, bound to one report. The proof record is the source of
 *          truth; a `mushi-report: <uuid>` comment in the test is only a pointer.
 *
 *          - provenTests / guardRows: the guards a shipped fix earns, from its
 *            fix_merge_gates rows (the passing fail_to_pass gate). Never inferred.
 *          - guardsItem: Mushi check's `guards` item. A pull request that deletes,
 *            skips or weakens a registered guard holds when an agent or Mushi
 *            opened it, and is a note naming the guard and its report when a
 *            person did (ADR 0129 §2, the 0127 §2 split).
 *          - guardChangesOnMerge: what a merged pull request did to guards
 *            (renamed: follow; deleted by a person: retire with the reason).
 *          - guardProofCheck: the quality gate's `guard` check (ADR 0129 §3).
 *          - errorFingerprint: sha-256 of the error type plus the top three
 *            in-app frames, for recurrence linking (ADR 0129 §4).
 *
 *          No Deno globals and no npm: specifiers, so vitest imports it directly.
 */

import { ASSERTION, code, diffLines, SKIP_MARKERS } from './test-weakening.ts'

export type GuardSource = 'ci_verify' | 'local_red_green' | 'retro_verify' | 'backfill'
export type GuardState = 'active' | 'lax_suspect' | 'retired'
export type GuardPolicy = 'off' | 'warn' | 'require'
export const GUARD_POLICIES: readonly GuardPolicy[] = ['off', 'warn', 'require']

/** The most guards one fix records (the verify gate keeps at most 20 test files). */
export const MAX_GUARDS_PER_FIX = 20

// ─────────────────────────────────────────────────────────────────────────────
// Registry: the guards a shipped fix earns
// ─────────────────────────────────────────────────────────────────────────────

/** A fix_merge_gates row, as the registry writer reads it. */
export interface GateRowLike {
  head_sha: string
  base_sha?: string | null
  gates: unknown
  merged_at?: string | null
  evaluated_at?: string | null
}

export interface ProvenTests {
  headSha: string
  baseSha: string | null
  tests: string[]
  /** The base run was judged to fail on an assertion (verify.mjs judgeBaseRun). */
  reasonChecked: boolean
}

interface GateLike {
  id?: unknown
  status?: unknown
  evidence?: { tests?: unknown; reasonChecked?: unknown; resultHeadSha?: unknown; baseSha?: unknown } | null
}

function passingProof(gates: unknown): GateLike | null {
  if (!Array.isArray(gates)) return null
  const g = (gates as GateLike[]).find((x) => x && x.id === 'fail_to_pass')
  return g && g.status === 'pass' ? g : null
}

function cleanPath(p: unknown): string | null {
  if (typeof p !== 'string') return null
  const t = p.trim().replace(/^\.\//, '')
  if (!t || t.length > 500 || t.startsWith('/') || t.split('/').includes('..')) return null
  return t
}

/**
 * The proof a shipped fix carries: among its fix_merge_gates rows with a passing
 * fail_to_pass gate, the merged head first, else the newest evaluated. Null when no
 * row proves anything: a guard is never inferred (ADR 0129 §1).
 */
export function provenTests(rows: readonly GateRowLike[]): ProvenTests | null {
  const proven = rows
    .map((r) => ({ r, g: passingProof(r.gates) }))
    .filter((x): x is { r: GateRowLike; g: GateLike } => x.g !== null)
    .sort((a, b) => {
      const am = a.r.merged_at ? 1 : 0
      const bm = b.r.merged_at ? 1 : 0
      if (am !== bm) return bm - am
      return String(b.r.evaluated_at ?? '').localeCompare(String(a.r.evaluated_at ?? ''))
    })
  const best = proven[0]
  if (!best) return null
  const ev = best.g.evidence ?? {}
  const tests = [...new Set((Array.isArray(ev.tests) ? ev.tests : []).map(cleanPath).filter((t): t is string => t !== null))].slice(0, MAX_GUARDS_PER_FIX)
  if (tests.length === 0) return null
  const baseSha = typeof ev.baseSha === 'string' && /^[0-9a-f]{7,64}$/i.test(ev.baseSha) ? ev.baseSha : best.r.base_sha ?? null
  return { headSha: best.r.head_sha, baseSha, tests, reasonChecked: ev.reasonChecked === true }
}

export interface GuardInsert {
  project_id: string
  report_id: string
  fix_attempt_id: string | null
  repo: string
  test_path: string
  test_name: string
  source: GuardSource
  proof_head_sha: string
  proof_base_sha: string | null
  reason_checked: boolean
}

/** One row per proven test file; `repo` lowercased like fix_merge_gates.repo. */
export function guardRows(input: {
  projectId: string
  reportId: string
  fixAttemptId: string | null
  repo: string
  proof: ProvenTests
  source?: GuardSource
}): GuardInsert[] {
  const repo = input.repo.trim().toLowerCase()
  if (!/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(repo)) return []
  return input.proof.tests.map((t) => ({
    project_id: input.projectId,
    report_id: input.reportId,
    fix_attempt_id: input.fixAttemptId,
    repo,
    test_path: t,
    test_name: '',
    source: input.source ?? 'ci_verify',
    proof_head_sha: input.proof.headSha,
    proof_base_sha: input.proof.baseSha,
    reason_checked: input.proof.reasonChecked,
  }))
}

// ─────────────────────────────────────────────────────────────────────────────
// Mushi check: the `guards` item
// ─────────────────────────────────────────────────────────────────────────────

/** A live guard of the pull request's repo (state active or lax_suspect). */
export interface LiveGuard {
  id: string
  reportId: string
  testPath: string
  /** The guarded report's summary, for the note; null when not read. */
  reportTitle?: string | null
}

export interface GuardPrFile {
  filename: string
  patch: string | null
  status?: string
  previous_filename?: string | null
  /** Lines added plus removed, as GitHub counts them; 0 for a rename with no edit. Absent = unknown. */
  changes?: number | null
}

/**
 * A line as code for detection: comments stripped (`code()`) and quoted strings blanked, so a fixture's
 * text (`"test.skip('pays')"`, `'expect(x)'`) never reads as a skip or an assertion. Detection only: an
 * assertion's identity keeps its strings (assertionKey). The Tests item has its own private copy on
 * pipeline-r13 (`readAsCode`); fold the two into one @internal export after both merge.
 */
function readAsCode(line: string): string {
  return code(line).replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '""')
}

/**
 * One assertion line, comparable across re-indenting. Whether it is an assertion is read with strings
 * blanked (readAsCode). Its identity keeps the strings: an expected value is what a guard checks, so
 * `toBe("kept")` → `toBe("")` is a change.
 */
function assertionKey(line: string): string | null {
  if (!ASSERTION.test(readAsCode(line))) return null
  const t = line.trim()
  if (t.startsWith('//') || t.startsWith('#') || t.startsWith('*') || t.startsWith('/*')) return null
  return line.replace(/\s\/\/.*$/, '').replace(/\s+/g, '')
}

/**
 * Assertions a patch really changed: removed ones whose text (whitespace aside) is not added back, and
 * added ones that were not there before, matched as multisets so a moved or re-indented block nets 0.
 * @internal Exported for unit tests.
 */
export function assertionChanges(removed: readonly string[], added: readonly string[]): { gone: number; fresh: number } {
  const pool = new Map<string, number>()
  for (const l of added) {
    const k = assertionKey(l)
    if (k) pool.set(k, (pool.get(k) ?? 0) + 1)
  }
  let gone = 0
  for (const l of removed) {
    const k = assertionKey(l)
    if (!k) continue
    const n = pool.get(k) ?? 0
    if (n > 0) pool.set(k, n - 1)
    else gone++
  }
  let fresh = 0
  for (const n of pool.values()) fresh += n
  return { gone, fresh }
}

export type GuardHitKind = 'deleted' | 'skipped' | 'assertions_removed' | 'assertions_changed' | 'marker_removed'

export interface GuardHit {
  rule: 'bug-guard'
  kind: GuardHitKind
  guardId: string
  reportId: string
  file: string
  /** 1-based head line (an added marker); 0 for the whole file. */
  line: number
  text: string
  message: string
}

/** A guard file this pull request renames: followed, not held (the registry path moves at merge). */
export interface GuardRename {
  guardId: string
  from: string
  to: string
}

const MARKER = /mushi-report:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i

function short(id: string): string {
  return id.slice(0, 8)
}

function guardName(g: LiveGuard): string {
  const title = (g.reportTitle ?? '').trim().replace(/\s+/g, ' ')
  return title ? `"${title.slice(0, 80)}"` : `report ${short(g.reportId)}`
}

export interface GuardScan {
  hits: GuardHit[]
  renamed: GuardRename[]
  /** Guard files GitHub sent no diff for (not deleted): not read. */
  unread: string[]
  /** Guards this pull request touched at all. */
  touched: number
}

/**
 * What a pull request does to the repo's live guards. `agentPr`: an agent or Mushi
 * opened it, so any changed assertion line in a guard counts (changing an expected
 * value nets zero assertion lines); for a person only a net loss counts.
 */
export function scanGuards(files: readonly GuardPrFile[], guards: readonly LiveGuard[], opts: { agentPr: boolean }): GuardScan {
  const byPath = new Map<string, LiveGuard[]>()
  for (const g of guards) {
    const list = byPath.get(g.testPath) ?? []
    list.push(g)
    byPath.set(g.testPath, list)
  }
  const hits: GuardHit[] = []
  const renamed: GuardRename[] = []
  const unread: string[] = []
  let touched = 0
  for (const f of files) {
    const from = f.status === 'renamed' && f.previous_filename ? f.previous_filename : f.filename
    const owned = byPath.get(from)
    if (!owned || owned.length === 0) continue
    touched += owned.length
    const first = owned[0]!
    const who = owned.map(guardName).join(', ')
    if (f.status === 'removed') {
      for (const g of owned) {
        hits.push({ rule: 'bug-guard', kind: 'deleted', guardId: g.id, reportId: g.reportId, file: f.filename, line: 0, text: f.filename, message: `It deletes ${f.filename}, the test that guards ${guardName(g)} from coming back.` })
      }
      continue
    }
    if (f.status === 'renamed' && f.previous_filename && f.previous_filename !== f.filename) {
      for (const g of owned) renamed.push({ guardId: g.id, from: f.previous_filename, to: f.filename })
    }
    if (f.patch === null) {
      // A pure `git mv` has no patch at all: GitHub reports 0 changed lines. Moved unchanged, so followed.
      if (f.status === 'renamed' && f.changes === 0) continue
      unread.push(f.filename)
      continue
    }
    const { added, removed } = diffLines(f.patch)
    for (const a of added) {
      const c = readAsCode(a.text)
      const marker = SKIP_MARKERS.find((m) => m.re.test(c))
      if (marker) hits.push({ rule: 'bug-guard', kind: 'skipped', guardId: first.id, reportId: first.reportId, file: f.filename, line: a.n, text: a.text.trim().slice(0, 160), message: `It ${marker.words} in ${f.filename}, which guards ${who}: a guard that does not run cannot catch the bug.` })
    }
    // Compare assertions by their text with all whitespace removed: re-indenting or moving a block is
    // not a change (pipeline-rethink review). Only assertions that are gone, or new, count.
    const { gone: minus, fresh: plus } = assertionChanges(removed, added.map((a) => a.text))
    if (minus > plus) {
      hits.push({ rule: 'bug-guard', kind: 'assertions_removed', guardId: first.id, reportId: first.reportId, file: f.filename, line: 0, text: `${minus} assertion lines removed, ${plus} added`, message: `It removes ${minus - plus} assertion ${minus - plus === 1 ? 'line' : 'lines'} from ${f.filename}, which guards ${who}.` })
    } else if (opts.agentPr && minus > 0) {
      hits.push({ rule: 'bug-guard', kind: 'assertions_changed', guardId: first.id, reportId: first.reportId, file: f.filename, line: 0, text: `${minus} assertion lines changed`, message: `It changes ${minus} assertion ${minus === 1 ? 'line' : 'lines'} in ${f.filename}, which guards ${who}: an agent never edits what a guard expects.` })
    }
    const markersRemoved = new Set(removed.map((l) => MARKER.exec(l)?.[1]?.toLowerCase()).filter((x): x is string => !!x))
    const markersAdded = new Set(added.map((a) => MARKER.exec(a.text)?.[1]?.toLowerCase()).filter((x): x is string => !!x))
    for (const g of owned) {
      const id = g.reportId.toLowerCase()
      if (markersRemoved.has(id) && !markersAdded.has(id)) {
        hits.push({ rule: 'bug-guard', kind: 'marker_removed', guardId: g.id, reportId: g.reportId, file: f.filename, line: 0, text: `mushi-report: ${g.reportId}`, message: `It removes the mushi-report marker from ${f.filename}, which guards ${guardName(g)}. Keep it so people can see why the test exists.` })
      }
    }
  }
  return { hits, renamed, unread, touched }
}

/** Coding agents' GitHub logins and branch prefixes (Copilot, Cursor, Devin, Codex, Claude, Mushi). */
const AGENT_LOGIN = /^(?:.*\[bot\]|copilot|copilot-swe-agent|cursor|cursoragent|devin-ai-integration|codex|claude)$/i
const AGENT_BRANCH = /^(?:(?:cursor|copilot|mushi|codex|claude|devin)\/|.*\/MUSHI-)/i

/**
 * ADR 0129 §2: an agent's pull request never gets to weaken a guard. True for a pull request a
 * Mushi fix opened, a bot or agent login, or an agent's branch name. A person's own login on an
 * agent-named branch still counts as an agent: the branch says who wrote the change.
 */
export function isAgentPr(input: { mushiFix: boolean; author?: string | null; headRef?: string | null }): boolean {
  if (input.mushiFix) return true
  if (input.author && AGENT_LOGIN.test(input.author.trim())) return true
  return !!input.headRef && AGENT_BRANCH.test(input.headRef.trim())
}

export interface GuardsItem {
  status: 'pass' | 'fail' | 'not_checked' | 'not_needed'
  label: string
  detail: string
  hits?: GuardHit[]
  /** `agentPr` is kept so a later re-check without the branch (the sweep) decides the same way. */
  evidence?: { notes?: GuardHit[]; renamed?: GuardRename[]; guardIds?: string[]; agentPr?: boolean }
}

/**
 * The Mushi check item. An agent's or Mushi's pull request holds on a hit; a person's
 * gets a note naming the guard and its report (ADR 0129 §2): notes stay out of `hits`,
 * which GitHub and the console list as problems, as in the Tests item.
 */
export function guardsItem(files: readonly GuardPrFile[], guards: readonly LiveGuard[], opts: { agentPr: boolean }): GuardsItem {
  if (guards.length === 0) return { status: 'not_needed', label: 'Bug guards: none yet', detail: 'This repository has no test proven to guard a fixed bug yet.' }
  const scan = scanGuards(files, guards, opts)
  const evidence = {
    agentPr: opts.agentPr,
    ...(scan.renamed.length > 0 ? { renamed: scan.renamed.slice(0, 40) } : {}),
    ...(scan.touched > 0 ? { guardIds: [...new Set([...scan.hits.map((h) => h.guardId), ...scan.renamed.map((r) => r.guardId)])].slice(0, 40) } : {}),
  }
  if (scan.touched === 0) return { status: 'not_needed', label: 'Bug guards: none touched', detail: `No test that guards a fixed bug changed (${guards.length} guarded).` }
  if (scan.hits.length > 0) {
    const first = scan.hits[0]!
    const where = first.line > 0 ? `${first.file}:${first.line}` : first.file
    const more = scan.hits.length > 1 ? ` And ${scan.hits.length - 1} more.` : ''
    if (opts.agentPr) {
      return {
        status: 'fail',
        label: `Bug guards: ${scan.hits.length} weakened`,
        detail: `${first.message} (${where})${more} A coding agent never weakens a bug guard; a person decides. Guards are tracked per test file.`,
        hits: scan.hits.slice(0, 40),
        evidence,
      }
    }
    return {
      status: 'pass',
      label: `Bug guards: ${scan.hits.length} ${scan.hits.length === 1 ? 'note' : 'notes'}`,
      detail: `A person opened this pull request, so this is a note, not a hold: ${first.message} (${where})${more} If the feature is gone, choose "Feature removed" on the guard so it retires with a reason.`,
      evidence: { ...evidence, notes: scan.hits.slice(0, 40) },
    }
  }
  if (scan.unread.length > 0) {
    return { status: 'not_checked', label: `Bug guards: ${scan.unread.length} not checked`, detail: `GitHub sent no diff for ${scan.unread.slice(0, 3).join(', ')}, which guards a fixed bug, so it was not checked.`, evidence }
  }
  const moved = scan.renamed.length > 0 ? ` ${scan.renamed.length} moved; Mushi Mushi follows ${scan.renamed.length === 1 ? 'it' : 'them'}.` : ''
  return { status: 'pass', label: 'Bug guards: kept', detail: `The tests that guard fixed bugs still run and check as much as before.${moved}`, evidence }
}

// ─────────────────────────────────────────────────────────────────────────────
// At merge: follow renames, retire what a person deleted
// ─────────────────────────────────────────────────────────────────────────────

export interface GuardMergeChange {
  moves: GuardRename[]
  /** Guards whose file the merged pull request deleted: retired with the reason. */
  retire: Array<{ guardId: string; reason: string }>
  /** Held guards a person overrode (skipped or edited, not deleted): kept, marked lax_suspect so they stay visible. */
  lax: Array<{ guardId: string; reason: string }>
}

/**
 * What a merged pull request did to guards, from its stored `guards` item. A guard is
 * never left dangling (ADR 0129 §2): a deleted file retires it with "deleted in #N".
 */
export function guardChangesOnMerge(
  item: { hits?: unknown; evidence?: unknown } | null | undefined,
  prNumber: number,
  /** The person's override reason when the held check was overridden (ADR 0129 §2); null otherwise. */
  overrideReason: string | null = null,
): GuardMergeChange {
  const out: GuardMergeChange = { moves: [], retire: [], lax: [] }
  if (!item) return out
  const ev = (item.evidence && typeof item.evidence === 'object' ? item.evidence : {}) as { notes?: unknown; renamed?: unknown }
  for (const r of Array.isArray(ev.renamed) ? (ev.renamed as GuardRename[]) : []) {
    if (r && typeof r.guardId === 'string' && typeof r.to === 'string' && cleanPath(r.to)) out.moves.push({ guardId: r.guardId, from: String(r.from ?? ''), to: cleanPath(r.to)! })
  }
  const held = (Array.isArray(item.hits) ? item.hits : []) as GuardHit[]
  const noted = (Array.isArray(ev.notes) ? ev.notes : []) as GuardHit[]
  const seen = new Set<string>()
  const retire = (guardId: string, reason: string) => {
    if (seen.has(guardId)) return
    seen.add(guardId)
    out.retire.push({ guardId, reason: reason.slice(0, 500) })
  }
  for (const h of [...held, ...noted]) {
    if (h && h.kind === 'deleted' && typeof h.guardId === 'string') retire(h.guardId, `deleted in #${prNumber}${overrideReason ? `: ${overrideReason}` : ''}`)
  }
  // A held guard a person let through by overriding the check, still in the repo (skipped or edited):
  // an override often answers a false hold (a rename, a reformat), so the guard is kept, marked
  // lax_suspect to stay visible. Only "Feature removed" (the retire route) or a deletion retires one
  // (pipeline-rethink review, the lead's "Feature removed" rule).
  const reason = overrideReason?.trim()
  if (reason) {
    const laxSeen = new Set<string>()
    for (const h of held) {
      if (!h || typeof h.guardId !== 'string' || seen.has(h.guardId) || laxSeen.has(h.guardId)) continue
      laxSeen.add(h.guardId)
      out.lax.push({ guardId: h.guardId, reason: `override in #${prNumber}: ${reason}`.slice(0, 500) })
    }
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────────
// Quality gate: the `guard` check
// ─────────────────────────────────────────────────────────────────────────────

/** The head's fail_to_pass gate, as fix_merge_gates stores it; null = no proof run read. */
export interface ProofGateLike {
  status?: string | null
  label?: string | null
  detail?: string | null
  evidence?: { verdict?: unknown; reasonChecked?: unknown; tests?: unknown } | null
}

export interface GuardCheck {
  id: 'guard'
  status: 'pass' | 'fail' | 'needs_person' | 'not_checked'
  label: string
  detail: string
  evidence?: Record<string, unknown>
  /** warn: shown, never part of the verdict (ADR 0129 §3). */
  advisory?: boolean
}

/**
 * ADR 0129 §3. `workflowInstalled` false: the host has no Mushi verify workflow (a setup
 * gap, never a pass). Null when the policy is off (no check).
 */
export function guardProofCheck(gate: ProofGateLike | null, policy: GuardPolicy, opts: { workflowInstalled: boolean | null; setupUrl?: string }): GuardCheck | null {
  if (policy === 'off') return null
  const advisory = policy === 'warn' ? { advisory: true } : {}
  const verdict = typeof gate?.evidence?.verdict === 'string' ? gate.evidence.verdict : null
  if (gate?.status === 'pass' && verdict === 'fail_to_pass') {
    const tests = Array.isArray(gate.evidence?.tests) ? (gate.evidence!.tests as unknown[]).length : 0
    const byAssertion = gate.evidence?.reasonChecked === true
    return {
      id: 'guard',
      status: 'pass',
      label: byAssertion ? 'Guard: proven' : 'Guard: proven by exit code only',
      detail: byAssertion
        ? `${tests} test ${tests === 1 ? 'file fails' : 'files fail'} on an assertion without the fix and ${tests === 1 ? 'passes' : 'pass'} with it. ${tests === 1 ? 'It becomes' : 'They become'} this bug's guard when the fix ships.`
        : `${tests} test ${tests === 1 ? 'file' : 'files'} failed without the fix and passed with it, but this verify action did not check that the failure was an assertion. Update the mushi-verify workflow.`,
      evidence: { tests, reasonChecked: byAssertion },
      ...advisory,
    }
  }
  if (verdict === 'no_test') {
    return { id: 'guard', status: 'needs_person', label: 'Guard: none', detail: 'The fix adds or changes no test, so nothing will stop this bug coming back. Ask for a test that fails without the fix, or accept it without one.', ...advisory }
  }
  if (verdict === 'passes_without_fix' || verdict === 'fails_with_fix') {
    return { id: 'guard', status: 'fail', label: verdict === 'passes_without_fix' ? 'Guard: passes without the fix' : 'Guard: fails with the fix', detail: gate?.detail ?? 'The test does not prove the fix.', ...advisory }
  }
  if (gate && gate.status !== 'pending' && verdict === 'error') {
    return { id: 'guard', status: 'fail', label: 'Guard: not proven', detail: gate.detail ?? 'Mushi verify could not show the test failing on an assertion without the fix.', ...advisory }
  }
  if (opts.workflowInstalled === false) {
    return { id: 'guard', status: 'not_checked', label: 'Guard: not set up', detail: `This repository has no Mushi verify workflow, so no test can be proven to guard the fix.${opts.setupUrl ? ` Add it: ${opts.setupUrl}` : ''}`, advisory: true }
  }
  return { id: 'guard', status: 'not_checked', label: 'Guard: not proven yet', detail: gate?.status === 'pending' ? 'Mushi verify is still running on this commit.' : 'No Mushi verify result for this commit yet.', ...advisory }
}

// ─────────────────────────────────────────────────────────────────────────────
// Recurrence: the error fingerprint
// ─────────────────────────────────────────────────────────────────────────────

/** A frame that belongs to a dependency, the runtime or the bundler, not the app. */
const NOT_APP_FRAME = /node_modules|\/deps\/|webpack(?:-internal)?:\/\/\/?(?:\(webpack\)|node_modules)|^node:|^internal\/|<anonymous>|\bnative\b|chrome-extension:|moz-extension:|safari-extension:/i

export interface FingerprintInput {
  /** Error type or name, e.g. "TypeError". */
  type: string | null | undefined
  frames: ReadonlyArray<{ file?: string | null; function?: string | null; inApp?: boolean | null }>
}

/** A file reduced to a stable path: no origin, query, hash, line or column, no content hash in a bundle name. */
function stableFile(file: string): string {
  return file
    .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '')
    .replace(/[?#].*$/, '')
    .replace(/:\d+(?::\d+)?$/, '')
    .replace(/[.-][0-9a-f]{8,}(?=\.[a-z]+$)/i, '')
    .trim()
}

/** The canonical text a fingerprint hashes, or null when there is nothing app-specific to hash. */
export function fingerprintText(input: FingerprintInput): string | null {
  const type = (input.type ?? '').trim().slice(0, 120)
  const app = input.frames
    .filter((f) => (f.inApp ?? true) && f.file && !NOT_APP_FRAME.test(f.file))
    .map((f) => `${stableFile(f.file!)}|${(f.function ?? '').trim().slice(0, 120)}`)
    .filter((s) => !s.startsWith('|'))
    .slice(0, 3)
  if (!type || app.length === 0) return null
  return [type, ...app].join('\n')
}

/** The two forms of a frame. Each looks first whether the line ends in a position (`:12:4`), as a frame does. */
const AT_FRAME = /^(?=at\s[^]*:\d+(?::\d+)?\)?$)at\s+(?:(\S(?:.*?\S)??)\s+\()?(.+?:\d+(?::\d+)?)\)?$/
const NAMED_FRAME = /^(?=[^]*:\d+(?::\d+)?$)(.*?)@(.+?:\d+(?::\d+)?)$/

/** Parse a JS-style stack ("at fn (file:1:2)", "fn@file:1:2") into frames, innermost first. */
export function framesFromStack(stack: string): Array<{ file: string; function: string }> {
  const out: Array<{ file: string; function: string }> = []
  for (const raw of stack.split('\n').slice(0, 60)) {
    const line = raw.trim()
    let m = AT_FRAME.exec(line)
    if (m) {
      out.push({ function: (m[1] ?? '').trim(), file: m[2]! })
      continue
    }
    m = NAMED_FRAME.exec(line)
    if (m) out.push({ function: m[1]!.trim(), file: m[2]! })
  }
  return out
}

/**
 * The fingerprint input of a widget report: its newest console error that carries a stack (the web
 * SDK keeps an Error's stack, capture/console.ts). Null when no error has one.
 */
export function fingerprintFromConsole(consoleLogs: unknown): FingerprintInput | null {
  if (!Array.isArray(consoleLogs)) return null
  for (let i = consoleLogs.length - 1; i >= 0; i--) {
    const e = consoleLogs[i] as { level?: unknown; message?: unknown; stack?: unknown } | null
    if (!e || e.level !== 'error' || typeof e.stack !== 'string' || !e.stack.trim()) continue
    const head = e.stack.split('\n')[0] ?? ''
    const type = /^([A-Z][A-Za-z0-9_]*(?:Error|Exception))\b/.exec(head)?.[1] ?? /^([A-Z][A-Za-z0-9_]*(?:Error|Exception))\b/.exec(String(e.message ?? ''))?.[1] ?? null
    const frames = framesFromStack(e.stack)
    if (type && frames.length > 0) return { type, frames }
  }
  return null
}

/** sha-256 hex of fingerprintText, or null. `digest` is injected (crypto.subtle in Deno and Node 20). */
export async function errorFingerprint(input: FingerprintInput, digest: (text: string) => Promise<string>): Promise<string | null> {
  const text = fingerprintText(input)
  if (!text) return null
  const hex = (await digest(text)).toLowerCase()
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null
}

/** sha-256 hex through Web Crypto (Deno and Node 20 both have globalThis.crypto.subtle). */
export async function sha256Hex(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

// ─────────────────────────────────────────────────────────────────────────────
// Console: coverage
// ─────────────────────────────────────────────────────────────────────────────

export interface CoverageInput {
  /** Reports whose fix shipped in the window. */
  shipped: ReadonlyArray<{ reportId: string }>
  guards: ReadonlyArray<{ reportId: string; state: GuardState; reasonChecked: boolean; retiredReason?: string | null }>
}

export interface GuardCoverage {
  shipped: number
  guarded: number
  byAssertion: number
  exitCodeOnly: number
  unguarded: number
  lax: number
  retired: number
}

/** "X of Y fixed bugs guarded by a test": a report counts once, by its best live guard. */
export function guardCoverage(input: CoverageInput): GuardCoverage {
  const shippedIds = new Set(input.shipped.map((s) => s.reportId))
  const best = new Map<string, 'assertion' | 'exit'>()
  let lax = 0
  let retired = 0
  for (const g of input.guards) {
    if (g.state === 'retired') {
      retired++
      continue
    }
    if (g.state === 'lax_suspect') lax++
    if (!shippedIds.has(g.reportId)) continue
    const kind = g.reasonChecked ? 'assertion' : 'exit'
    if (best.get(g.reportId) !== 'assertion') best.set(g.reportId, kind)
  }
  let byAssertion = 0
  for (const k of best.values()) if (k === 'assertion') byAssertion++
  return {
    shipped: shippedIds.size,
    guarded: best.size,
    byAssertion,
    exitCodeOnly: best.size - byAssertion,
    unguarded: shippedIds.size - best.size,
    lax,
    retired,
  }
}
