/**
 * skill-sync — Syncs SKILL.md files from allowlisted GitHub repos into
 * the agent_skills catalog. Runs daily from pg_cron and on manual trigger.
 *
 * Auth:    requireServiceRoleAuth (internal only — cron + api/routes/skills.ts trigger)
 * Trigger: pg_cron `mushi-skill-sync-daily` at 02:50 UTC (every enabled source;
 *          migration 20261207130000_skill_sources_sync_metadata.sql)
 *          + POST /v1/admin/skills/sources/:id/sync (console Sync now / Full re-sync)
 *
 * What it does:
 *   1. For each enabled skill_source row (optionally scoped to one source_id):
 *      a. Resolve the ref to a commit id. When it equals last_synced_sha and the
 *         last sync was clean (and this is not a full re-sync), record the check
 *         and stop: nothing in the repo changed.
 *      b. Fetch the repo tree at that commit; find skills/<name>/SKILL.md and
 *         skills-cursor/<name>/SKILL.md paths.
 *      c. Read the pack version (root package.json `version`) and its family
 *         index (docs/SKILLS.md, else skills/<x>/references/index.md) for each
 *         skill's category; a slug the index does not list falls back to its
 *         prefix (_shared/skill-pack-meta.ts).
 *      d. Fetch each file and its scripts, and keep the new version out when the
 *         AI scan is sure about one of them (_shared/skill-intake.ts). A stored
 *         text that starts such a script goes is_active = false until a later
 *         sync finds the skill clean. Parse YAML frontmatter
 *         (name/description/license).
 *      e. Compute SHA-256 content hash; skip if unchanged (and same category).
 *      f. Parse chain_slugs from workflow bundle bodies (Read ~/.cursor/skills/<x>/SKILL.md lines).
 *      g. Embed the description via OpenAI text-embedding-3-small.
 *      h. Upsert into agent_skills.
 *   2. Update skill_sources: last_synced_at / _count / _sha / _version,
 *      last_sync_stats (total, synced, unchanged, skipped, failed, kept_out)
 *      and last_sync_error, which names skills kept out and files GitHub would not return (rate limit
 *      included). Rows that synced are kept when others fail.
 *   3. Log to pipeline_runs for observability.
 *
 * Security:
 *   - GitHub fetches use GITHUB_TOKEN env var (read-only PAT, optional).
 *   - Only allowlisted repo slugs from skill_sources are ever fetched.
 *   - No user-supplied URLs — all fetches are from trusted GitHub API.
 *   - Secret-pattern scan before embedding/storing skill body.
 */

import { getServiceClient } from '../_shared/db.ts'
import { log as rootLog } from '../_shared/logger.ts'
import { errorForLog } from '../_shared/log-error.ts'
import { withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { createEmbedding } from '../_shared/embeddings.ts'
import { installationIdForRepo, resolveProjectGithubToken } from '../_shared/github.ts'
import { scanForSecrets } from '../_shared/secret-scan.ts'
import {
  canStartScripts,
  keptOutNotice,
  SKILL_SCRIPT_LIMITS,
  SkillKeptOut,
  skillRepoToken,
  skillScriptHold,
  skillScriptIndex,
  skillSizeHold,
  skillTextHold,
  type KeptOut,
  type KeptOutState,
  type RepoEntry,
} from '../_shared/skill-intake.ts'
import { capSkillDescription, parseChainSlugs, parseFrontmatter } from '../_shared/skill-frontmatter.ts'
import {
  canSkipUnchangedCommit,
  categoryFor,
  categoryMap,
  describeSyncFailures,
  emptySyncStats,
  packIndexCandidates,
  parseCommitSha,
  parsePackVersion,
  parseSkillIndex,
  type SkillSyncStats,
} from '../_shared/skill-pack-meta.ts'

declare const Deno: {
  serve(handler: (req: Request) => Response | Promise<Response>): void
  env: { get(name: string): string | undefined }
}

const log = rootLog.child('skill-sync')

// ── Types ────────────────────────────────────────────────────────────────────

interface SkillFrontmatter {
  name: string
  description: string
  license?: string
  compatibility?: string
}

interface ParsedSkill {
  slug: string
  category: string
  frontmatter: SkillFrontmatter
  body: string
  chainSlugs: string[]
  contentHash: string
}

interface SkillSource {
  id: string
  project_id: string
  repo_slug: string
  ref: string
  enabled: boolean
  last_synced_sha?: string | null
  last_sync_error?: string | null
  last_sync_stats?: Partial<SkillSyncStats> | null
}

// ── SHA-256 content hash ──────────────────────────────────────────────────────
async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

// ── GitHub API helpers ────────────────────────────────────────────────────────

/**
 * Decode GitHub's base64 file content as UTF-8. `atob` alone yields one char
 * per byte (Latin-1), which stored "—" as mojibake ("â" plus control chars).
 * @internal Exported for tests only.
 */
export function decodeBase64Utf8(content: string): string {
  const binary = atob(content.replace(/\n/g, ''))
  return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)))
}

