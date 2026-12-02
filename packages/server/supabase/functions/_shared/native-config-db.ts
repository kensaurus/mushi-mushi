/**
 * FILE: packages/server/supabase/functions/_shared/native-config-db.ts
 * PURPOSE: One project's native config check (ADR 0086): run inside
 *          vuln-watch's daily pass, which already holds the repo tree and the
 *          parsed lockfiles at the default-branch head.
 *
 *   1. Read each capacitor.config.{ts,js,json} (never run).
 *   2. Pick the installed Capacitor packages (native-config/check.ts) from the
 *      lockfile nearest the config.
 *   3. Facts per name@version come from `native_plugin_facts` (a published
 *      version never changes), else from the npm tarball (native-config/
 *      tarball.ts), at most MAX_NEW_FETCHES new ones a run.
 *   4. checkNativeConfig decides; a finding becomes a `native_config` report
 *      (one open per app + plugin + key, `pattern_key`), at most
 *      DAILY_LIMIT new reports a day. A dismissed one is never filed again; a
 *      fixed one that comes back reopens.
 *   5. An open report closes as fixed when this run read its config and the
 *      key is gone, or the installed plugin now reads it.
 *
 * Never green by default: anything not read leaves the report as it was.
 * Only package names and versions leave Mushi (to registry.npmjs.org).
 */

import type { getServiceClient } from './db.ts'
import { log } from './logger.ts'
import type { RecipeRepo, TreeEntry } from './recipe-github.ts'
import { isCapacitorConfigPath, parseCapacitorConfig, type ParsedCapacitorConfig } from './native-config/config-parse.ts'
import { checkNativeConfig, nativeConfigPatternKey, pluginCandidates, reportForFinding, shippedPlatforms, type NativeConfigFinding, type NativeConfigUnknown } from './native-config/check.ts'
import { pluginFacts, PLUGIN_FACTS_VERSION, type Platform, type PluginFacts } from './native-config/plugin-facts.ts'
import { fetchPackageFiles, type Fetcher } from './native-config/tarball.ts'
import { matchNativeErrorPlaybook, nativeErrorPlaybookSection, nativePlaybookText } from './native-error-playbook.ts'

type Db = ReturnType<typeof getServiceClient>

const nlog = log.child('native-config')

export const NATIVE_CONFIG_SOURCE = 'native_config'
/** New tarballs read per project per run; the rest wait for the next run (facts are cached). */
export const MAX_NEW_FETCHES = 15
export const DAILY_LIMIT = 5
const MAX_CONFIG_BYTES = 256 * 1024
const MAX_CONFIGS = 5
/** A version the registry did not serve is tried again after this. */
const RETRY_FAILED_MS = 7 * 24 * 3600_000
export const NATIVE_CONFIG_OPEN_STATUSES = ['new', 'queued', 'pending', 'submitted', 'classified', 'triaged', 'grouped', 'reopened', 'fixing', 'in_progress'] as const
const FIXED_STATUSES = ['fixed', 'verified', 'resolved']

export interface NativeConfigDeps {
  readBlobs: (repo: RecipeRepo, sha: string, paths: readonly string[]) => Promise<Map<string, string | null>>
  fetcher: Fetcher
  now: () => Date
  /** Facts shared by every project of one invocation. */
  factsCache?: Map<string, PluginFacts | null>
}

export interface NativeConfigInstalled {
  ecosystem: string
  name: string
  version: string
  /** The lockfile it came from. */
  sourcePath: string
}

export interface NativeConfigRunSummary {
  configs: string[]
  packagesRead: number
  checked: number
  findings: number
  filed: number
  reopened: number
  closed: number
  capped: number
  unknown: Array<{ pluginId: string; platform: Platform | null; why: string }>
  warnings: string[]
}

const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '')

