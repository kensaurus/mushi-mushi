/**
 * FILE: packages/server/supabase/functions/_shared/screen-pairwise-db.ts
 * PURPOSE: The side-by-side looks (ADR 0122 decision 7, release flag
 *          pairwise_screen_hold), asked by the ci-sync sweep. For each recent
 *          finished branch capture of an app with the flag on, the pages whose
 *          confirmed score fell past the hold line are shown to the judge with
 *          the base and head screenshots side by side, 3 times with the order
 *          swapped, and the votes are stored on the head page row
 *          (ux_surfaces.pairwise). The quality gate and the Mushi check read
 *          them through screen-pair-db.ts on their next evaluation.
 *
 *          Bounded: PAIRWISE_PAGES_PER_TICK pages a tick, captures from the
 *          last 48 hours, the newest finished capture of each fix or pull
 *          request head only. A look that could not be asked is stored as
 *          failed (the page reads Not checked; it is not asked again), so a
 *          broken key or a missing screenshot never loops on the AI budget.
 *
 *          Imported by ci-sync only: never by api (its upload size budget).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { releaseFlagOn } from './rollout.ts'
import { loadQualityPolicy } from './quality-gate-db.ts'
import { BRANCH_CAPTURE_KIND, screenPairOfRun, sidePageKey, splitSidePageKey, type RunRow } from './screen-pair-db.ts'
import { mayNeedPairwise, pairVerdict } from './screen-pair.ts'
import { baseFirst, pairwisePrompt, parsePairwiseAnswer, parsePairwiseRecord, PAIRWISE_ROUNDS, voteOf, type PairVote, type PairwiseRecord } from './screen-pairwise.ts'
import { scorecardShotPath, uploadShotNames } from './ux-scorecard-io.ts'
import { UX_CAPTURES_BUCKET } from './ux-runs.ts'
import { toPublicSupabaseUrl } from './public-url.ts'

const plog = log.child('screen-pairwise')

/** Pages compared a tick (PAIRWISE_ROUNDS judge calls each). */
export const PAIRWISE_PAGES_PER_TICK = 2
const RECENT_MS = 48 * 3600_000
const READ_URL_TTL_SEC = 3600
/** Captures whose scores are read in one query (at most 16 page rows each, 1,000 rows a read). */
const RUNS_PER_READ = 25
const SCORE_ROWS_MAX = 1000

/** One round: the two screenshots in the order shown (A, B). Answers the judge's text and its model. */
export type PairJudge = (input: { projectId: string; images: [string, string]; system: string; user: string }) => Promise<{ text: string; model: string }>

type SweepRun = RunRow & { project_id: string; current_progress: (RunRow['current_progress'] & { fix_attempt_id?: string | null; pr_check_id?: string | null }) | null }