function githubHeaders(token: string | null): Record<string, string> {
  const h: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'mushi-skill-sync/1.0',
  }
  if (token) h['Authorization'] = `Bearer ${token}`
  return h
}

/** GitHub's "rate limit exceeded" hint for a failed read, or ''. */
function rateLimitHint(res: Response): string {
  return (res.status === 403 || res.status === 429) && res.headers.get('X-RateLimit-Remaining') === '0'
    ? ' — GitHub rate limit exceeded; set GITHUB_TOKEN on the edge function'
    : ''
}

/** The commit a branch or tag points at, so the tree and the record agree. */
async function fetchCommitSha(repoSlug: string, ref: string, token: string | null): Promise<string> {
  const url = `https://api.github.com/repos/${repoSlug}/commits/${encodeURIComponent(ref)}`
  const res = await fetch(url, { headers: githubHeaders(token) })
  if (!res.ok) {
    const msg = await res.text().catch(() => String(res.status))
    throw new Error(`GitHub commit lookup failed for ${repoSlug}@${ref}: ${res.status}${rateLimitHint(res)} — ${msg.slice(0, 200)}`)
  }
  const sha = parseCommitSha(((await res.json()) as { sha?: unknown }).sha)
  if (!sha) throw new Error(`GitHub returned no commit id for ${repoSlug}@${ref}`)
  return sha
}

async function fetchRepoTree(repoSlug: string, ref: string, token: string | null): Promise<{ tree: RepoEntry[]; truncated: boolean }> {
  const url = `https://api.github.com/repos/${repoSlug}/git/trees/${ref}?recursive=1`
  const res = await fetch(url, { headers: githubHeaders(token) })
  if (!res.ok) {
    const msg = await res.text().catch(() => String(res.status))
    throw new Error(`GitHub tree fetch failed for ${repoSlug}@${ref}: ${res.status}${rateLimitHint(res)} — ${msg.slice(0, 200)}`)
  }
  const data = (await res.json()) as { tree?: RepoEntry[]; truncated?: boolean }
  if (data.truncated) {
    log.warn('GitHub tree response truncated — large repo, may miss some skills', { repoSlug })
  }
  return { tree: data.tree ?? [], truncated: data.truncated === true }
}

async function fetchBlobContent(repoSlug: string, sha: string, token: string | null): Promise<string> {
  const url = `https://api.github.com/repos/${repoSlug}/git/blobs/${sha}`
  const res = await fetch(url, { headers: githubHeaders(token) })
  if (!res.ok) {
    const msg = await res.text().catch(() => String(res.status))
    throw new Error(`GitHub blob fetch failed ${repoSlug}@${sha.slice(0, 8)}: ${res.status}${rateLimitHint(res)} — ${msg.slice(0, 120)}`)
  }
  const data = (await res.json()) as { content?: string; encoding?: string }
  if (data.encoding !== 'base64' || !data.content) {
    throw new Error(`Unexpected blob encoding for ${sha}: ${data.encoding}`)
  }
  return decodeBase64Utf8(data.content)
}