/** Packages from the deepest lockfile whose directory holds the config (a monorepo's app), else all npm packages. */
export function packagesForConfig(configPath: string, installed: readonly NativeConfigInstalled[]): NativeConfigInstalled[] {
  const npm = installed.filter((p) => p.ecosystem === 'npm')
  const dir = dirOf(configPath)
  const locks = [...new Set(npm.map((p) => p.sourcePath))].filter((l) => dir.startsWith(dirOf(l))).sort((a, b) => dirOf(b).length - dirOf(a).length)
  return locks.length ? npm.filter((p) => p.sourcePath === locks[0]) : npm
}

async function loadFacts(db: Db, wanted: Array<{ name: string; version: string }>, deps: NativeConfigDeps, warnings: string[]): Promise<{ facts: PluginFacts[]; fetched: number; pending: number }> {
  const cache = deps.factsCache ?? new Map<string, PluginFacts | null>()
  const key = (p: { name: string; version: string }) => `${p.name}@${p.version}`
  const missing = wanted.filter((p) => !cache.has(key(p)))
  if (missing.length) {
    const { data, error } = await db
      .from('native_plugin_facts')
      .select('package_name, version, facts, error, analyzed_at')
      .eq('facts_version', PLUGIN_FACTS_VERSION)
      .in('package_name', [...new Set(missing.map((p) => p.name))])
    if (error) warnings.push(`Could not read cached plugin facts: ${error.message.slice(0, 120)}`)
    const now = deps.now().getTime()
    for (const r of (data ?? []) as Array<{ package_name: string; version: string; facts: PluginFacts | null; error: string | null; analyzed_at: string }>) {
      const k = `${r.package_name}@${r.version}`
      if (!missing.some((p) => key(p) === k)) continue
      if (r.facts) cache.set(k, r.facts)
      else if (r.error && now - Date.parse(r.analyzed_at) < RETRY_FAILED_MS) cache.set(k, null)
    }
  }
  let fetched = 0
  let pending = 0
  for (const p of wanted) {
    const k = key(p)
    if (cache.has(k)) continue
    if (fetched >= MAX_NEW_FETCHES) {
      pending++
      continue
    }
    fetched++
    let facts: PluginFacts | null = null
    let err: string | null = null
    try {
      const pkg = await fetchPackageFiles(p.name, p.version, deps.fetcher)
      facts = pluginFacts(p.name, p.version, pkg.files)
    } catch (e) {
      err = ((e as Error)?.message ?? String(e)).slice(0, 300)
      warnings.push(`${k}: ${err}`)
    }
    cache.set(k, facts)
    const { error } = await db.from('native_plugin_facts').upsert(
      { package_name: p.name, version: p.version, facts_version: PLUGIN_FACTS_VERSION, facts, error: err, analyzed_at: deps.now().toISOString() },
      { onConflict: 'package_name,version,facts_version' },
    )
    if (error) nlog.warn('plugin facts not cached', { pkg: k, err: error.message })
  }
  if (pending) warnings.push(`${pending} more plugin package${pending === 1 ? '' : 's'} will be read on the next run.`)
  const facts = wanted.map((p) => cache.get(key(p))).filter((f): f is PluginFacts => Boolean(f))
  return { facts, fetched, pending }
}

function startOfUtcDay(d: Date): string {
  return `${d.toISOString().slice(0, 10)}T00:00:00.000Z`
}

interface ExistingRow {
  id: string
  status: string
  closed_reason: string | null
  pattern_key: string | null
  environment: Record<string, unknown> | null
  custom_metadata: Record<string, unknown> | null
}