/** Ask the side-by-side looks the recent captures of ring-0 apps still need. */
export async function pairwiseSweep(db: SupabaseClient, judge: PairJudge, now: Date, limitPages = PAIRWISE_PAGES_PER_TICK): Promise<{ runs: number; compared: number; failed: number }> {
  const { data, error } = await db
    .from('ux_runs')
    .select('id, project_id, status, started_at, current_progress')
    .eq('kind', 'scorecard')
    .eq('current_progress->>kind', BRANCH_CAPTURE_KIND)
    .eq('status', 'done')
    .gte('started_at', new Date(now.getTime() - RECENT_MS).toISOString())
    .order('started_at', { ascending: false })
    .limit(50)
  if (error) throw new Error(`pairwise: captures unreadable: ${error.message}`)
  const flags = new Map<string, boolean>()
  const seen = new Set<string>()
  const due: Array<{ run: SweepRun; line: { scoreDrop: number; floor: number } }> = []
  let runs = 0
  let compared = 0
  let failed = 0
  for (const run of (data ?? []) as SweepRun[]) {
    const cp = run.current_progress ?? {}
    const subject = cp.fix_attempt_id ? `fix ${cp.fix_attempt_id}` : cp.pr_check_id ? `pr ${cp.pr_check_id}` : null
    if (!subject || !cp.head_sha) continue
    // The newest capture of a head is the one the gate reads; older ones are never asked.
    const key = `${subject} ${cp.head_sha}`
    if (seen.has(key)) continue
    seen.add(key)
    if (!flags.has(run.project_id)) flags.set(run.project_id, await releaseFlagOn(db, run.project_id, 'pairwise_screen_hold', now.getTime()))
    if (!flags.get(run.project_id)) continue
    const policy = await loadQualityPolicy(db, run.project_id)
    if (policy) due.push({ run, line: { scoreDrop: policy.scoreDrop, floor: policy.screensFloor } })
  }
  // Most captures have no page that fell past the line: their scores say so, without loading their pages.
  let mayAsk = new Set<string>()
  for (const [i, { run, line }] of due.entries()) {
    if (compared + failed >= limitPages) break
    if (i % RUNS_PER_READ === 0) mayAsk = await runsPastTheLine(db, due.slice(i, i + RUNS_PER_READ))
    if (!mayAsk.has(run.id)) continue
    const pages = await screenPairOfRun(db, run.project_id, run)
    if (!pages) continue
    const wanted = pairVerdict(pages, { ...line, pairwise: true }).needsPairwise
    if (!wanted.length) continue
    runs++
    for (const path of wanted) {
      if (compared + failed >= limitPages) break
      const rec = await comparePage(db, judge, run, path, now)
      if (!rec) continue
      if (rec.failed) failed++
      else compared++
    }
  }
  return { runs, compared, failed }
}

/** The captures (of these) with a page whose confirmed score fell past its app's line and has no look yet. All of them when the scores cannot be read whole. */
async function runsPastTheLine(db: SupabaseClient, due: ReadonlyArray<{ run: SweepRun; line: { scoreDrop: number; floor: number } }>): Promise<Set<string>> {
  const all = new Set(due.map((d) => d.run.id))
  const { data, error } = await db.from('ux_surfaces').select('run_id, path, score, score_confirm, pairwise').in('run_id', [...all]).limit(SCORE_ROWS_MAX)
  if (error || !data || data.length >= SCORE_ROWS_MAX) return all
  const judged = new Map<string, number[]>()
  const heads: Array<{ runId: string; path: string }> = []
  for (const r of data as Array<{ run_id: string; path: string; score: number | null; score_confirm: number | null; pairwise?: unknown }>) {
    const k = splitSidePageKey(r.path)
    if (!k) continue
    judged.set(`${r.run_id} ${k.side} ${k.path}`, [r.score, r.score_confirm].filter((v): v is number => typeof v === 'number').map(Number))
    if (k.side === 'head' && !parsePairwiseRecord(r.pairwise)) heads.push({ runId: r.run_id, path: k.path })
  }
  const lineOf = new Map(due.map((d) => [d.run.id, d.line]))
  return new Set(heads.filter((h) => mayNeedPairwise(judged.get(`${h.runId} base ${h.path}`) ?? [], judged.get(`${h.runId} head ${h.path}`) ?? [], lineOf.get(h.runId) ?? {})).map((h) => h.runId))
}

/**
 * Ask one page's side-by-side look and store it. Null when a read failed
 * (nothing stored; the next tick asks again).
 * @internal Exported for tests.
 */