async function fetchFileContent(repoSlug: string, ref: string, path: string, blobSha: string | undefined, token: string | null): Promise<string> {
  if (blobSha) return fetchBlobContent(repoSlug, blobSha, token)
  const url = `https://api.github.com/repos/${repoSlug}/contents/${path}?ref=${ref}`
  const res = await fetch(url, { headers: githubHeaders(token) })
  if (!res.ok) {
    const msg = await res.text().catch(() => String(res.status))
    throw new Error(`GitHub file fetch failed ${repoSlug}/${path}@${ref}: ${res.status}${rateLimitHint(res)} — ${msg.slice(0, 120)}`)
  }
  const data = (await res.json()) as { content?: string; encoding?: string }
  if (data.encoding !== 'base64' || !data.content) {
    throw new Error(`Unexpected encoding for ${path}: ${data.encoding}`)
  }
  return decodeBase64Utf8(data.content)
}

// ── Parse a single SKILL.md file ──────────────────────────────────────────────
/**
 * The parsed skill, or null when the file is read but not stored (no
 * frontmatter, a missing field, a secret). A file GitHub will not return
 * throws, so the sync counts it as failed rather than skipped, and a version
 * the check keeps out throws SkillKeptOut.
 */
async function parseSkillFile(
  repoSlug: string,
  ref: string,
  path: string,
  blobSha: string | undefined,
  token: string | null,
  knownSlugs: ReadonlySet<string>,
  categories: ReadonlyMap<string, string> | null,
  holdFor: (path: string, text: string) => Promise<KeptOut | null>,
): Promise<ParsedSkill | null> {
  // Extract slug from path: skills/<slug>/SKILL.md or skills-cursor/<slug>/SKILL.md
  const pathParts = path.split('/')
  if (pathParts.length < 3) return null
  const slug = pathParts[pathParts.length - 2]
  if (!slug || slug.length > 64) return null

  const rawContent = await fetchFileContent(repoSlug, ref, path, blobSha, token)

  // The AI scan reads what an agent would read and start. First, because a
  // version skipped below leaves the stored text, which may start the same script.
  const hold = await holdFor(path, rawContent)
  if (hold) throw new SkillKeptOut(hold, await sha256(rawContent))

  // Security: skip files containing secret patterns. One shared scan
  // (_shared/secret-scan.ts) for every text Mushi stores or feeds to an LLM.
  const secretKind = scanForSecrets(rawContent)
  if (secretKind) {
    log.warn('SKILL.md contains potential secret — skipping', { path, kind: secretKind })
    return null
  }

  const parsed = parseFrontmatter(rawContent)
  if (!parsed) {
    log.warn('No frontmatter found — skipping', { path })
    return null
  }

  const { frontmatter, body } = parsed

  // Validate required fields per Agent Skills spec
  if (!frontmatter.name || !frontmatter.description) {
    log.warn('Missing required frontmatter fields — skipping', { path, name: frontmatter.name })
    return null
  }

  // Enforce slug consistency: name in frontmatter must match directory name
  // (per spec). We use the directory slug as canonical if they differ.
  const canonicalSlug = slug

  // Enforce description length (≤ 1024 chars per spec)
  const description = capSkillDescription(frontmatter.description)

  const contentHash = await sha256(rawContent)
  const chainSlugs = parseChainSlugs(body, frontmatter, { selfSlug: canonicalSlug, knownSlugs })

  return {
    slug: canonicalSlug,
    category: categoryFor(canonicalSlug, categories),
    frontmatter: {
      name: frontmatter.name,
      description,
      license: frontmatter.license,
      compatibility: frontmatter.compatibility,
    },
    body,
    chainSlugs,
    contentHash,
  }
}

/** Skills fetched and embedded at once; GitHub and OpenAI both take this easily. */
const SYNC_CONCURRENCY = 6

