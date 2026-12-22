/**
 * FILE: packages/server/supabase/functions/_shared/github-comment-ask-live.ts
 * PURPOSE: The database, GitHub and review follow-up wiring of a "/mushi change" comment
 *          (github-comment-ask.ts). Called by webhooks-github-indexer for issue_comment deliveries.
 *          Reads use the service role; permission reads and the reply use the App's installation token
 *          for the repository. The ask itself is created by admit_github_comment_ask, one transaction
 *          per repository, so a redelivery cannot start a second run and cannot pass the hourly limit.
 */

import { getServiceClient } from './db.ts'
import { mintInstallationToken } from './github.ts'
import { commentOnPullRequest } from './github-pr.ts'
import { fetchWithTimeout } from './http.ts'
import { log as rootLog } from './logger.ts'
import { readPullLive } from './work-asks.ts'
import { releaseFlagOn } from './rollout.ts'
import { resolveChosenCursorKey } from './cursor-payer-db.ts'
import { INTEGRATIONS, legacyFingerprintOf, legacyKeyFingerprint, startWithOf } from './cursor-payer.ts'
import { resolveVaultRef } from './cursor-keys.ts'
import {
  handleCommentAsk,
  type CommentAskDeps,
  type CommentAskOutcome,
  type CommentFix,
  type IssueCommentPayload,
  type StoredComment,
} from './github-comment-ask.ts'

type Db = ReturnType<typeof getServiceClient>
const log = rootLog.child('github-comment-ask')
const GITHUB_TIMEOUT_MS = 8_000
const FIX_COLUMNS = 'id, project_id, report_id, pr_url, pr_number, pr_state, merged_at, external_agent_ref, repo_id, combined_into'

function edgeEnv(name: string): string | undefined {
  const deno = (globalThis as { Deno?: { env?: { get?: (key: string) => string | undefined } } }).Deno
  return deno?.env?.get?.(name)
}