export async function comparePage(db: SupabaseClient, judge: PairJudge, run: Pick<SweepRun, 'id' | 'project_id'>, path: string, now: Date): Promise<PairwiseRecord | null> {
  const keys = { base: sidePageKey('base', path), head: sidePageKey('head', path) }
  const at = now.toISOString()
  const store = async (rec: PairwiseRecord): Promise<PairwiseRecord> => {
    const { error } = await db.from('ux_surfaces').update({ pairwise: rec }).eq('run_id', run.id).eq('path', keys.head)
    if (error) plog.warn('side-by-side look not stored', { projectId: run.project_id, runId: run.id, path, err: errorForLog(error) })
    return rec
  }
  const { data: rows, error } = await db.from('ux_surfaces').select('path, thumbs').eq('run_id', run.id).in('path', [keys.base, keys.head])
  if (error) return null
  const shotOf = (k: string) => uploadShotNames(((rows ?? []) as Array<{ path: string; thumbs: unknown }>).find((r) => r.path === k)?.thumbs)[0]
  const [baseShot, headShot] = [shotOf(keys.base), shotOf(keys.head)]
  const storage = [baseShot, headShot].map((n) => (n ? scorecardShotPath(run.project_id, run.id, n) : null))
  if (!storage[0] || !storage[1]) return store({ votes: [], model: null, at, failed: 'A screenshot of one side is missing.' })
  const { data: signed, error: signErr } = await db.storage.from(UX_CAPTURES_BUCKET).createSignedUrls([storage[0], storage[1]], READ_URL_TTL_SEC)
  if (signErr) return null
  const urls = (signed ?? []).map((s: { signedUrl?: string | null }) => (s.signedUrl ? toPublicSupabaseUrl(s.signedUrl) : null))
  if (!urls[0] || !urls[1]) return store({ votes: [], model: null, at, failed: 'A screenshot of one side could not be read.' })
  const { system, user } = pairwisePrompt(path, 'this app')
  const votes: PairVote[] = []
  let model: string | null = null
  for (let round = 0; round < PAIRWISE_ROUNDS; round++) {
    const images: [string, string] = baseFirst(round) ? [urls[0], urls[1]] : [urls[1], urls[0]]
    try {
      const answer = await judge({ projectId: run.project_id, images, system, user })
      model = answer.model
      const pick = parsePairwiseAnswer(answer.text)
      if (!pick) return store({ votes, model, at, failed: 'The judge gave no clear answer.' })
      votes.push(voteOf(round, pick))
    } catch (err) {
      plog.warn('side-by-side look failed', { projectId: run.project_id, path, err: errorForLog(err) })
      return store({ votes, model, at, failed: 'The judge could not be asked (AI key or budget).' })
    }
  }
  return store({ votes, model, at })
}

/** The judge with the page scorer's keys and models (the app's own key first), metered like a page score. */
export function liveJudge(db: SupabaseClient): PairJudge {
  return async ({ projectId, images, system, user }) => {
    const [{ withAnthropicOrOpenAi }, { claudeGenerateText }, { withLlmUsage }, { ANTHROPIC_SONNET_LATEST, OPENAI_TERRA }] = await Promise.all([
      import('./llm-failover.ts'),
      import('./claude-messages.ts'),
      import('./llm-usage.ts'),
      import('./models.ts'),
    ])
    const content = [
      { type: 'text' as const, text: user },
      { type: 'text' as const, text: 'Screenshot A:' },
      { type: 'image' as const, image: images[0] },
      { type: 'text' as const, text: 'Screenshot B:' },
      { type: 'image' as const, image: images[1] },
    ]
    const usage = (model: string, keySource: 'byok' | 'env') => ({ functionName: 'ci-sync', stage: 'ux-scorecard', projectId, model, keySource, promptVersion: 'pairwise-1' })
    const routed = await withAnthropicOrOpenAi(
      db,
      projectId,
      (key) =>
        withLlmUsage(db, usage(key.model ?? ANTHROPIC_SONNET_LATEST, key.source), () =>
          claudeGenerateText({ apiKey: key.key, model: key.model ?? ANTHROPIC_SONNET_LATEST, system, messages: [{ role: 'user', content } as never], maxTokens: 300, timeoutMs: 60_000 }),
        ).then((r) => r.text),
      async (key) => {
        const [{ openAiProvider }, { generateText }] = await Promise.all([import('./openai-compat.ts'), import('./ai-sdk.ts')])
        const openai = openAiProvider({ apiKey: key.key, ...(key.baseUrl ? { baseURL: key.baseUrl } : {}) })
        return withLlmUsage(db, usage(key.model ?? OPENAI_TERRA, key.source), () =>
          generateText({ model: openai(key.model ?? OPENAI_TERRA), system, messages: [{ role: 'user', content }] as never, maxTokens: 300 }),
        ).then((r) => r.text)
      },
      { feature: 'ux-scorecard', tier: 'standard' },
    )
    return { text: routed.result, model: routed.model ?? (routed.usedProvider === 'openai' ? OPENAI_TERRA : ANTHROPIC_SONNET_LATEST) }
  }
}