// ── Pack details (version + family index) ────────────────────────────────────
/**
 * The pack version (root package.json) and slug → category from the pack's
 * own index. Neither is required: a repo without them still syncs, with
 * categories from the slug prefix. A read that fails adds to `reasons`.
 * @internal Exported for tests only.
 */
export async function readPackDetails(
  repoSlug: string,
  tree: RepoEntry[],
  reasons: string[],
  token: string | null,
): Promise<{ version: string | null; categories: Map<string, string> | null }> {
  const byPath = new Map(tree.filter((i) => i.type === 'blob').map((i) => [i.path, i]))
  let version: string | null = null
  const pkg = byPath.get('package.json')
  if (pkg) {
    try {
      version = parsePackVersion(await fetchBlobContent(repoSlug, pkg.sha, token))
    } catch (err) {
      reasons.push(`package.json: ${String(err)}`)
    }
  }
  let categories: Map<string, string> | null = null
  for (const path of packIndexCandidates([...byPath.keys()])) {
    try {
      const families = parseSkillIndex(await fetchBlobContent(repoSlug, byPath.get(path)!.sha, token))
      if (families.length > 0) {
        categories = categoryMap(families)
        break
      }
    } catch (err) {
      reasons.push(`${path}: ${String(err)}`)
    }
  }
  return { version, categories }
}

