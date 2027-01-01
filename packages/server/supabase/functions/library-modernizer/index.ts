/**
 * library-modernizer — weekly cron.
 *
 * The cron call lists the repos and hands each one to a call of its own (steps.ts), so no worker
 * does them all.
 *
 * For each project_repos row that's primary + indexed, fetch the top-level
 * dependency manifest (package.json / pyproject.toml / requirements.txt /
 * Cargo.toml), ask Sonnet (BYOK) which deps look "materially behind" by
 * checking changelog_url via Firecrawl, and persist findings into
 * `modernization_findings`. Each high/medium severity finding also creates
 * a synthetic `reports` row (category='other', tagged 'modernization') so
 * it lands in the existing triage queue.
 *
 * Auth: pg_cron POSTs with the service-role bearer; we re-validate
 * identically to sentry-seer-poll. Never accept external requests.
 *
 * Versions come from the registry, never from the model (2026-10-02: the
 * model proposed @sentry/react 10.45 → 8.55 and @stripe/react-stripe-js
 * 6.2 → 3.5 from stale training data). A finding is filed only when npm's
 * latest stable is strictly newer than the declared range's floor and outside
 * the range (_shared/modernizer-versions.ts). Manifests other than
 * package.json have no registry check yet, so they are skipped.
 *
 * Cost control:
 *   - No upgradable dependency, or only known ones (modernizer-known.ts) → no LLM call at all.
 *   - Per repo, the first 40 top-level deps are checked on npm; at most 10
 *     upgrade candidates go to the model.
 *   - Per dep, max 1 firecrawl scrape (cached 24h).
 *   - LLM call uses BYOK Anthropic; project skipped if no key + no env fallback.
 */

import { withPlainWriting } from '../_shared/plain-writing.ts'
import { Hono } from 'npm:hono@4'
import { upgradeWord } from '../_shared/modernization-dispatch.ts'
import { reconcileFixedFindings } from '../_shared/modernization-dispatch-db.ts'
import { moveUpgrade, readKnownUpgrades, upgradeStep } from '../_shared/modernizer-known.ts'
import { z } from 'npm:zod@3'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { log as rootLog } from '../_shared/logger.ts'
import { errorForLog } from '../_shared/log-error.ts'
import { stampCheckFindingBreakdown } from '../_shared/experience-writeback.ts'
import { ensureSentry, sentryHonoErrorHandler } from '../_shared/sentry.ts'
import { LlmFailoverError, withAnthropicOrOpenAi } from '../_shared/llm-failover.ts'
import { firecrawlScrapeChangelog } from '../_shared/firecrawl.ts'
import { MODERNIZER_EFFORT, MODERNIZER_FALLBACK, MODERNIZER_MODEL, THINKING_HEADROOM_TOKENS } from '../_shared/models.ts'
import { claudeGenerateObject } from '../_shared/claude-messages.ts'
import { withLlmUsage } from '../_shared/llm-usage.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { dependencyAuditPrompt } from './prompt.ts'
import { reposThisWeek, runSweep, stepCaller, type RepoResult } from './steps.ts'
import { platformGithubTokenFor } from '../_shared/github.ts'
import {
  bindFindingsToRegistry,
  npmLatestStableInfo,
  splitPeerBlocked,
  expoBundledModules,
  splitExpoPinned,
  upgradeCandidates,
} from '../_shared/modernizer-versions.ts'

ensureSentry('library-modernizer')

const log = rootLog.child('library-modernizer')
const app = new Hono()
app.onError(sentryHonoErrorHandler)

function getDb() {
  return createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    { auth: { persistSession: false } },
  )
}

// Wave S (2026-04-23): mirror prompt-auto-tune — delegate to shared
// `requireServiceRoleAuth` so pg_cron callers passing
// `MUSHI_INTERNAL_CALLER_SECRET` are accepted. See auth.ts for the
// constant-time compare rationale.

