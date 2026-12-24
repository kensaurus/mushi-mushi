// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/api/routes/cursor-payers.ts
 * PURPOSE: What a fix dialog needs for "Who pays" (#1417), in one read when it
 *          opens. A console session only. Served by api-repo since 2026-12-24 (api-loop's upload budget).
 *
 *   GET /v1/admin/projects/:id/cursor-payers?agent=project|cursor_cloud&targetRepoId=
 *
 *   cursor    does this fix run on Cursor? false = nothing to choose.
 *   accounts  the saved accounts that can pay for it: id, label, % left. Nothing else.
 *             The app's Integrations key is one of them, id "integrations".
 *   auto      can "Mushi picks" start it? (the dispatch's own pick)
 *   note      one sentence when there is no account to choose, else null.
 *   model     the model the fix runs, and `modelBy` who decides it (writerModelAhead). With `mushi`
 *             it is drawn when the fix starts, so `model` is what the last fix ran.
 *
 * The repo and the model are the ones fix-worker will use, so an account
 * offered here is one the dispatch accepts (cursor-payer-db.ts checks both).
 */

import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { resolveRequestedAgent } from '../../_shared/fix-agent-choice.ts'
import { cursorKeyForNewWork } from '../../_shared/cursor-keys.ts'
import { hasIntegrationsKey, listCursorPayers } from '../../_shared/cursor-payer-db.ts'
import { writerModelAhead } from '../../_shared/model-router-db.ts'
import { INTEGRATIONS, INTEGRATIONS_LABEL } from '../../_shared/cursor-payer.ts'
import { callerCanAccessProject, dbError } from '../shared.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function registerCursorPayerRoutes(app: Hono<{ Variables: Variables }>, deps: { getServiceClient: typeof getServiceClient } = { getServiceClient }): void {
  app.get('/v1/admin/projects/:id/cursor-payers', jwtAuth, async (c) => {
    const projectId = c.req.param('id') ?? ''
    const targetRepoId = c.req.query('targetRepoId') ?? ''
    if (!UUID_RE.test(projectId) || (targetRepoId && !UUID_RE.test(targetRepoId))) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'The app or repository id is not valid.' } }, 400)
    const db = deps.getServiceClient()
    const userId = c.get('userId') as string
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'PROJECT_NOT_FOUND', message: 'Project not found' } }, 404)
    const [settings, repos] = await Promise.all([
      db.from('project_settings').select('autofix_agent, cursor_default_model, github_repo_url, codebase_repo_url').eq('project_id', projectId).maybeSingle(),
      db.from('project_repos').select('id, repo_url, is_primary').eq('project_id', projectId),
    ])
    if (settings.error) return dbError(c, settings.error)
    if (repos.error) return dbError(c, repos.error)
    const s = (settings.data ?? {}) as Record<string, string | null>
    const agent = resolveRequestedAgent(c.req.query('agent') === 'cursor_cloud' ? 'cursor_cloud' : null, s.autofix_agent)
    if (agent !== 'cursor_cloud') return c.json({ ok: true, data: { cursor: false, accounts: [], auto: true, note: null } })
    const linked = (repos.data ?? []) as Array<{ id: string; repo_url: string; is_primary: boolean }>
    const repoUrl = linked.find((r) => r.id === targetRepoId)?.repo_url ?? linked.find((r) => r.is_primary)?.repo_url ?? s.github_repo_url ?? s.codebase_repo_url ?? null
    const model = s.cursor_default_model?.trim() || null
    let all
    let pick
    let integrations
    try {
      integrations = await hasIntegrationsKey(db, projectId)
      all = await listCursorPayers(db, projectId, { repoUrl, model, viewerId: userId })
      pick = await cursorKeyForNewWork(db, projectId, { repoUrl, model, purpose: 'probe' })
    } catch {
      return c.json({ ok: false, error: { code: 'DB_ERROR', message: 'Mushi Mushi could not read the Cursor accounts. Try again.' } }, 503)
    }
    // Only a sentence of the dialog: without it the person can still start the fix, and no model is named.
    const ahead = await writerModelAhead(db, projectId, model).catch(() => ({ model: null, modelBy: undefined }))
    const accounts = [
      ...(integrations ? [{ id: INTEGRATIONS, label: INTEGRATIONS_LABEL, remaining: null }] : []),
      ...all.filter((a) => !a.problem).map((a) => ({ id: a.id, label: a.label, remaining: a.remaining })),
    ]
    const note = accounts.length ? null
      : pick?.source === 'env' ? "This server's Cursor key pays. There is no other account to choose."
      : all.length ? `No Cursor account can pay for this fix. ${all.map((a) => `${a.label}: ${a.problem}`).join(' ')}`
      : 'No Cursor account is saved for this app.'
    // Who "Mushi picks" would bill now (user-walk 2026-12-07): the same pick the worker makes, by its listed name.
    const pickId = pick?.keyId ?? (pick?.source === 'legacy' ? INTEGRATIONS : null)
    const picked = pickId ? accounts.find((a) => a.id === pickId) ?? null : null
    return c.json({ ok: true, data: { cursor: true, accounts, auto: !!pick, note, pick: picked, model: ahead.model, modelBy: ahead.modelBy } })
  })
}
