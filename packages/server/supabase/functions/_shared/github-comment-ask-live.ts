/**
 * FILE: packages/server/supabase/functions/_shared/github-comment-ask-live.ts
 * PURPOSE: The database, GitHub and review follow-up wiring of the "@cursor" comment ask (github-comment-ask.ts).
 *          Called by webhooks-github-indexer for issue_comment deliveries. Reads use the service role; permission
 *          reads and the reply use the App's installation token for the repository.
 */

import { getServiceClient } from './db.ts'
import { mintInstallationToken } from './github.ts'
import { commentOnPullRequest } from './github-pr.ts'
import { fetchWithTimeout } from './http.ts'
import { log as rootLog } from './logger.ts'
import { readPullLive } from './work-asks.ts'
import { releaseFlagOn } from './rollout.ts'
import { resolveChosenCursorKey } from './cursor-payer-db.ts'
import { startWithOf } from './cursor-payer.ts'
import { handleCommentAsk, type CommentAskDeps, type CommentAskOutcome, type CommentFix, type IssueCommentPayload } from './github-comment-ask.ts'

type Db = ReturnType<typeof getServiceClient>
const log = rootLog.child('github-comment-ask')
const GITHUB_TIMEOUT_MS = 8_000
const FIX_COLUMNS = 'id, project_id, report_id, pr_url, pr_number, pr_state, merged_at, external_agent_ref, repo_id'