async function readVaultSecret(
  db: ReturnType<typeof getDb>,
  ref: string | null | undefined,
): Promise<string | null> {
  if (!ref) return null
  if (!ref.startsWith('vault://')) return ref
  const { data, error } = await db.rpc('vault_get_secret', { secret_id: ref.slice('vault://'.length) })
  if (error) return null
  return typeof data === 'string' ? data : null
}

const MANIFEST_FILES = [
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'Cargo.toml',
  'go.mod',
] as const

type ManifestKind = typeof MANIFEST_FILES[number]

interface ParsedDep {
  name: string
  version: string
}

function parseManifest(kind: ManifestKind, contents: string): ParsedDep[] {
  try {
    if (kind === 'package.json') {
      const pkg = JSON.parse(contents) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
      const deps: ParsedDep[] = []
      for (const [name, version] of Object.entries(pkg.dependencies ?? {})) {
        deps.push({ name, version: String(version) })
      }
      // Skip devDependencies — too noisy for the first pass.
      return deps
    }
    if (kind === 'requirements.txt') {
      return contents
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith('#'))
        .map((l) => {
          const m = l.match(/^([A-Za-z0-9_.-]+)\s*([=<>~!^]=?\s*[A-Za-z0-9._*+-]+)?/)
          return m ? { name: m[1], version: (m[2] ?? '').trim() } : null
        })
        .filter((d): d is ParsedDep => d !== null)
    }
    if (kind === 'go.mod') {
      const lines = contents.split('\n')
      const deps: ParsedDep[] = []
      let inRequire = false
      for (const raw of lines) {
        const line = raw.trim()
        if (line.startsWith('require (')) { inRequire = true; continue }
        if (inRequire && line === ')') { inRequire = false; continue }
        const single = line.match(/^require\s+([^\s]+)\s+(\S+)/)
        if (single) {
          deps.push({ name: single[1], version: single[2] })
          continue
        }
        if (inRequire) {
          const m = line.match(/^([^\s]+)\s+(\S+)/)
          if (m) deps.push({ name: m[1], version: m[2] })
        }
      }
      return deps
    }
    if (kind === 'pyproject.toml' || kind === 'Cargo.toml') {
      // Cheap section-level grep — full TOML parsing would pull a heavy
      // dep we don't otherwise need. Only top-level dependencies.
      const deps: ParsedDep[] = []
      const sectionMatch = contents.match(kind === 'pyproject.toml'
        ? /\[project\.dependencies\]([^\[]*)/m
        : /\[dependencies\]([^\[]*)/m,
      )
      if (sectionMatch) {
        for (const raw of sectionMatch[1].split('\n')) {
          const line = raw.trim()
          if (!line || line.startsWith('#')) continue
          const m = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*"([^"]+)"/)
          if (m) deps.push({ name: m[1], version: m[2] })
        }
      }
      return deps
    }
  } catch (err) {
    log.warn('parseManifest failed', { kind, error: errorForLog(err) })
  }
  return []
}

async function fetchManifest(
  token: string | null,
  owner: string,
  repo: string,
  ref: string,
  path: string,
): Promise<string | null> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github.raw',
    'X-GitHub-Api-Version': '2022-11-28',
  }
  if (token) headers.Authorization = `Bearer ${token}`
  const url = `https://api.github.com/repos/${owner}/${repo}/contents/${encodeURIComponent(path)}?ref=${encodeURIComponent(ref)}`
  const res = await fetch(url, { headers })
  if (!res.ok) return null
  const text = await res.text()
  if (text.length > 500_000) return null
  return text
}

function parseRepoUrl(url: string): { owner: string; repo: string } | null {
  const cleaned = url.replace(/\.git$/, '').replace(/^git@github\.com:/, 'https://github.com/')
  const m = cleaned.match(/github\.com\/([^/]+)\/([^/]+)/)
  return m ? { owner: m[1], repo: m[2] } : null
}