/** Does this run's evidence say the open report's problem is gone? A reason, or null to leave it. */
export function resolvedReason(
  env: { configPath?: unknown; pluginId?: unknown; key?: unknown; platforms?: unknown },
  read: { treePaths: Set<string> | null; configs: Map<string, ParsedCapacitorConfig>; facts: PluginFacts[]; unknown?: Map<string, NativeConfigUnknown[]> },
): string | null {
  const configPath = typeof env.configPath === 'string' ? env.configPath : null
  const pluginId = typeof env.pluginId === 'string' ? env.pluginId : null
  const key = typeof env.key === 'string' ? env.key : null
  if (!configPath || !pluginId || !key) return null
  if (read.treePaths && !read.treePaths.has(configPath)) return `${configPath} is gone from the default branch`
  const cfg = read.configs.get(configPath)
  if (!cfg || cfg.pluginsOpaque) return null
  const plugin = cfg.plugins.find((p) => p.id === pluginId)
  if (!plugin) return `${configPath} no longer configures ${pluginId}`
  if (plugin.opaque) return null
  if (!plugin.keys.some((k) => k.key === key)) return `${configPath} no longer sets ${pluginId}.${key}`
  const platforms = (Array.isArray(env.platforms) ? env.platforms : []).filter((p): p is Platform => p === 'android' || p === 'ios')
  if (platforms.length === 0) return null
  const readsNow = platforms.every((p) => read.facts.some((f) => f.platforms[p]?.reads.some((r) => r.plugin === pluginId && r.key === key)))
  if (readsNow) return `the installed plugin now reads ${key} on ${platforms.join(' and ')}`
  // The check decided this plugin on those platforms this run and found nothing:
  // e.g. the config now also sets the key the platform reads (androidClientId).
  const unsure = (read.unknown?.get(configPath) ?? []).some((u) => (u.pluginId === pluginId || u.pluginId === '*') && (u.platform == null || platforms.includes(u.platform)))
  if (read.unknown && !unsure) {
    const set = plugin.keys.map((k) => k.key).filter((k) => k !== key && k.toLowerCase().endsWith(key.replace(/^[a-z]+/, '').toLowerCase()))
    return set.length ? `${configPath} now also sets ${set.join(', ')}` : `the check no longer finds ${pluginId}.${key} ignored`
  }
  return null
}