function liveDeps(db: Db, installationId: number): CommentAskDeps {
  let token: Promise<string> | null = null
  const installationToken = () => (token ??= mintInstallationToken(installationId))
  const headers = async () => ({
    Authorization: `Bearer ${await installationToken()}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  })

  return {
    async projectFor(repoFullName, inst) {
      const { data, error } = await db
        .from('project_repos')
        .select('project_id')
        .ilike('repo_url', `https://github.com/${repoFullName}`)
        .eq('github_app_installation_id', inst)
        .limit(1)
        .maybeSingle()
      if (error) throw new Error(`project_repos read failed: ${error.message}`)
      return (data as { project_id: string | null } | null)?.project_id ?? null
    },

    async fixFor(projectId, prUrl) {
      const { data, error } = await db
        .from('fix_attempts')
        .select(FIX_COLUMNS)
        .eq('project_id', projectId)
        .eq('pr_url', prUrl)
        .eq('agent', 'cursor_cloud')
        .maybeSingle()
      if (error) throw new Error(`fix read failed: ${error.message}`)
      const fix = data as (Omit<CommentFix, 'reportIds'> & { report_id: string | null }) | null
      if (!fix || !fix.report_id || (fix.pr_state !== 'open' && fix.pr_state !== 'draft') || fix.merged_at) return null
      const { data: kids, error: kidsErr } = await db.from('fix_attempts').select('report_id').eq('combined_into', fix.id)
      if (kidsErr) throw new Error(`fix read failed: ${kidsErr.message}`)
      const reportIds = [...new Set([fix.report_id, ...((kids ?? []) as Array<{ report_id: string | null }>).map((k) => k.report_id).filter((x): x is string => !!x)])]
      return { ...fix, reportIds }
    },

    async claim(row) {
      const { error } = await db.from('github_comment_asks').insert({
        delivery_id: row.deliveryId,
        comment_id: row.commentId,
        project_id: row.projectId,
        repo: row.repoFullName,
        pr_url: row.prUrl,
        commenter_login: row.login,
        commenter_id: row.userId,
        outcome: 'received',
      })
      if (!error) return true
      if (error.code === '23505') return false
      throw new Error(`comment claim failed: ${error.message}`)
    },

    async settle(deliveryId, outcome, reason, askId) {
      const { error } = await db
        .from('github_comment_asks')
        .update({ outcome, reason: reason ? reason.slice(0, 1000) : null, ask_id: askId, updated_at: new Date().toISOString() })
        .eq('delivery_id', deliveryId)
      if (error) log.warn('comment ask outcome not saved', { deliveryId, err: error.message })
    },

    async collaboratorRole(owner, repo, login) {
      try {
        const res = await fetchWithTimeout(
          `https://api.github.com/repos/${owner}/${repo}/collaborators/${encodeURIComponent(login)}/permission`,
          { headers: await headers() },
          GITHUB_TIMEOUT_MS,
        )
        if (res.status === 404) return 'none'
        if (!res.ok) return 'failed'
        const j = (await res.json()) as { permission?: unknown; role_name?: unknown }
        const role = typeof j.role_name === 'string' && j.role_name ? j.role_name : j.permission
        return typeof role === 'string' && role ? role : 'failed'
      } catch {
        return 'failed'
      }
    },

    async orgAdmin(org, login) {
      try {
        const res = await fetchWithTimeout(`https://api.github.com/orgs/${org}/memberships/${encodeURIComponent(login)}`, { headers: await headers() }, GITHUB_TIMEOUT_MS)
        if (res.status === 404) return false
        if (!res.ok) return 'failed'
        const j = (await res.json()) as { role?: unknown; state?: unknown }
        return j.role === 'admin' && j.state === 'active'
      } catch {
        return 'failed'
      }
    },

    flagOn: (projectId) => releaseFlagOn(db as never, projectId, 'ask_continues_pr').catch(() => false),

    async recentAsks(repoFullName, sinceIso) {
      const { count, error } = await db
        .from('github_comment_asks')
        .select('id', { count: 'exact', head: true })
        .eq('repo', repoFullName)
        .eq('outcome', 'queued')
        .gte('created_at', sinceIso)
      return error ? null : (count ?? 0)
    },

    async payerFor(projectId, fix, repoFullName) {
      const startWith = startWithOf(fix.external_agent_ref)
      if (!startWith) return { ok: false }
      try {
        const { data } = await db.from('project_settings').select('cursor_default_model').eq('project_id', projectId).maybeSingle()
        const model = (data as { cursor_default_model?: string | null } | null)?.cursor_default_model ?? null
        const chosen = await resolveChosenCursorKey(db as never, projectId, startWith, { repoUrl: `https://github.com/${repoFullName}`, model, viewerId: null })
        if (!chosen.ok) return { ok: false }
        return chosen.key.source === 'legacy' ? { ok: true, payer: { keyId: null, kind: 'legacy' } } : { ok: true, payer: { keyId: chosen.key.keyId, kind: 'pool' } }
      } catch {
        return { ok: false }
      }
    },

    async readPull(fix) {
      return (await readPullLive(db as never, fix as never)) ?? null
    },

    async createAsk(input) {
      const { data, error } = await db.rpc('create_fix_change_request', {
        p_project_id: input.projectId,
        p_fix_id: input.fix.id,
        p_report_ids: input.reportIds,
        p_pr_url: input.prUrl,
        p_body: input.body,
        p_asked_by: null,
        p_runner: 'cursor_cloud',
        p_head_sha: input.headSha,
        p_lane_id: null,
        p_key_id: input.payer.keyId,
        p_key_kind: input.payer.kind,
        p_source: 'github_comment',
        p_requested_by_login: input.requestedBy.login,
        p_requested_by_github_id: input.requestedBy.userId,
        p_comment_id: input.requestedBy.commentId,
      })
      if (error?.code === '23505') return { ok: false, duplicate: true }
      if (error || typeof data !== 'string') {
        log.warn('comment ask not stored', { fixId: input.fix.id, err: error?.message ?? 'no id' })
        return { ok: false, duplicate: false }
      }
      return { ok: true, askId: data }
    },

    async kick() {
      const url = Deno.env.get('SUPABASE_URL')
      const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
      if (!url || !key) return
      await fetch(`${url}/functions/v1/review-followup`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ asksOnly: true }),
        signal: AbortSignal.timeout(2_000),
      }).catch(() => {
        /* The next tick starts it. */
      })
    },

    async reply(owner, repo, prNumber, body) {
      try {
        await commentOnPullRequest(await installationToken(), { owner, repo }, prNumber, body)
      } catch (err) {
        log.warn('comment ask reply not posted', { err: err instanceof Error ? err.message : String(err) })
      }
    },
  }
}

/** One issue_comment delivery. Throws only after recording the failure, so GitHub shows the delivery as failed. */
export async function handleIssueCommentDelivery(payload: IssueCommentPayload, deliveryId: string): Promise<CommentAskOutcome> {
  const installationId = payload.installation?.id
  if (!installationId) return { outcome: 'ignored', reason: 'the delivery has no installation' }
  const db = getServiceClient()
  const deps = liveDeps(db, installationId)
  try {
    return await handleCommentAsk(payload, deliveryId, deps)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    log.error('comment ask failed', { deliveryId, err: message })
    await deps.settle(deliveryId, 'failed', message, null).catch(() => undefined)
    throw err
  }
}