// ── Sync one source ───────────────────────────────────────────────────────────
async function syncSource(
  db: ReturnType<typeof getServiceClient>,
  source: SkillSource,
  force = false,
): Promise<SkillSyncStats> {
  const slog = log.child('source', { sourceId: source.id, repo: source.repo_slug, ref: source.ref })
  slog.info('Starting sync')

  // Resolve the ref first: the tree, the version and the record all describe
  // that one commit, even if the branch moves while the sync runs.
  let commitSha: string
  let token: string | null
  let tree: RepoEntry[]
  let truncated: boolean
  try {
    token = await skillRepoToken({
      platformToken: Deno.env.get('GITHUB_TOKEN') ?? null,
      read: async (t) => {
        const res = await fetch(`https://api.github.com/repos/${source.repo_slug}`, { headers: githubHeaders(t) })
        return { status: res.status, private: ((await res.json().catch(() => ({}))) as { private?: boolean }).private }
      },
      appToken: async () =>
        resolveProjectGithubToken(db, source.project_id, await installationIdForRepo(db, source.project_id, source.repo_slug), {
          allowEnvFallback: false,
        }),
    })
    commitSha = await fetchCommitSha(source.repo_slug, source.ref, token)
    if (canSkipUnchangedCommit(source, commitSha, force)) {
      return await recordUnchangedCommit(db, source, slog)
    }
    ;({ tree, truncated } = await fetchRepoTree(source.repo_slug, commitSha, token))
  } catch (err) {
    slog.error('Failed to fetch repo tree', { err: errorForLog(err) })
    throw err
  }

  // Find SKILL.md files — support both flat (skills/<slug>/SKILL.md) and
  // nested catalog layouts (skills/<category>/<slug>/SKILL.md).
  const skillItems = tree.filter(
    (item) =>
      item.type === 'blob' &&
      item.path.endsWith('/SKILL.md') &&
      (item.path.startsWith('skills/') || item.path.startsWith('skills-cursor/')),
  )
  const stats = emptySyncStats(skillItems.length)
  /** Why files failed, first few only, for last_sync_error. */
  const reasons: string[] = []
  const noteFailure = (what: string, err: unknown) => {
    stats.failed++
    if (reasons.length < 3) reasons.push(`${what}: ${String(err)}`.slice(0, 240))
  }

  // A script several skills name is read once.
  const scriptsOf = skillScriptIndex(tree, skillItems.map((item) => item.path))
  const scriptHolds = new Map<string, Promise<KeptOut | null>>()
  const scriptHold = (script: RepoEntry): Promise<KeptOut | null> => {
    let hold = scriptHolds.get(script.path)
    if (!hold) {
      if (scriptHolds.size >= SKILL_SCRIPT_LIMITS.perSync) throw new Error(`This repo is too big to check: one sync reads at most ${SKILL_SCRIPT_LIMITS.perSync} scripts`)
      hold = fetchBlobContent(source.repo_slug, script.sha, token).then((text) => skillScriptHold(script.path, text))
      scriptHolds.set(script.path, hold)
    }
    return hold
  }

  /** Why a version is kept out, or null. Throws when a script was not read: unread is not clean. */
  const holdFor = async (path: string, text: string): Promise<KeptOut | null> => {
    const textHold = skillTextHold(text)
    const found = scriptsOf(path, text)
    const sizeHold = skillSizeHold(found)
    if (sizeHold) return sizeHold
    try {
      if (truncated) throw new Error('This repo is too big to check: GitHub did not list all of it')
      for (const script of found.scripts) {
        const hold = await scriptHold(script).catch((err) => {
          throw new Error(`${script.path} could not be checked, so nothing changed for this skill. ${err instanceof Error ? err.message : String(err)}`)
        })
        if (hold) return hold
      }
    } catch (err) {
      if (!textHold) throw err
    }
    return textHold
  }

  const keptOut: Array<{ slug: string; notice: string }> = []
  /** Leave the stored version as it is, or take it from agents too when it starts scripts and one of them is the reason. */
  const keepOut = async (slug: string, { hold, contentHash }: SkillKeptOut): Promise<void> => {
    const { data: stored, error } = await db
      .from('agent_skills')
      .select('id, body_md, content_hash, is_active')
      .eq('source_id', source.id)
      .eq('slug', slug)
      .maybeSingle()
    if (error) throw new Error(error.message)
    let state: KeptOutState = !stored ? 'never_stored' : stored.is_active ? 'old_in_use' : 'paused'
    const startsIt = stored && hold.script && (stored.content_hash === contentHash || canStartScripts(stored.body_md as string, hold.script))
    if (startsIt && state === 'old_in_use') {
      const { error: pauseErr } = await db.from('agent_skills').update({ is_active: false }).eq('id', stored.id)
      if (pauseErr) throw new Error(pauseErr.message)
      state = 'paused'
    }
    stats.kept_out++
    keptOut.push({ slug, notice: keptOutNotice(slug, hold, state) })
    slog.warn('Kept out a skill version', { slug, why: hold.why, state })
  }

  // Every skill in this repo, so a chain only names skills that exist.
  const knownSlugs = new Set(skillItems.map((item) => item.path.split('/').slice(-2, -1)[0]))

  slog.info('Found SKILL.md files', { count: skillItems.length, hasGithubToken: Boolean(Deno.env.get('GITHUB_TOKEN')) })

  const packReasons: string[] = []
  const pack = await readPackDetails(source.repo_slug, tree, packReasons, token)
  slog.info('Pack details', { version: pack.version, indexed: pack.categories?.size ?? 0 })

  // Fetch existing content hashes for change detection
  const { data: existingSkills } = await db
    .from('agent_skills')
    .select('id, slug, content_hash, description, category, is_active')
    .eq('source_id', source.id)

  const existingBySlug = new Map(
    (existingSkills ?? []).map((s) => [
      s.slug as string,
      {
        id: s.id as string,
        hash: s.content_hash as string,
        description: s.description as string | null,
        category: s.category as string | null,
        active: s.is_active as boolean,
      },
    ]),
  )
  // Skills stored without a vector still need one even when unchanged.
  const { data: unembedded } = await db
    .from('agent_skills')
    .select('slug')
    .eq('source_id', source.id)
    .is('description_embedding', null)
  const missingEmbedding = new Set((unembedded ?? []).map((s) => s.slug as string))

  // Resolve BYOK key for embeddings (uses project's OpenAI key if configured)
  const openaiKey = Deno.env.get('OPENAI_API_KEY') ?? ''

  // Process each SKILL.md (use tree blob SHA to avoid extra contents API
  // round-trips), SYNC_CONCURRENCY at a time: one by one, a full re-sync of
  // ~170 skills (fetch + embedding each) outlasted the function's time limit
  // and stopped a third of the way through.
  const syncOne = async (item: RepoEntry): Promise<void> => {
    const path = item.path
    let skill: ParsedSkill | null
    try {
      skill = await parseSkillFile(source.repo_slug, commitSha, path, item.sha, token, knownSlugs, pack.categories, holdFor)
    } catch (caught) {
      let err = caught
      if (err instanceof SkillKeptOut) {
        try {
          await keepOut(path.split('/').slice(-2, -1)[0], err)
          return
        } catch (storeErr) {
          err = storeErr
        }
      }
      slog.warn('Failed to fetch SKILL.md', { path, err: errorForLog(err) })
      noteFailure(path, err)
      return
    }
    try {
      if (!skill) {
        stats.skipped++
        return
      }

      // Unchanged file and same family: nothing to write. A family the pack's
      // index moved still rewrites the row, and so does a skill that was
      // taken from agents and is clean again.
      const existing = existingBySlug.get(skill.slug)
      if (!force && existing?.hash === skill.contentHash && existing.category === skill.category && existing.active) {
        slog.debug('No change — skipping', { slug: skill.slug })
        stats.unchanged++
        return
      }

      // Embed the description only when it changed (or was never embedded);
      // the upsert below leaves an omitted vector as it was.
      const needsEmbedding =
        !existing || existing.description !== skill.frontmatter.description || missingEmbedding.has(skill.slug)
      let embedding: number[] | null = null
      if (openaiKey && needsEmbedding) {
        try {
          embedding = await createEmbedding(skill.frontmatter.description, { projectId: source.project_id, functionName: 'skill-sync' })
        } catch (embErr) {
          slog.warn('Embedding failed — storing without vector', { slug: skill.slug, err: errorForLog(embErr) })
        }
      }

      // Upsert
      const upsertData: Record<string, unknown> = {
        source_id: source.id,
        slug: skill.slug,
        category: skill.category,
        title: skill.frontmatter.name || skill.slug,
        description: skill.frontmatter.description,
        license: skill.frontmatter.license ?? null,
        compatibility: skill.frontmatter.compatibility ?? null,
        body_md: skill.body,
        chain_slugs: skill.chainSlugs,
        content_hash: skill.contentHash,
        is_active: true,
        updated_at: new Date().toISOString(),
      }
      if (embedding) upsertData.description_embedding = JSON.stringify(embedding)

      const { error } = await db
        .from('agent_skills')
        .upsert(upsertData, { onConflict: 'source_id,slug' })

      if (error) {
        slog.error('Upsert failed', { slug: skill.slug, error: errorForLog(error) })
        noteFailure(skill.slug, error.message)
      } else {
        slog.debug('Upserted', { slug: skill.slug })
        stats.synced++
      }
    } catch (err) {
      slog.error('Error processing skill', { path, err: errorForLog(err) })
      noteFailure(path, err)
    }
  }

  const queue = [...skillItems]
  await Promise.all(
    Array.from({ length: Math.min(SYNC_CONCURRENCY, queue.length) }, async () => {
      for (let item = queue.shift(); item; item = queue.shift()) await syncOne(item)
    }),
  )

  // Catalog size after sync (not just newly-upserted rows — incremental syncs often sync 0)
  const { count: catalogCount } = await db
    .from('agent_skills')
    .select('id', { count: 'exact', head: true })
    .eq('source_id', source.id)
    .eq('is_active', true)

  const { error: recordErr } = await db
    .from('skill_sources')
    .update({
      last_synced_at: new Date().toISOString(),
      last_synced_count: catalogCount ?? stats.synced,
      // A sync with failures also writes last_sync_error, so the next run
      // retries this commit instead of skipping it (canSkipUnchangedCommit).
      last_synced_sha: commitSha,
      last_synced_version: pack.version,
      last_sync_stats: stats,
      last_sync_error: describeSyncFailures(stats, [...reasons, ...packReasons], keptOut),
    })
    .eq('id', source.id)
  if (recordErr) {
    // Without this the sync looks fine and last_synced_at silently stops moving.
    slog.error('Could not record the sync on skill_sources', { error: errorForLog(recordErr) })
    throw new Error(`Synced, but could not record it: ${recordErr.message}`)
  }

  slog.info('Sync complete', { ...stats, commit: commitSha.slice(0, 7), version: pack.version })
  return stats
}

