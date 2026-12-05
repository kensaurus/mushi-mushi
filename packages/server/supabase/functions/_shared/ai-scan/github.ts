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
 * CI for the whole repo. Mushi never clones; file text is scanned in memory
 * and dropped.
 */

import type { getServiceClient } from '../db.ts'
import type { RecipeRepo, RecipeRepoResolution } from '../recipe-github.ts'
import { aiPathKind, scanAiFiles, type AiScanner } from './core.ts'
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
  const texts = paths.length ? await deps.readBlobs(repo.repo, head.sha, paths) : new Map<string, string | null>()
  const files: Array<{ path: string; text: string }> = []
  const unreadable = { agent: 0, source: 0 }
  for (const p of paths) {
    const t = texts.get(p)
    if (typeof t === 'string') files.push({ path: p, text: t })
    else if (pick.agent.includes(p)) unreadable.agent++
    else unreadable.source++
  }
  const result = scanAiFiles(files)
  const agentComplete = !tree.truncated && pick.agent.length === pick.agentTotal && unreadable.agent === 0
  const sourceComplete = !tree.truncated && pick.source.length === pick.sourceTotal && unreadable.source === 0
  const complete: Record<AiScanner, boolean> = { agent_rules: agentComplete, mcp_config: agentComplete, llm_calls: sourceComplete }
  const notChecked: string[] = []
  if (tree.truncated) notChecked.push('Your repo is too large for GitHub to list in one read, so parts of it were not scanned. Run the CLI in CI for the whole repo.')
  if (!sourceComplete && !tree.truncated) {
    notChecked.push(`Model calls in your code: read ${pick.source.length - unreadable.source} of ${pick.sourceTotal} source files. Run npx mushi-mushi security scan --push in CI to scan all of them.`)
  }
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
    readFiles: files.map((f) => f.path).filter((p) => pick.source.includes(p)),
  }
  const summary = await recordAiScan(db, projectId, input, deps, runId)
  return { status: 'done', summary }
}
