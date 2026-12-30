/**
 * FILE: packages/server/supabase/functions/_shared/ai-scan/github.ts
 * PURPOSE: The AI and agents scan of the app's connected GitHub repo (ADR
 *          0101): "Scan now" in the console, MCP run_ai_scan, and the re-scan
 *          after an ai_scan fix merges.
 *
 * Reads the default branch at one pinned commit through the app's own GitHub
 * App token (the recipe reader): every agent skill, rules and MCP config file
 * the tree lists, and up to MAX_SOURCE_FILES source files, likeliest model
 * callers first. The source read is capped, so a big repo's model-call scan
 * is partial: it never closes a finding, and the page says to run the CLI in
 * CI for the whole repo. Mushi never clones; file text is read, scanned and
 * dropped one bounded batch at a time (AI_SCAN_BATCH), never the whole pick at
 * once (G-2, 2026-12-06).
 */

import type { getServiceClient } from '../db.ts'
import type { RecipeRepo, RecipeRepoResolution } from '../recipe-github.ts'
import { fetchWithTimeout } from '../http.ts'
import { aiPathKind, autorunFindings, autorunLaunches, AUTORUN_RULES, CODEOWNERS_PATHS, scanAiFiles, skillOwnerFindings, type AiFinding, type AiScanner, type AutorunLaunch, type WorkflowDefault } from './core.ts'
import { recordAiScan, type AiRunInput, type AiRunSummary, type AiScanTrigger, type RecordDeps } from './record.ts'
import { AI_OPEN_STATUSES, AI_SCAN_SOURCE } from './settings.ts'

type Db = ReturnType<typeof getServiceClient>

export const MAX_AGENT_FILES = 300
export const MAX_SOURCE_FILES = 300
const MAX_AGENT_BYTES = 256 * 1024
const MAX_SOURCE_BYTES = 200 * 1024
/** Names that say a file talks to a model: read first when the source read is capped. */
const MODEL_WORD_PATH = /(^|\/)(ai|llm|chat|agents?|prompts?|openai|anthropic|gemini|claude|bot|assistant|ask|tutor|copilot|completions?|embeddings?)(\/|[-_.])/i
/** Where server code lives: read next. */
const SERVER_PATH = /(^|\/)(api|server|functions|actions|routes|lib|services?|edge)(\/|[-_.])/i
/** A Supabase or Netlify edge function's entry point: one per function, where a model call usually sits. */
const FUNCTION_ENTRY = /(^|\/)(supabase|netlify)\/(edge-)?functions\/[^/]+\/index\.(ts|js|mjs)$/i
const TEST_PATH = /(^|\/)(__tests__|tests?|spec|e2e|fixtures?|mocks?)\/|\.(test|spec)\.[cm]?[jt]sx?$/i

/** How likely a path holds a model call: function entries and model words first, tests last. */
function modelPathRank(path: string): number {
  let rank = 0
  if (FUNCTION_ENTRY.test(path)) rank += 4
  if (MODEL_WORD_PATH.test(path)) rank += 3
  if (SERVER_PATH.test(path)) rank += 1
  if (TEST_PATH.test(path)) rank -= 5
  return rank
}

export interface GithubScanDeps extends RecordDeps {
  resolveRepo: (db: Db, projectId: string) => Promise<RecipeRepoResolution>
  getDefaultHead: (repo: RecipeRepo) => Promise<{ branch: string; sha: string }>
  listTree: (repo: RecipeRepo, sha: string) => Promise<{ entries: Array<{ path: string; size: number }>; truncated: boolean }>
  readBlobs: (repo: RecipeRepo, sha: string, paths: readonly string[]) => Promise<Map<string, string | null>>
  /** What the repository gives a workflow without a `permissions:` line; omitted = readWorkflowDefault. */
  workflowDefault?: (repo: RecipeRepo) => Promise<WorkflowDefault>
  /** How much file text one read may hold (G-2); omitted = AI_SCAN_BATCH. */
  batch?: { files: number; bytes: number }
}

/**
 * GET /repos/{owner}/{repo}/actions/permissions/workflow
 * (https://docs.github.com/en/rest/actions/permissions, read 2026-12-30). It needs "Administration" (read), which many
 * connected tokens do not have. No answer is "not known": never read-only, and never an error for the scan.
 * @internal Exported for tests.
 */
