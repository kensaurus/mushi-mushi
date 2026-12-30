/**
 * mistake-clusterer — BIRCH-style incremental streaming clusterer
 *
 * Schedule: hourly at :43 (pg_cron, migration 20261007142000) + manual POST.
 * Hourly runs the coherence judge once per 6-hour window (see
 * isCoherenceWindow); a faster cadence would re-judge the same candidates.
 *
 * Algorithm (per plan §1a):
 *   For each new report_embedding not yet in report_cluster_membership:
 *     a) find nearest centroid (cosine distance ≤ 0.18 → assign)
 *     b) otherwise start a new candidate cluster
 *     c) re-centroid the matched cluster (running mean update)
 *
 *   Coherence sub-step (every 6h):
 *     For each candidate cluster with size ≥ 3:
 *       - read top-5 reports
 *       - LLM judge rates semantic coherence 0-1
 *       - if coherence ≥ 0.75 → file a lesson that waits for an owner or
 *         admin to approve it before agents see it (ADR 0089 §11)
 *
 * Cost discipline: every LLM call writes an llm_invocations row (recordLlmUsage).
 */

import { openAiProvider } from '../_shared/openai-compat.ts'
import { buildClusterPrompt, type ClusterReport } from '../_shared/cluster-prompt.ts'
import { reportsForModel } from '../_shared/report-for-model.ts'
import { generateObject } from 'npm:ai@4'
import { z } from 'npm:zod@3'
import { getServiceClient } from '../_shared/db.ts'
import { withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { log } from '../_shared/logger.ts'
import { MISTAKE_EFFORT, MISTAKE_MODEL, OPENAI_MINI } from '../_shared/models.ts'
import { claudeGenerateObject } from '../_shared/claude-messages.ts'
import { recordLlmUsage } from '../_shared/llm-usage.ts'
import { LlmFailoverError, withAnthropicOrOpenAi } from '../_shared/llm-failover.ts'
import { isLlmBudgetExceeded } from '../_shared/llm-account-state.ts'
import { isQuotaMessage } from '../_shared/llm-quota.ts'
import { clipAtWord } from '../_shared/text-clip.ts'
import { wholeSentences } from '../_shared/whole-sentences.ts'

// Cosine distance threshold for cluster assignment (≤ = assign, > = new cluster)
const ASSIGN_DISTANCE = 0.18
// Minimum cluster size before coherence check
const MIN_CLUSTER_SIZE = 3
// Coherence threshold for promotion to lesson
const COHERENCE_THRESHOLD = 0.75
// How many reports to feed the coherence judge
const JUDGE_TOP_K = 5
// Max reports to process per run (prevents 15-min timeout)
const MAX_REPORTS_PER_RUN = 200

/**
 * No usable Claude key: none set, over budget, or the organization runs AI on
 * OpenAI (resolveLlmKey hands out no Claude key then, byok.ts). The judge goes
 * on to OpenAI; only when that has no key either does this reach the outer
 * catch. The old text, "No Anthropic key for this project", read as the cause
 * for an organization on OpenAI (Sentry 7818381614).
 */
class NoProjectLlmKeyError extends Error {
  constructor() {
    super('No usable AI key for this project (Claude or OpenAI)')
    this.name = 'NoProjectLlmKeyError'
  }
}

// Longest stored text. Never put these in the schema: given `.max(200)`, the
// model stopped at the 200th character and agents read half a rule (2026-12-30).
// The descriptions ask for a short text; wholeSentences() holds the limit.
const NAME_MAX = 80
const SUMMARY_MAX = 1000
/** As long as a rule a person may type (patchLessonSchema, api/routes/lessons.ts). */
const RULE_MAX = 500

const coherenceSchema = z.object({
  coherence_score: z.number().min(0).max(1).describe(
    'Semantic coherence 0-1: do all these reports describe the same root problem?',
  ),
  cluster_name: z.string().describe(
    '≤ 8-word slug name for this cluster (e.g. "Settings back-button double safe-area inset")',
  ),
  cluster_summary: z.string().describe(
    'What this cluster of reports is about, in 2 or 3 short, complete sentences',
  ),
  suggested_rule: z.string().describe(
    'A preventive rule a developer should follow: one or two short, complete sentences, about 30 words in all, each ending with a full stop (e.g. "Never add useSafeAreaInsets().top inside ScreenContainer — the container already pads the edge.")',
  ),
  severity: z.enum(['info', 'warn', 'critical']).describe(
    'Overall severity: info (cosmetic), warn (UX degradation), critical (blocker/data loss)',
  ),
})

/** A row of public.mistake_clusterer_unclustered() (migration 20261007142000). */
interface UnclusteredRow {
  report_id: string
  embedding: string
  project_id: string
  severity: string | null
}

/** Running centroid update: avg = avg + (new - avg) / n */
function updateCentroid(currentCentroid: number[], newVector: number[], newSize: number): number[] {
  return currentCentroid.map((v, i) => v + (newVector[i] - v) / newSize)
}

/** Parse a string like "[0.1,0.2,...]" into number[] */
function parseVector(raw: unknown): number[] {
  if (typeof raw === 'string') return JSON.parse(raw)
  if (Array.isArray(raw)) return raw as number[]
  throw new Error(`Cannot parse vector from ${typeof raw}`)
}

/** Compute cosine distance (1 - cosine similarity) between two equal-length vectors */
function cosineDistance(a: number[], b: number[]): number {
  let dot = 0, normA = 0, normB = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    normA += a[i] * a[i]
    normB += b[i] * b[i]
  }
  if (normA === 0 || normB === 0) return 1
  return 1 - dot / (Math.sqrt(normA) * Math.sqrt(normB))
}