/** Same commit as the last clean sync: record the check, change nothing else. */
async function recordUnchangedCommit(
  db: ReturnType<typeof getServiceClient>,
  source: SkillSource,
  slog: typeof log,
): Promise<SkillSyncStats> {
  const { count } = await db
    .from('agent_skills')
    .select('id', { count: 'exact', head: true })
    .eq('source_id', source.id)
    .eq('is_active', true)
  const stats = { ...emptySyncStats(count ?? 0), unchanged: count ?? 0 }
  const { error } = await db
    .from('skill_sources')
    .update({ last_synced_at: new Date().toISOString(), last_synced_count: count ?? 0, last_sync_stats: stats })
    .eq('id', source.id)
  if (error) throw new Error(`Could not record the sync: ${error.message}`)
  slog.info('Commit unchanged since the last sync — nothing to fetch', { commit: source.last_synced_sha })
  return stats
}

// ── Log to pipeline_runs ──────────────────────────────────────────────────────
async function logPipelineRun(
  db: ReturnType<typeof getServiceClient>,
  name: string,
  rowsOut: number,
  error: string | null,
): Promise<void> {
  await db.from('pipeline_runs').insert({
    run_name: name,
    rows_in: 0,
    rows_out: rowsOut,
    rows_blocked: 0,
    error,
    metadata: { source: 'skill-sync' },
  }).then(() => {}, () => {}) // best-effort
}