export async function runNativeConfigCheck(
  db: Db,
  ctx: { projectId: string; repo: RecipeRepo; repoUrl: string; sha: string; entries: readonly TreeEntry[]; treeComplete: boolean; installed: readonly NativeConfigInstalled[] },
  deps: NativeConfigDeps,
): Promise<NativeConfigRunSummary> {
  const summary: NativeConfigRunSummary = { configs: [], packagesRead: 0, checked: 0, findings: 0, filed: 0, reopened: 0, closed: 0, capped: 0, unknown: [], warnings: [] }
  const now = deps.now()
  const nowIso = now.toISOString()
  const treePaths = ctx.entries.map((e) => e.path)
  const configEntries = ctx.entries.filter((e) => isCapacitorConfigPath(e.path) && e.size <= MAX_CONFIG_BYTES).slice(0, MAX_CONFIGS)

  const { data: existingData, error: exErr } = await db
    .from('reports')
    .select('id, status, closed_reason, pattern_key, environment, custom_metadata')
    .eq('project_id', ctx.projectId)
    .eq('source', NATIVE_CONFIG_SOURCE)
    .is('parent_report_id', null)
    .order('created_at', { ascending: false })
    .limit(500)
  if (exErr) throw new Error(`could not read native_config reports: ${exErr.message}`)
  const existing = (existingData ?? []) as ExistingRow[]
  if (configEntries.length === 0 && existing.length === 0) return summary

  const texts = configEntries.length ? await deps.readBlobs(ctx.repo, ctx.sha, configEntries.map((e) => e.path)) : new Map<string, string | null>()
  const configs = new Map<string, ParsedCapacitorConfig>()
  for (const e of configEntries) {
    const t = texts.get(e.path)
    if (typeof t === 'string') configs.set(e.path, parseCapacitorConfig(t))
    else summary.warnings.push(`${e.path} could not be read.`)
  }
  summary.configs = [...configs.keys()]

  const findings: NativeConfigFinding[] = []
  const allFacts: PluginFacts[] = []
  const unknownByConfig = new Map<string, NativeConfigUnknown[]>()
  for (const [path, parsed] of configs) {
    const pkgs = packagesForConfig(path, ctx.installed)
    const shipped = shippedPlatforms(path, treePaths, pkgs.map((p) => p.name))
    const candidates = pluginCandidates(pkgs, parsed.plugins.map((p) => p.id))
    const { facts, fetched } = await loadFacts(db, candidates, deps, summary.warnings)
    summary.packagesRead += fetched
    allFacts.push(...facts)
    const out = checkNativeConfig({ configPath: path, config: parsed, shipped, packages: facts })
    summary.checked += out.checked
    summary.unknown.push(...out.unknown.slice(0, 20))
    unknownByConfig.set(path, out.unknown)
    findings.push(...out.findings)
  }
  summary.findings = findings.length

  // Close what this run shows is gone.
  const read = { treePaths: ctx.treeComplete ? new Set(treePaths) : null, configs, facts: allFacts, unknown: unknownByConfig }
  const current = new Set(findings.map((f) => nativeConfigPatternKey(f)))
  for (const r of existing) {
    if (!(NATIVE_CONFIG_OPEN_STATUSES as readonly string[]).includes(r.status) || !r.pattern_key || current.has(r.pattern_key)) continue
    const reason = resolvedReason(r.environment ?? {}, read)
    if (!reason) continue
    const { data: moved } = await db
      .from('reports')
      .update({ status: 'fixed', fixed_at: nowIso, updated_at: nowIso, custom_metadata: { ...(r.custom_metadata ?? {}), resolution: { kind: 'native_config_recheck', reason, sha: ctx.sha, at: nowIso } } })
      .eq('id', r.id)
      .eq('status', r.status)
      .select('id')
    if (moved && (moved as unknown[]).length) summary.closed++
  }

  // File, reopen or skip each finding.
  const newest = new Map<string, ExistingRow>()
  for (const r of existing) if (r.pattern_key && !newest.has(r.pattern_key)) newest.set(r.pattern_key, r)
  const { count: filedToday } = await db.from('reports').select('id', { count: 'exact', head: true }).eq('project_id', ctx.projectId).eq('source', NATIVE_CONFIG_SOURCE).gte('created_at', startOfUtcDay(now))
  let budget = Math.max(0, DAILY_LIMIT - (filedToday ?? 0))
  for (const f of findings.sort((a, b) => Number(b.kind === 'unread_on_platform') - Number(a.kind === 'unread_on_platform'))) {
    const r = reportForFinding(f, { repoUrl: ctx.repoUrl, commitSha: ctx.sha })
    const prev = newest.get(r.pattern_key)
    if (prev && (NATIVE_CONFIG_OPEN_STATUSES as readonly string[]).includes(prev.status)) continue
    // A person dismissed it (false alarm, won't fix…): it stays dismissed, like an ignored Sentry issue.
    if (prev && prev.status === 'dismissed') continue
    if (prev && FIXED_STATUSES.includes(prev.status)) {
      const { data: moved } = await db
        .from('reports')
        .update({ status: 'reopened', updated_at: nowIso, description: r.description, environment: r.environment, custom_metadata: { ...(prev.custom_metadata ?? {}), regressed: { at: nowIso, from_status: prev.status, sha: ctx.sha } } })
        .eq('id', prev.id)
        .eq('status', prev.status)
        .select('id')
      if (moved && (moved as unknown[]).length) summary.reopened++
      continue
    }
    if (prev) continue
    if (budget <= 0) {
      summary.capped++
      continue
    }
    const { data: report, error } = await db.from('reports').insert({
      project_id: ctx.projectId,
      source: NATIVE_CONFIG_SOURCE,
      category: 'bug',
      description: r.description,
      summary: r.summary,
      component: r.component,
      severity: r.severity,
      status: 'classified',
      confidence: 1,
      bug_ontology_tags: r.tags,
      pattern_key: r.pattern_key,
      reporter_token_hash: 'cron:native-config',
      environment: r.environment,
    }).select('id').maybeSingle()
    if (error?.code === '23505') continue
    if (error || !report) {
      summary.warnings.push(`Report for ${f.pluginId}.${f.key} not filed: ${(error?.message ?? 'no row').slice(0, 160)}`)
      continue
    }
    budget--
    summary.filed++
  }
  if (summary.capped) summary.warnings.push(`${summary.capped} more native config report${summary.capped === 1 ? '' : 's'} wait for tomorrow (limit ${DAILY_LIMIT} a day).`)
  nlog.info('native config check', { projectId: ctx.projectId, configs: summary.configs.length, checked: summary.checked, findings: summary.findings, filed: summary.filed, closed: summary.closed })
  return summary
}