Deno.serve(
  withSentry(async (req: Request) => {
    if (req.method !== 'POST') {
      return new Response('Method Not Allowed', { status: 405 })
    }

    const authErr = requireServiceRoleAuth(req)
    if (authErr) return authErr

    const db = getServiceClient()

    // ─── Step 1: Incremental clustering of new embeddings ───────────────────

    // Find unprocessed embeddings (not yet in report_cluster_membership).
    // A NOT EXISTS in SQL: passing a query builder to .not('report_id', 'in', …)
    // sent the filter `not.in.[object Object]` and failed every run.
    const { data: unprocessed, error: fetchErr } = await db
      .rpc('mistake_clusterer_unclustered', { p_limit: MAX_REPORTS_PER_RUN })

    if (fetchErr) {
      log.error('fetch error', { scope: 'mistake-clusterer', err: fetchErr.message })
      return new Response(JSON.stringify({ error: fetchErr.message }), { status: 500 })
    }

    let assigned = 0
    let created = 0

    const rows = (unprocessed ?? []) as UnclusteredRow[]
    for (const row of rows) {
      const reportId = row.report_id
      const projectId = row.project_id
      const severity = row.severity ?? 'warn'
      const embedding = parseVector(row.embedding)

      // Load existing candidate clusters for this project
      const { data: clusters } = await db
        .from('mistake_clusters')
        .select('id, centroid, cluster_size, severity_distribution')
        .eq('project_id', projectId)
        .neq('status', 'retired')
        .limit(500)

      let bestClusterId: string | null = null
      let bestDistance = Infinity

      for (const cluster of (clusters ?? [])) {
        const centroid = parseVector(cluster.centroid)
        const dist = cosineDistance(embedding, centroid)
        if (dist < bestDistance) {
          bestDistance = dist
          bestClusterId = cluster.id as string
        }
      }

      if (bestClusterId && bestDistance <= ASSIGN_DISTANCE) {
        // Assign to existing cluster
        const cluster = clusters!.find((c) => c.id === bestClusterId)!
        const newSize = (cluster.cluster_size as number) + 1
        const newCentroid = updateCentroid(
          parseVector(cluster.centroid),
          embedding,
          newSize,
        )
        const distribution = (cluster.severity_distribution as Record<string, number>) ?? {}
        distribution[severity] = (distribution[severity] ?? 0) + 1

        await Promise.all([
          db.from('mistake_clusters').update({
            centroid: JSON.stringify(newCentroid),
            cluster_size: newSize,
            severity_distribution: distribution,
            last_seen_at: new Date().toISOString(),
          }).eq('id', bestClusterId),
          db.from('report_cluster_membership').insert({
            report_id: reportId,
            cluster_id: bestClusterId,
            distance: bestDistance,
          }),
        ])
        assigned++
      } else {
        // Create new candidate cluster
        const { data: newCluster } = await db
          .from('mistake_clusters')
          .insert({
            project_id: projectId,
            centroid: JSON.stringify(embedding),
            cluster_size: 1,
            severity_distribution: { [severity]: 1 },
            status: 'candidate',
          })
          .select('id')
          .single()

        if (newCluster) {
          await db.from('report_cluster_membership').insert({
            report_id: reportId,
            cluster_id: newCluster.id,
            distance: 0,
          })
          created++
        }
      }
    }

    // ─── Step 2: Coherence judge (every 6h or when runCoherence=true) ────────

    const body = await req.json().catch(() => ({}))
    const runCoherence = body.runCoherence === true || isCoherenceWindow()

    let promoted = 0
    if (runCoherence) {
      // Find candidate clusters with size ≥ 3 that haven't been judged recently
      const { data: candidates } = await db
        .from('mistake_clusters')
        .select('id, project_id, cluster_size, severity_distribution, name')
        .eq('status', 'candidate')
        .gte('cluster_size', MIN_CLUSTER_SIZE)
        .limit(20)

      for (const cluster of (candidates ?? [])) {
        const clusterId = cluster.id as string
        const projectId = cluster.project_id as string

        // Get top-K reports for this cluster
        const { data: members } = await db
          .from('report_cluster_membership')
          .select('report_id, distance, reports!inner(title, description, category, severity)')
          .eq('cluster_id', clusterId)
          .is('reports.restricted_at', null)
          .order('distance', { ascending: true })
          .limit(JUDGE_TOP_K)

        if (!members?.length) continue

        const prompt = buildClusterPrompt(reportsForModel(members).map((m) => m.reports as ClusterReport))

        try {
          // The project's own keys first, then the platform keys through the
          // mistake-clusterer route (provider and model from kenji).
          const usageCtx = {
            functionName: 'mistake-clusterer',
            stage: 'cluster-coherence',
            projectId,
            primaryModel: MISTAKE_MODEL,
          }
          const record = <R,>(model: string, keySource: 'byok' | 'env', call: () => Promise<R>) => {
            const ctx = { ...usageCtx, keySource, model, startedAt: Date.now() }
            return call().then(
              (generation) => {
                void recordLlmUsage(db, ctx, { result: generation as never })
                return generation
              },
              (err: unknown) => {
                void recordLlmUsage(db, ctx, { error: err })
                throw err
              },
            )
          }
          let result: z.infer<typeof coherenceSchema>
          try {
            const routed = await withAnthropicOrOpenAi(
              db,
              projectId,
              (key) => record(key.model ?? MISTAKE_MODEL, key.source, () => claudeGenerateObject({
                apiKey: key.key,
                model: key.model ?? MISTAKE_MODEL,
                effort: MISTAKE_EFFORT,
                schema: coherenceSchema,
                prompt,
              })).then((g) => g.object as z.infer<typeof coherenceSchema>),
              (key) => {
                const openai = openAiProvider({
                  apiKey: key.key,
                  ...(key.baseUrl ? { baseURL: key.baseUrl } : {}),
                })
                return record(key.model ?? OPENAI_MINI, key.source, () => generateObject({
                  model: openai(key.model ?? OPENAI_MINI),
                  schema: coherenceSchema,
                  prompt,
                })).then((g) => g.object as z.infer<typeof coherenceSchema>)
              },
              { feature: 'mistake-clusterer', tier: 'fast' },
            )
            result = routed.result
          } catch (err) {
            // No key anywhere: the same expected state as before (skip the project).
            if (err instanceof LlmFailoverError && err.code === 'NO_KEYS_CONFIGURED') throw new NoProjectLlmKeyError()
            throw err
          }

          const summary = wholeSentences(result.cluster_summary, SUMMARY_MAX)
          const rule = wholeSentences(result.suggested_rule, RULE_MAX)

          // Update cluster with judge result
          const updatePayload: Record<string, unknown> = {
            judge_coherence_score: result.coherence_score,
            name: clipAtWord(result.cluster_name, NAME_MAX),
            ...(summary ? { summary } : {}),
            ...(rule ? { suggested_rule: rule } : {}),
          }

          // No whole sentence to keep: the cluster stays a candidate and the next
          // window asks again. Half a rule is worse for an agent than none.
          if (!rule) log.warn('no whole sentence in the suggested rule', { scope: 'mistake-clusterer', clusterId, projectId })

          if (rule && result.coherence_score >= COHERENCE_THRESHOLD) {
            updatePayload.status = 'promoted'
            // File the lesson. It waits for an owner or admin to approve it
            // (ADR 0089 §11): a model's coherence score never serves a lesson
            // to agents on its own.
            const sampleIds = (members ?? []).map((m) => m.report_id as string)
            await db.from('lessons').insert({
              project_id: projectId,
              cluster_id: clusterId,
              approved_at: null,
              approved_by: null,
              rule_text: rule,
              anti_pattern: null,
              summary_paragraph: summary || null,
              severity: result.severity,
              frequency: cluster.cluster_size,
              sample_report_ids: sampleIds,
            })
            promoted++
          }

          await db.from('mistake_clusters').update(updatePayload).eq('id', clusterId)
        } catch (err) {
          // No key at all (withAnthropicOrOpenAi's NO_KEYS_CONFIGURED): a batch
          // job skips the project. An expected state, not a failure: it paged as
          // MUSHI-MUSHI-SERVER-3K once per cluster per run (2026-10-31). Over
          // the monthly budget lands in the budget branch below.
          if (err instanceof NoProjectLlmKeyError) {
            log.warn('coherence judge skipped: no usable AI key (none set, or over the monthly budget)', {
              scope: 'mistake-clusterer',
              clusterId,
              projectId,
            })
            continue
          }
          // A spent or rate-limited provider account (Anthropic answers a
          // spent workspace with a 400 "API usage limits", Sentry 7816015462)
          // is an account state, not a fault: the next 6-hour window retries,
          // the AI health probe shows the key as degraded, and withLlmFailover
          // marks pooled keys quota_exhausted on the request paths.
          const errText = err instanceof Error ? err.message : String(err)
          if (isLlmBudgetExceeded(err) || isQuotaMessage(errText)) {
            log.warn('coherence judge skipped: the AI provider refused for quota or budget', {
              scope: 'mistake-clusterer',
              clusterId,
              projectId,
              err: errText.slice(0, 300),
            })
            continue
          }
          log.error('coherence judge failed', {
            scope: 'mistake-clusterer',
            clusterId,
            err: err instanceof Error ? err.message : String(err),
          })
        }
      }
    }

    return new Response(
      JSON.stringify({
        ok: true,
        processed: rows.length,
        assigned,
        created,
        promoted,
        coherenceRan: runCoherence,
      }),
      { headers: { 'content-type': 'application/json' } },
    )
  }),
)

/** True if current UTC hour is 0, 6, 12, or 18 — the 4 coherence windows */
function isCoherenceWindow() {
  const h = new Date().getUTCHours()
  return h % 6 === 0
}
