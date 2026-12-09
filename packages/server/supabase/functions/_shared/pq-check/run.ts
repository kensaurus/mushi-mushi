/**
 * FILE: packages/server/supabase/functions/_shared/pq-check/run.ts
 * PURPOSE: Run post-quantum readiness for one app (ADR 0136) and store it as one gate run on
 *          RADAR_PQ_GATE (`portfolio_radar_pq`) with its gate_findings, the way the radar stores
 *          its own runs (radar/record.ts); read the latest run back as one row per layer.
 *
 * What it touches, and only that:
 *   - TLS: the app's declared site hosts (deploy target URLs, at most MAX_SITE_HOSTS) and
 *     `<ref>.supabase.co`, each at most 2 connections, 5 s each (tls-probe.ts);
 *   - Supabase: the public JWKS, and two read-only Management API GETs with the app's saved
 *     token when one exists (supabase.ts);
 *   - the repo: at most MAX_SCAN_FILES files at the default-branch head, never `.env*`
 *     (repo-scan.ts), through the same GitHub reads the radar uses.
 * Runs only while release flag `pq_readiness` is on for the app (the caller checks).
 */

import type { getServiceClient } from '../db.ts'
import type { RecipeRepo, RecipeRepoResolution } from '../recipe-github.ts'
import { recordRun, type RadarRunSummary } from '../radar/record.ts'
import { RADAR_PQ_GATE } from '../radar/gates.ts'
import { PQ_RULE_IDS, RADAR_RULES, type DetectorResult, type DetectorState, type PqRuleId } from '../radar/types.ts'
import { probeHost, type TlsProbeDeps } from './tls-probe.ts'
import { pickScanPaths, scanRepoPq } from './repo-scan.ts'
import { readSupabasePq, supabaseHost, SUPABASE_REF_RE, type SupabasePqDeps } from './supabase.ts'
import { evaluatePq, type ProbedHost, type RepoInput } from './rules.ts'

type Db = ReturnType<typeof getServiceClient>

/** The release flag (rollout-flags.ts). */
export const PQ_FLAG = 'pq_readiness'
/** Manual runs per app per hour (POST …/pq-readiness/run). */
export const PQ_RUNS_PER_HOUR = 6
export const MAX_SITE_HOSTS = 3
/** The whole TLS step for one app stops waiting after this (the daily radar budgets 60 s to start projects). */
const TLS_BUDGET_MS = 15_000

export interface PqRunDeps {
  tls: TlsProbeDeps
  supabase: (db: Db, projectId: string) => SupabasePqDeps
  resolveRepo: (db: Db, projectId: string) => Promise<RecipeRepoResolution>
  getDefaultHead: (repo: RecipeRepo) => Promise<{ branch: string; sha: string }>
  listTree: (repo: RecipeRepo, sha: string) => Promise<{ entries: Array<{ path: string; size: number }>; truncated: boolean }>
  readBlobs: (repo: RecipeRepo, sha: string, paths: readonly string[]) => Promise<Map<string, string | null>>
  now: () => Date
}

/** Hostnames of the https site URLs the app declares (mushi.recipe.json deploy targets). */
export function declaredSiteHosts(manifest: unknown): string[] {
  const m = (manifest && typeof manifest === 'object' ? manifest : {}) as { deploy?: { targets?: unknown } }
  const targets = Array.isArray(m.deploy?.targets) ? (m.deploy!.targets as unknown[]).slice(0, 20) : []
  const hosts = new Set<string>()
  for (const t of targets) {
    const raw = (t as { url?: unknown } | null)?.url
    if (typeof raw !== 'string' || raw.length > 2000) continue
    try {
      const u = new URL(raw)
      if (u.protocol === 'https:' && !u.port) hosts.add(u.hostname.toLowerCase())
    } catch {
      // not a URL
    }
  }
  return [...hosts].slice(0, MAX_SITE_HOSTS)
}

const errText = (err: unknown) => ((err as Error)?.message ?? String(err)).slice(0, 200)

async function withBudget<T>(p: Promise<T>, ms: number, fallback: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([p, new Promise<T>((resolve) => { timer = setTimeout(() => resolve(fallback()), ms) })])
  } finally {
    clearTimeout(timer)
  }
}

async function readRepo(db: Db, projectId: string, deps: PqRunDeps): Promise<{ input: RepoInput; sha: string | null }> {
  let res: RecipeRepoResolution
  try {
    res = await deps.resolveRepo(db, projectId)
  } catch (err) {
    return { input: { kind: 'unavailable', why: `the repo could not be read (${errText(err)}).`, failed: true }, sha: null }
  }
  if (!res.ok) return { input: { kind: 'unavailable', why: res.repoConnected ? 'Mushi Mushi has no GitHub access to this repo.' : 'connect GitHub to check the repo.', failed: false }, sha: null }
  try {
    const head = await deps.getDefaultHead(res.repo)
    const tree = await deps.listTree(res.repo, head.sha)
    const pick = pickScanPaths(tree.entries)
    const texts = pick.paths.length ? await deps.readBlobs(res.repo, head.sha, pick.paths) : new Map<string, string | null>()
    const files: Record<string, string> = {}
    for (const [p, t] of texts) if (typeof t === 'string') files[p] = t
    const facts = scanRepoPq(files, tree.entries.map((e) => e.path))
    return { input: { kind: 'read', facts, partial: pick.partial || tree.truncated, filesRead: Object.keys(files).length }, sha: head.sha }
  } catch (err) {
    return { input: { kind: 'unavailable', why: `the repo could not be read (${errText(err)}).`, failed: true }, sha: null }
  }
}