function liveDeps(db: Db, installationId: number): CommentAskDeps {
  let token: Promise<string> | null = null
  const installationToken = () => (token ??= mintInstallationToken(installationId))
  const headers = async () => ({
    Authorization: `Bearer ${await installationToken()}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  })

  return {
    async fixesFor(repoFullName, inst, prUrl) {
      const { data, error } = await db
        .from('project_repos')
        .select('project_id')
        .ilike('repo_url', `https://github.com/${repoFullName}`)
        .eq('github_app_installation_id', inst)
      if (error) throw new Error(`project_repos read failed: ${error.message}`)
      const projectIds = [...new Set(((data ?? []) as Array<{ project_id: string | null }>).map((r) => r.project_id).filter((id): id is string => !!id))]
      if (projectIds.length === 0) return []
      const { data: rows, error: fixErr } = await db
        .from('fix_attempts')
        .select(FIX_COLUMNS)
        .in('project_id', projectIds)
        .eq('pr_url', prUrl)
        .eq('agent', 'cursor_cloud')
      if (fixErr) throw new Error(`fix read failed: ${fixErr.message}`)
      const open = ((rows ?? []) as Array<Omit<CommentFix, 'reportIds'> & { combined_into?: string | null }>).filter(
        (f) => !!f.report_id && (f.pr_state === 'open' || f.pr_state === 'draft') && !f.merged_at,
      )
      const ids = new Set(open.map((f) => f.id))
      // A combined fix's child points at its lead. The lead is the pull request. Two leads is ambiguous.
      const leads = open.filter((f) => !f.combined_into || !ids.has(f.combined_into))
      const out: CommentFix[] = []
      for (const fix of leads) {
        const { data: kids, error: kidsErr } = await db.from('fix_attempts').select('report_id').eq('combined_into', fix.id)
        if (kidsErr) throw new Error(`fix read failed: ${kidsErr.message}`)
        const kidIds = ((kids ?? []) as Array<{ report_id: string | null }>).map((k) => k.report_id)
        const reportIds = [...new Set([fix.report_id, ...kidIds].filter((x): x is string => !!x))]
        out.push({ ...fix, report_id: fix.report_id, reportIds })
      }
      return out
    },

    async prior(deliveryId, commentId) {
      const [byDelivery, byComment] = await Promise.all([
        db.from('github_comment_asks').select('outcome, ask_id').eq('delivery_id', deliveryId).maybeSingle(),
        db.from('github_comment_asks').select('outcome, ask_id').eq('comment_id', commentId).maybeSingle(),
      ])
      if (byDelivery.error) throw new Error(`comment read failed: ${byDelivery.error.message}`)
      if (byComment.error) throw new Error(`comment read failed: ${byComment.error.message}`)
      const rows = [byDelivery.data, byComment.data].filter((r): r is { outcome: string; ask_id: string | null } => !!r)
      const row = rows.find((r) => r.ask_id) ?? rows[0]
      if (!row) return null
      return { outcome: row.outcome as StoredComment['outcome'], askId: row.ask_id }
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
      if (!error) return 'inserted'
      if (error.code === '23505') return 'conflict'
      throw new Error(`comment claim failed: ${error.message}`)
    },

    async settle(deliveryId, outcome, reason, askId) {
      // The admission RPC already wrote queued + ask_id. A later failure must not
      // clear that row: the hourly limit counts queued admissions.
      const { error } = await db.rpc('settle_github_comment_ask', {
        p_delivery_id: deliveryId,
        p_outcome: outcome,
        p_reason: reason ? reason.slice(0, 1000) : null,
        p_ask_id: askId,
      })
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

    async payerFor(projectId, fix, repoFullName) {
      const startWith = startWithOf(fix.external_agent_ref)
      if (!startWith) return { ok: false }
      try {
        const { data, error } = await db.from('project_settings').select('cursor_default_model, cursor_api_key_ref').eq('project_id', projectId).maybeSingle()
        if (error) return { ok: false }
        const settings = data as { cursor_default_model?: string | null; cursor_api_key_ref?: string | null } | null
        const model = settings?.cursor_default_model ?? null
        let stored: string | null = null
        if (startWith === INTEGRATIONS) {
          stored = legacyFingerprintOf(fix.external_agent_ref)
          if (!stored) return { ok: false }
          const secret = await resolveVaultRef(db as never, settings?.cursor_api_key_ref ?? null)
          if (!secret) return { ok: false }
          if ((await legacyKeyFingerprint(secret)) !== stored) return { ok: false }
        }
        const chosen = await resolveChosenCursorKey(db as never, projectId, startWith, { repoUrl: `https://github.com/${repoFullName}`, model, viewerId: null })
        if (!chosen.ok) return { ok: false }
        if (startWith === INTEGRATIONS) {
          if (chosen.key.source !== 'legacy') return { ok: false }
          return { ok: true, payer: { keyId: null, kind: 'legacy', legacyKeySha256: stored } }
        }
        if (!chosen.key.keyId || chosen.key.keyId !== startWith) return { ok: false }
        return { ok: true, payer: { keyId: chosen.key.keyId, kind: 'pool' } }
      } catch {
        return { ok: false }
      }
    },

    async readPull(fix) {
      const live = await readPullLive(db as never, fix as never)
      return live ? { open: live.open, headSha: live.headSha, headRepoId: live.headRepoId, baseRepoId: live.baseRepoId, mergeable: live.mergeable } : null
    },

    async admitCommentAsk(input) {
      const { data, error } = await db.rpc('admit_github_comment_ask', {
        p_delivery_id: input.deliveryId,
        p_comment_id: input.commentId,
        p_project_id: input.projectId,
        p_repo: input.repoFullName,
        p_pr_url: input.prUrl,
        p_login: input.login,
        p_github_user_id: input.userId,
        p_fix_id: input.fix.id,
        p_report_ids: input.reportIds,
        p_body: input.body,
        p_head_sha: input.headSha,
        p_key_id: input.payer.keyId,
        p_key_kind: input.payer.kind,
        p_legacy_key_sha256: input.payer.kind === 'legacy' ? input.payer.legacyKeySha256 ?? null : null,
      })
      if (error) {
        log.warn('comment ask not stored', { fixId: input.fix.id, err: error.message })
        return { status: 'failed' }
      }
      const status = (data as { status?: unknown } | null)?.status
      const askId = (data as { ask_id?: unknown } | null)?.ask_id
      if (status === 'queued' && typeof askId === 'string') return { status: 'queued', askId }
      if (status === 'duplicate') return { status: 'duplicate', askId: typeof askId === 'string' ? askId : null }
      if (status === 'limited' || status === 'busy' || status === 'failed') return { status }
      log.warn('comment ask not stored', { fixId: input.fix.id, err: 'no id' })
      return { status: 'failed' }
    },

    async kick() {
      const url = edgeEnv('SUPABASE_URL')
      const key = edgeEnv('SUPABASE_SERVICE_ROLE_KEY')
      if (!url || !key) return
      try {
        const res = await fetch(`${url}/functions/v1/review-followup`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ asksOnly: true }),
          signal: AbortSignal.timeout(2_000),
        })
        if (!res.ok) log.warn('comment ask worker not started', { status: res.status })
      } catch {
        // The next scheduled tick starts it. The error text can carry the function address; the status does not.
        log.warn('comment ask worker not started', { status: 'fetch failed' })
      }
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