// ── Main handler ──────────────────────────────────────────────────────────────
Deno.serve(withSentry(async (req: Request): Promise<Response> => {
  const authErr = requireServiceRoleAuth(req)
  if (authErr) return authErr

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'POST required' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const body = await req.json().catch(() => ({})) as { source_id?: string; force?: boolean }
  const db = getServiceClient()

  // Load enabled sources (optionally scoped to a single source)
  let query = db.from('skill_sources').select('*').eq('enabled', true)
  if (body.source_id) query = query.eq('id', body.source_id)
  const { data: sources, error: sourcesErr } = await query

  if (sourcesErr) {
    return new Response(JSON.stringify({ error: sourcesErr.message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  if (!sources || sources.length === 0) {
    return new Response(JSON.stringify({ ok: true, message: 'No enabled skill sources found' }), {
      headers: { 'Content-Type': 'application/json' },
    })
  }

  // `errors` stays for callers that read it (CLI `mushi skills sync`):
  // failed files, skills kept out, and sources that could not sync at all.
  const totals = { synced: 0, unchanged: 0, skipped: 0, failed: 0, kept_out: 0, errors: 0 }

  for (const source of sources as SkillSource[]) {
    try {
      const stats = await syncSource(db, source, body.force ?? false)
      totals.synced += stats.synced
      totals.unchanged += stats.unchanged
      totals.skipped += stats.skipped
      totals.failed += stats.failed
      totals.kept_out += stats.kept_out
      totals.errors += stats.failed + stats.kept_out
    } catch (err) {
      log.error('Source sync failed', { sourceId: source.id, err: errorForLog(err) })
      totals.errors++
      await db
        .from('skill_sources')
        .update({ last_sync_error: String(err).slice(0, 500) })
        .eq('id', source.id)
    }
  }

  await logPipelineRun(db, 'skill-sync', totals.synced, totals.errors > 0 ? `${totals.errors} skill errors` : null)

  return new Response(JSON.stringify({ ok: true, ...totals }), {
    headers: { 'Content-Type': 'application/json' },
  })
}))