const findingSchema = z.object({
  findings: z.array(z.object({
    name: z.string().describe('Package/dep name as it appears in the manifest.'),
    currentVersion: z.string(),
    suggestedVersion: z.string().describe('Copy the npm latest stable given for this package.'),
    // No 'security': known holes come from advisory data (vuln-watch, ADR 0038 decision 10), never a model's guess.
    severity: z.enum(['major', 'minor', 'deprecated']),
    summary: z.string().min(20).max(400)
      .describe('2-3 sentences: what changed, why upgrading matters, and any breaking-change risk.'),
    changelogUrl: z.string().url().nullable().optional(),
  })).max(8),
})

interface ProjectRow {
  project_id: string
  repo_id: string
  repo_url: string
  default_branch: string
}

async function processRepo(
  db: ReturnType<typeof getDb>,
  row: ProjectRow,
): Promise<RepoResult> {
  const parsed = parseRepoUrl(row.repo_url)
  if (!parsed) return { scanned: 0, created: 0, skipped: 'bad_repo_url' }

  // GitHub token for the repo (vault-stored, or the platform token on the
  // operator's own apps). We tolerate
  // a missing token for public repos — the contents API still works.
  const { data: settings } = await db
    .from('project_settings')
    .select('github_installation_token_ref')
    .eq('project_id', row.project_id)
    .maybeSingle()
  const ghToken = await readVaultSecret(db, settings?.github_installation_token_ref as string | null) ?? await platformGithubTokenFor(db, row.project_id)

  let manifestPath: string | null = null
  let manifestKind: ManifestKind | null = null
  let manifestContents: string | null = null
  for (const candidate of MANIFEST_FILES) {
    const txt = await fetchManifest(ghToken, parsed.owner, parsed.repo, row.default_branch, candidate)
    if (txt) {
      manifestPath = candidate
      manifestKind = candidate
      manifestContents = txt
      break
    }
  }

  if (!manifestKind || !manifestContents) {
    return { scanned: 0, created: 0, skipped: 'no_manifest' }
  }

  if (manifestKind !== 'package.json') {
    // No registry check for this ecosystem yet; a model-only guess is how the
    // downgrade proposals happened.
    return { scanned: 0, created: 0, skipped: 'registry_check_unsupported' }
  }

  const parsedDeps = parseManifest(manifestKind, manifestContents)
  const allDeps = parsedDeps.slice(0, 40)
  if (allDeps.length === 0) return { scanned: 0, created: 0, skipped: 'empty_manifest' }

  const latestByName = new Map<string, string | null>()
  const peersByName = new Map<string, Record<string, string>>()
  for (let i = 0; i < allDeps.length; i += 8) {
    const batch = allDeps.slice(i, i + 8)
    const latest = await Promise.all(batch.map((d) => npmLatestStableInfo(d.name)))
    batch.forEach((d, j) => {
      latestByName.set(d.name, latest[j]?.version ?? null)
      if (latest[j]) peersByName.set(d.name, latest[j]!.peers)
    })
  }
  // An upgrade another installed package's latest release still forbids is
  // not actionable (it proposed @sentry/react 11 next to @sentry/capacitor,
  // which pins @sentry/react 10.69.0).
  const { ready, blocked } = splitPeerBlocked(upgradeCandidates(allDeps, latestByName), peersByName)
  if (blocked.length > 0) {
    log.info('upgrades held by a peer pin', {
      projectId: row.project_id,
      blocked: blocked.map((b) => `${b.name}@${b.latest} (${b.blockedBy} needs ${b.requires})`),
    })
  }
  // In an Expo app the SDK decides native module versions.
  const expoDep = parsedDeps.find((d) => d.name === 'expo')
  const expoPins = expoDep ? await expoBundledModules(expoDep.version) : null
  const { ready: proposable, pinned } = splitExpoPinned(ready, expoPins)
  if (pinned.length > 0) {
    log.info('upgrades held by the Expo SDK pin', {
      projectId: row.project_id,
      pinned: pinned.map((p) => `${p.name}@${p.latest} (expo pins ${p.expoPin})`),
    })
  }
  // An upgrade already on the list, or already turned down, is not proposed again (modernizer-known.ts).
  const known = await readKnownUpgrades(db, row.project_id, row.repo_id, proposable.map((c) => c.name))
  const today = new Date().toISOString().slice(0, 10)
  const unseen: typeof proposable = []
  for (const c of proposable) {
    const step = upgradeStep(c, known, today)
    if (step.do === 'propose') unseen.push(c)
    if (step.do !== 'move') continue
    const failed = await moveUpgrade(db, step.finding, c)
    if (failed) log.warn('known upgrade not moved to its new version', { dep: c.name, error: errorForLog(failed) })
  }
  const candidates = unseen.slice(0, 10)
  if (candidates.length === 0) return { scanned: allDeps.length, created: 0, skipped: null }
  const deps = candidates.map((c) => ({ name: c.name, version: c.installed }))

  // Best-effort scrape changelog for first 3 deps with a likely upstream URL.
  // The model gets either real release-notes or a single-line "no changelog".
  const releaseNotes: Array<{ name: string; notes: string }> = []
  for (const dep of deps.slice(0, 3)) {
    const guesses = guessChangelogUrls(manifestKind, dep.name)
    for (const url of guesses.slice(0, 2)) {
      try {
        const scraped = await firecrawlScrapeChangelog(db, row.project_id, url)
        const md = scraped.markdown.slice(0, 4000)
        if (md.length > 200) {
          releaseNotes.push({ name: dep.name, notes: md })
          break
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (msg === 'FIRECRAWL_NOT_CONFIGURED') {
          // No firecrawl key → fall back to manifest-only LLM analysis.
          break
        }
        if (msg !== 'FIRECRAWL_DOMAIN_NOT_ALLOWED' && msg !== 'FIRECRAWL_HTTP_404') {
          log.warn('firecrawl scrape failed', { dep: dep.name, error: msg })
        }
      }
    }
  }

  let plan: z.infer<typeof findingSchema>
  try {
    const usageFor = (model: string, keySource: 'byok' | 'env') => ({
      functionName: 'library-modernizer',
      stage: 'dependency-audit',
      projectId: row.project_id,
      model,
      keySource,
    })
    const auditSystem = withPlainWriting(`You are a senior dependency auditor. Each dependency below is behind npm's latest stable release; the installed range and the latest version are facts from the npm registry, do not change them. Use the optional release-notes excerpts to set severity. Mark deprecated/yanked packages as 'deprecated'; otherwise 'major' (breaking) vs 'minor'. Do not judge security: known vulnerabilities are checked separately from advisory data. Return at most 8 findings — only flag genuinely actionable ones.`)
    const auditPrompt = dependencyAuditPrompt({ manifestPath, manifestKind, candidates, releaseNotes })
    // The app's own keys first, then the platform keys through the
    // library-modernizer route (provider and model from kenji).
    const routed = await withAnthropicOrOpenAi(
      db,
      row.project_id,
      // claudeGenerateObject validates the reply against findingSchema.
      (key) => withLlmUsage(db, usageFor(key.model ?? MODERNIZER_MODEL, key.source), () => claudeGenerateObject({
        apiKey: key.key,
        model: key.model ?? MODERNIZER_MODEL,
        effort: MODERNIZER_EFFORT,
        schema: findingSchema,
        system: auditSystem,
        prompt: auditPrompt,
        // Up to 8 findings of ~400 chars, plus room for adaptive thinking.
        maxTokens: 2_000 + THINKING_HEADROOM_TOKENS,
      })).then((r) => r.object as z.infer<typeof findingSchema>),
      async (key) => {
        const [{ openAiProvider }, { generateObject }] = await Promise.all([
          import('../_shared/openai-compat.ts'),
          import('../_shared/ai-sdk.ts'),
        ])
        const openai = openAiProvider({ apiKey: key.key, ...(key.baseUrl ? { baseURL: key.baseUrl } : {}) })
        return withLlmUsage(db, usageFor(key.model ?? MODERNIZER_FALLBACK, key.source), () => generateObject({
          model: openai(key.model ?? MODERNIZER_FALLBACK, { structuredOutputs: false }),
          schema: findingSchema,
          system: auditSystem,
          prompt: auditPrompt,
          maxTokens: 2_000,
        })).then((r) => r.object as z.infer<typeof findingSchema>)
      },
      { feature: 'library-modernizer', tier: 'standard' },
    )
    plan = routed.result
  } catch (err) {
    if (err instanceof LlmFailoverError && err.code === 'NO_KEYS_CONFIGURED') {
      return { scanned: deps.length, created: 0, skipped: 'no_llm_key' }
    }
    log.warn('LLM call failed for modernizer', { repo: row.repo_url, error: errorForLog(err) })
    return { scanned: deps.length, created: 0, skipped: 'llm_failed' }
  }

  let created = 0
  // Versions from the manifest and the registry, never from the model.
  for (const f of bindFindingsToRegistry(plan.findings, candidates)) {
    const { error: insErr, data: insData } = await db
      .from('modernization_findings')
      .upsert({
        project_id: row.project_id,
        repo_id: row.repo_id,
        dep_name: f.name,
        current_version: f.currentVersion,
        suggested_version: f.suggestedVersion,
        manifest_path: manifestPath,
        summary: f.summary,
        severity: f.severity,
        changelog_url: f.changelogUrl ?? null,
      }, { onConflict: 'project_id,repo_id,dep_name,suggested_version', ignoreDuplicates: true })
      .select('id, related_report_id, status')
      .maybeSingle()

    if (insErr) {
      log.warn('finding insert failed', { dep: f.name, error: errorForLog(insErr) })
      continue
    }
    if (!insData) continue

    if (!insData.related_report_id && (f.severity === 'major' || f.severity === 'deprecated')) {
      const { data: report, error: reportErr } = await db.from('reports').insert({
        project_id: row.project_id,
        // Without it the column default 'widget' showed a dependency bot as a
        // user's widget report (glot.it, 2026-10-07). Needs migration
        // 20261007140000 applied first, or reports_source_check refuses it.
        source: 'library_modernizer',
        category: 'other',
        description: `[Library Modernization] ${f.name} ${f.currentVersion} → ${f.suggestedVersion}\n\n${f.summary}`,
        summary: `Update ${f.name} (${upgradeWord(f.severity, f.currentVersion, f.suggestedVersion)})`,
        component: f.name,
        // Routine major bumps at 'medium' drowned actual user bugs (2026-08: an
        // inbox of 8 reports was 8 modernizer nags) — file them as 'low'
        // chores. Security reports come from vuln-watch (ADR 0038).
        severity: 'low',
        status: 'classified',
        confidence: 0.9,
        bug_ontology_tags: ['modernization', f.severity],
        reporter_token_hash: 'cron:library-modernizer',
        environment: { source: 'library-modernizer', changelogUrl: f.changelogUrl ?? null },
      }).select('id').maybeSingle()

      // Never silent: a refused insert (e.g. the source CHECK) would otherwise
      // look like "no report needed".
      if (reportErr) log.warn('modernization report insert failed', { dep: f.name, error: errorForLog(reportErr) })

      if (report) {
        // ADR 0131 (ebt_v1): a library update names no broken flow: `none` by fixed rule. Best effort.
        await stampCheckFindingBreakdown(db, row.project_id, report.id, { source: 'library_modernizer' }, (m, meta) => log.warn(m, meta))
        await db
          .from('modernization_findings')
          .update({ related_report_id: report.id })
          .eq('id', insData.id)
      }
    }
    created++
  }

  return { scanned: deps.length, created, skipped: null }
}

/** Keep every host here in CHANGELOG_HOSTS (_shared/firecrawl.ts), or its scrapes need the allow-list. */
function guessChangelogUrls(kind: ManifestKind, name: string): string[] {
  if (kind === 'package.json') {
    const safeName = name.replace(/^@/, '').replace('/', '-')
    return [
      `https://www.npmjs.com/package/${name}`,
      `https://github.com/${safeName}/releases`,
    ]
  }
  if (kind === 'requirements.txt' || kind === 'pyproject.toml') {
    return [`https://pypi.org/project/${name}/`]
  }
  if (kind === 'Cargo.toml') {
    return [`https://crates.io/crates/${name}`]
  }
  if (kind === 'go.mod') {
    return [`https://pkg.go.dev/${name}`]
  }
  return []
}

app.get('/library-modernizer/health', (c) => c.json({ ok: true }))

const REPO_COLUMNS = 'project_id, id, repo_url, default_branch'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** One repo, in a call of its own (steps.ts). */
async function runRepo(db: ReturnType<typeof getDb>, repoId: string): Promise<RepoResult> {
  const { data: r, error } = await db
    .from('project_repos')
    .select(REPO_COLUMNS)
    .eq('id', repoId)
    .eq('is_primary', true)
    .eq('indexing_enabled', true)
    .maybeSingle()
  if (error) throw new Error(`project_repos query failed: ${error.message}`)
  // Unlinked or paused since the sweep listed it.
  if (!r) return { scanned: 0, created: 0, skipped: 'repo_gone' }
  return await processRepo(db, {
    project_id: r.project_id,
    repo_id: r.id,
    repo_url: r.repo_url,
    default_branch: r.default_branch ?? 'main',
  })
}

app.post('/library-modernizer', async (c) => {
  const unauthorized = requireServiceRoleAuth(c.req.raw)
  if (unauthorized) return unauthorized
  const db = getDb()

  const body = (await c.req.json().catch(() => null)) as { repoId?: unknown } | null
  if (body?.repoId !== undefined) {
    const repoId = body.repoId
    if (typeof repoId !== 'string' || !UUID_RE.test(repoId)) return c.json({ ok: false, error: 'repoId is not an id' }, 400)
    try {
      return c.json({ ok: true, result: await runRepo(db, repoId) })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log.error('repo processing failed', { repoId, error: msg })
      return c.json({ ok: true, result: { scanned: 0, created: 0, skipped: `error:${msg.slice(0, 80)}` } })
    }
  }

  const { data: rows, error } = await db
    .from('project_repos')
    .select('id, project_id')
    .eq('is_primary', true)
    .eq('indexing_enabled', true)
    .order('id')
    .limit(1000)

  if (error) {
    log.error('project_repos query failed', { error: error.message })
    return c.json({ ok: false, error: error.message }, 500)
  }
  const repos = (rows ?? []) as Array<{ id: string; project_id: string }>

  // Findings whose report was fixed are done (idempotent; also runs on the
  // console's read). A failure is logged, never fatal.
  const reconciled = await reconcileFixedFindings(db, [...new Set(repos.map((r) => r.project_id))])
  if (reconciled.error) log.warn('modernization reconcile failed (non-fatal)', { error: errorForLog(reconciled.error) })

  const sweep = await runSweep(
    reposThisWeek(repos.map((r) => r.id), Date.now()),
    stepCaller({
      url: Deno.env.get('SUPABASE_URL') ?? '',
      secret: Deno.env.get('MUSHI_INTERNAL_CALLER_SECRET') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    }),
  )
  // Not a 2xx when a repo did not come back or was not started: the job's page shows the run as failed.
  const ok = sweep.failed.length === 0 && sweep.left.length === 0
  if (ok) log.info('modernizer sweep complete', { repos: repos.length, done: sweep.done.length })
  else log.error('modernizer sweep incomplete', { repos: repos.length, done: sweep.done.length, failed: sweep.failed, left: sweep.left })
  return c.json(
    { ok, processed: sweep.done.length, results: sweep.done, failed: sweep.failed, left: sweep.left, resolved: reconciled.resolved },
    ok ? 200 : 502,
  )
})

Deno.serve(app.fetch)