export async function readWorkflowDefault(repo: RecipeRepo): Promise<WorkflowDefault> {
  try {
    const res = await fetchWithTimeout(`https://api.github.com/repos/${encodeURIComponent(repo.ref.owner)}/${encodeURIComponent(repo.ref.repo)}/actions/permissions/workflow`, {
      headers: { Authorization: `Bearer ${repo.token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'mushi-mushi' },
    })
    const value = res.status === 200 ? ((await res.json()) as { default_workflow_permissions?: unknown } | null)?.default_workflow_permissions : null
    return value === 'read' || value === 'write' ? value : null
  } catch {
    return null
  }
}

/**
 * The most file text the scan holds at once (G-2, 2026-12-06): it reads, scans and drops one batch
 * at a time instead of reading every picked file (up to 300 + 300, each up to 256 KB) together.
 * @internal Exported for tests.
 */
export const AI_SCAN_BATCH = { files: 40, bytes: 2 * 1024 * 1024 }

/** @internal Exported for tests. Paths in their order, cut into batches of at most `files` paths and `bytes` of tree size. */
export function scanBatches(paths: readonly string[], sizeOf: (path: string) => number, limit: { files: number; bytes: number }): string[][] {
  const out: string[][] = []
  let cur: string[] = []
  let bytes = 0
  for (const p of paths) {
    const size = sizeOf(p)
    if (cur.length > 0 && (cur.length >= limit.files || bytes + size > limit.bytes)) {
      out.push(cur)
      cur = []
      bytes = 0
    }
    cur.push(p)
    bytes += size
  }
  if (cur.length > 0) out.push(cur)
  return out
}

const SKILL_PATH = /(^|\/)skills\/[^/]+\//
const SKILL_RULES = new Set(['skill_broken', 'skill_duplicate'])
const SEVERITY_ORDER = ['high', 'medium', 'low', 'info']
const sortFindings = (findings: AiFinding[]) =>
  findings.sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || a.file.localeCompare(b.file) || a.line - b.line)

/** What the cross-file skill rules read of a file: SKILL.md's frontmatter, nothing of any other file. */
function skillHead(path: string, text: string): string {
  if (!/(^|\/)SKILL\.md$/i.test(path)) return ''
  return /^﻿?---\r?\n[\s\S]*?\r?\n---/.exec(text)?.[0] ?? text.slice(0, 4096)
}

/**
 * scanAiFiles over files read batch by batch: each batch is scanned and its text dropped. The skill
 * rules compare skills with each other, so they run once at the end on every skill path with only
 * SKILL.md's frontmatter kept, and so do the auto-run rules, on what each file starts. Same findings, counts and order as one scanAiFiles over all files.
 * @internal Exported for tests.
 */
export async function scanInBatches(
  batches: readonly string[][],
  read: (paths: readonly string[]) => Promise<Map<string, string | null>>,
  workflowDefault: WorkflowDefault = null,
): Promise<{ result: ReturnType<typeof scanAiFiles>; readPaths: string[]; unreadablePaths: Set<string> }> {
  const findings: ReturnType<typeof scanAiFiles>['findings'] = []
  const scanned: Record<AiScanner, number> = { agent_rules: 0, mcp_config: 0, llm_calls: 0 }
  let modelCallFiles = 0
  const skillStubs: Array<{ path: string; text: string }> = []
  const launches: AutorunLaunch[] = []
  const readPaths: string[] = []
  const unreadablePaths = new Set<string>()
  for (const batch of batches) {
    const texts = await read(batch)
    const files: Array<{ path: string; text: string }> = []
    for (const p of batch) {
      const t = texts.get(p)
      if (typeof t !== 'string') { unreadablePaths.add(p); continue }
      files.push({ path: p, text: t })
      readPaths.push(p)
      launches.push(...autorunLaunches(p, t))
      if (SKILL_PATH.test(p)) skillStubs.push({ path: p, text: skillHead(p, t) })
    }
    const part = scanAiFiles(files, workflowDefault)
    findings.push(...part.findings.filter((f) => !SKILL_RULES.has(f.ruleId) && !AUTORUN_RULES.has(f.ruleId)))
    for (const k of Object.keys(scanned) as AiScanner[]) scanned[k] += part.scanned[k]
    modelCallFiles += part.modelCallFiles
  }
  findings.push(...scanAiFiles(skillStubs).findings.filter((f) => SKILL_RULES.has(f.ruleId)), ...autorunFindings(launches))
  sortFindings(findings)
  return { result: { findings, scanned, modelCallFiles }, readPaths, unreadablePaths }
}

/**
 * Which tree paths to read: every agent file (capped), then source files: the
 * files of open model-call findings first (so a fix or a false alarm is read
 * again), then the likeliest model callers.
 */
export function pickPaths(entries: ReadonlyArray<{ path: string; size: number }>, first: readonly string[] = []): { agent: string[]; source: string[]; agentTotal: number; sourceTotal: number } {
  const agent: string[] = []
  const source: Array<{ path: string; rank: number }> = []
  let agentTotal = 0
  let sourceTotal = 0
  for (const e of entries) {
    const kind = aiPathKind(e.path)
    if (!kind) continue
    if (kind === 'source') {
      sourceTotal++
      if (e.size <= MAX_SOURCE_BYTES) source.push({ path: e.path, rank: first.includes(e.path) ? 100 : modelPathRank(e.path) })
      continue
    }
    agentTotal++
    if (e.size <= MAX_AGENT_BYTES) agent.push(e.path)
  }
  source.sort((a, b) => b.rank - a.rank || a.path.localeCompare(b.path))
  return { agent: agent.slice(0, MAX_AGENT_FILES), source: source.slice(0, MAX_SOURCE_FILES).map((s) => s.path), agentTotal, sourceTotal }
}

/** The skills without a code owner, from every path in the tree. Null when that is not known. */
async function skillOwners(
  tree: { entries: ReadonlyArray<{ path: string }>; truncated: boolean },
  read: (path: string) => Promise<Map<string, string | null>>,
): Promise<AiFinding[] | null> {
  if (tree.truncated) return null
  const paths = tree.entries.map((e) => e.path)
  // No skill, nothing to own: CODEOWNERS is not read.
  if (skillOwnerFindings(paths, null)?.length === 0) return []
  const at = CODEOWNERS_PATHS.find((p) => paths.includes(p))
  if (!at) return skillOwnerFindings(paths, null)
  const text = (await read(at)).get(at)
  return typeof text === 'string' ? skillOwnerFindings(paths, text) : null
}

export type GithubScanOutcome =
  | { status: 'done'; summary: AiRunSummary }
  | { status: 'not_connected'; reason: string }

export async function runGithubAiScan(db: Db, projectId: string, trigger: AiScanTrigger, deps: GithubScanDeps, runId: string | null = null): Promise<GithubScanOutcome> {
  const repo = await deps.resolveRepo(db, projectId)
  if (!repo.ok) return { status: 'not_connected', reason: repo.reason }
  const head = await deps.getDefaultHead(repo.repo)
  const tree = await deps.listTree(repo.repo, head.sha)
  // Files of open model-call findings are read first, so a re-scan can close them.
  const { data: openRows } = await db
    .from('reports')
    .select('environment')
    .eq('project_id', projectId)
    .eq('source', AI_SCAN_SOURCE)
    .in('status', [...AI_OPEN_STATUSES, 'fixed'])
    .limit(200)
  const openFiles = ((openRows ?? []) as Array<{ environment: { aiScan?: { scanner?: string; file?: string } } | null }>)
    .map((r) => r.environment?.aiScan)
    .filter((a) => a?.scanner === 'llm_calls' && typeof a.file === 'string')
    .map((a) => a!.file!)
  const pick = pickPaths(tree.entries, openFiles)
  const paths = [...pick.agent, ...pick.source]
  // One bounded batch of file text at a time (G-2): read, scan, drop.
  const sizes = new Map(tree.entries.map((e) => [e.path, e.size]))
  const batches = scanBatches(paths, (p) => sizes.get(p) ?? 0, deps.batch ?? AI_SCAN_BATCH)
  // One question to GitHub, and only when the repo has a workflow.
  const workflowDefault = pick.agent.some((p) => aiPathKind(p) === 'workflow') ? await (deps.workflowDefault ?? readWorkflowDefault)(repo.repo) : null
  const scan = await scanInBatches(batches, (batch) => deps.readBlobs(repo.repo, head.sha, batch), workflowDefault)
  const unreadable = { agent: 0, source: 0 }
  for (const p of scan.unreadablePaths) {
    if (pick.agent.includes(p)) unreadable.agent++
    else unreadable.source++
  }
  const result = scan.result
  const owners = await skillOwners(tree, (path) => deps.readBlobs(repo.repo, head.sha, [path]))
  // A CODEOWNERS that was not read closes nothing, like any other agent file.
  if (owners === null && !tree.truncated) unreadable.agent++
  result.findings.push(...(owners ?? []))
  sortFindings(result.findings)
  const agentComplete = !tree.truncated && pick.agent.length === pick.agentTotal && unreadable.agent === 0
  const sourceComplete = !tree.truncated && pick.source.length === pick.sourceTotal && unreadable.source === 0
  const complete: Record<AiScanner, boolean> = { agent_rules: agentComplete, mcp_config: agentComplete, llm_calls: sourceComplete }
  const notChecked: string[] = []
  if (tree.truncated) notChecked.push('Your repo is too large for GitHub to list in one read, so parts of it were not scanned. Run the CLI in CI for the whole repo.')
  if (!sourceComplete && !tree.truncated) {
    notChecked.push(`Model calls in your code: read ${pick.source.length - unreadable.source} of ${pick.sourceTotal} source files. Run npx mushi-mushi security scan --push in CI to scan all of them.`)
  }
  if (owners === null) notChecked.push('Whether your agent skills have a code owner: the CODEOWNERS file, or the whole list of files, could not be read.')
  notChecked.push('MCP tool descriptions and pins: only the CLI lists tools (mushi security scan --list-tools), because it starts your MCP servers on your machine.')
  const input: AiRunInput = {
    origin: 'github',
    trigger,
    commitSha: head.sha,
    scanned: result.scanned,
    complete,
    modelCallFiles: result.modelCallFiles,
    findings: result.findings,
    toolHashes: null,
    notChecked,
    readFiles: scan.readPaths.filter((p) => pick.source.includes(p)),
  }
  const summary = await recordAiScan(db, projectId, input, deps, runId)
  return { status: 'done', summary }
}