/** Run every layer for one app and record it. Never green by default (rules.ts). */
export async function runPqCheck(db: Db, projectId: string, deps: PqRunDeps, triggeredBy = 'manual'): Promise<RadarRunSummary> {
  const now = deps.now()
  const [{ data: snap }, { data: settings }] = await Promise.all([
    db.from('app_recipe_snapshots').select('manifest').eq('project_id', projectId).eq('is_current', true).maybeSingle(),
    db.from('project_settings').select('supabase_project_ref').eq('project_id', projectId).maybeSingle(),
  ])
  const own = declaredSiteHosts((snap as { manifest?: unknown } | null)?.manifest ?? null)
  const rawRef = (settings as { supabase_project_ref?: string | null } | null)?.supabase_project_ref ?? null
  const ref = rawRef && SUPABASE_REF_RE.test(rawRef) ? rawRef : null
  const targets: Array<{ host: string; own: boolean }> = [...own.map((host) => ({ host, own: true })), ...(ref ? [{ host: supabaseHost(ref), own: false }] : [])]

  const tlsStep = Promise.all(targets.map(async (t): Promise<ProbedHost> => ({ ...(await probeHost(t.host, deps.tls)), own: t.own })))
  const timedOut = (): ProbedHost[] => targets.map((t) => ({ host: t.host, own: t.own, kex: { kind: 'skipped', why: 'the probe ran out of time' }, chain: { kind: 'skipped', why: 'the probe ran out of time' } }))
  const [hosts, supabase, repo] = await Promise.all([
    withBudget(tlsStep, TLS_BUDGET_MS, timedOut),
    readSupabasePq(ref, deps.supabase(db, projectId)),
    readRepo(db, projectId, deps),
  ])
  const results = evaluatePq({ now, hosts, supabase, repo: repo.input })
  // No commit_sha: the run is about the live app as much as the repo, so no per-commit rollup
  // (a pull request's status) may pick it up. The head it read is kept in the summary.
  return recordRun(db, projectId, RADAR_PQ_GATE, triggeredBy, null, results, { hosts: targets.length, repoSha: repo.sha }, now)
}

// ── read model ───────────────────────────────────────────────────────────────

export interface PqLayerView {
  ruleId: PqRuleId
  title: string
  state: DetectorState
  /** The row's one plain sentence. */
  reason: string
  findings: Array<{ id: string; severity: string; message: string; filePath: string | null; line: number | null; fix: string | null; target: string | null }>
}

export interface PqReadinessView {
  available: true
  checkedAt: string | null
  status: string | null
  layers: PqLayerView[]
}

/** The latest pq run as one row per layer; a layer with no answer is "Not checked yet". */
export async function readPqReadiness(db: Db, projectId: string): Promise<PqReadinessView> {
  const { data: run } = await db
    .from('gate_runs')
    .select('id, status, summary, completed_at, started_at')
    .eq('project_id', projectId)
    .eq('gate', RADAR_PQ_GATE)
    .order('started_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  const r = run as { id: string; status: string; summary: { results?: Array<{ ruleId: string; state: DetectorState; reason: string }> } | null; completed_at: string | null; started_at: string } | null
  const { data: rows } = r
    ? await db.from('gate_findings').select('id, severity, rule_id, message, file_path, line, suggested_fix').eq('gate_run_id', r.id).eq('allowlisted', false).limit(200)
    : { data: [] }
  const findings = (rows ?? []) as Array<{ id: string; severity: string; rule_id: string; message: string; file_path: string | null; line: number | null; suggested_fix: { fix?: string; target?: string } | null }>
  const layers = PQ_RULE_IDS.map((ruleId): PqLayerView => {
    const res = r?.summary?.results?.find((x) => x.ruleId === ruleId)
    return {
      ruleId,
      title: RADAR_RULES[ruleId].title,
      state: res?.state ?? 'unknown',
      reason: res?.reason ?? 'Not checked yet.',
      findings: findings
        .filter((f) => f.rule_id === ruleId)
        .map((f) => ({ id: f.id, severity: f.severity, message: f.message, filePath: f.file_path, line: f.line, fix: f.suggested_fix?.fix || null, target: f.suggested_fix?.target ?? null })),
    }
  })
  return { available: true, checkedAt: r ? r.completed_at ?? r.started_at : null, status: r?.status ?? null, layers }
}

export type { DetectorResult }