/** Open native config findings of an app, for the known-error playbook (native-error-playbook.ts). */
export async function openNativeConfigFindings(db: Db, projectId: string): Promise<Array<{ reportId: string; platforms: Platform[]; pluginId: string; key: string; title: string }>> {
  const { data, error } = await db
    .from('reports')
    .select('id, summary, environment')
    .eq('project_id', projectId)
    .eq('source', NATIVE_CONFIG_SOURCE)
    .in('status', [...NATIVE_CONFIG_OPEN_STATUSES])
    .limit(20)
  if (error) return []
  return ((data ?? []) as Array<{ id: string; summary: string | null; environment: Record<string, unknown> | null }>).flatMap((r) => {
    const env = r.environment ?? {}
    if (typeof env.pluginId !== 'string' || typeof env.key !== 'string') return []
    const platforms = (Array.isArray(env.platforms) ? env.platforms : []).filter((p): p is Platform => p === 'android' || p === 'ios')
    return [{ reportId: r.id, platforms, pluginId: env.pluginId, key: env.key, title: r.summary ?? `${env.pluginId} ignores ${env.key}` }]
  })
}

const PLAYBOOK_REPORT_COLUMNS = 'id, project_id, source, summary, description, console_logs'

/**
 * The known native error section for a report's diagnosis or fix prompt (ADR
 * 0086 decision 7): '' when no signature matches, so an ordinary report costs
 * no database read. A row without `console_logs` (a caller that selected
 * fewer columns) is read again for the text. A match lists the app's open
 * native_config reports as step 1. Never throws: a failure means no section.
 *
 * `quoteEvidence`: false for Stage 2 (air gap: Mushi's own text only), true
 * where the prompt already holds the raw report (Stage 1, the fix prompts).
 */
export async function nativePlaybookForReport(
  db: Db,
  row: Record<string, unknown>,
  opts: { quoteEvidence: boolean },
): Promise<string> {
  try {
    if (row.source === NATIVE_CONFIG_SOURCE) return ''
    let report = row
    if (!('console_logs' in row) && typeof row.id === 'string') {
      const { data } = await db.from('reports').select(PLAYBOOK_REPORT_COLUMNS).eq('id', row.id).maybeSingle()
      if (data) report = { ...(data as Record<string, unknown>), ...row }
      if (report.source === NATIVE_CONFIG_SOURCE) return ''
    }
    const text = nativePlaybookText(report)
    if (matchNativeErrorPlaybook(text).length === 0) return ''
    const projectId = typeof report.project_id === 'string' ? report.project_id : null
    const findings = projectId ? await openNativeConfigFindings(db, projectId) : []
    return nativeErrorPlaybookSection({ text, nativeConfigFindings: findings, quoteEvidence: opts.quoteEvidence })
  } catch (err) {
    nlog.warn('native playbook section failed', { reportId: row.id, error: err instanceof Error ? err.message : String(err) })
    return ''
  }
}
