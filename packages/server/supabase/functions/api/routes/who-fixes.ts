// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/api/routes/who-fixes.ts
 * PURPOSE: The console's "Who fixes your bugs, and who pays" view (/credits),
 *          served by `api-loop` (`api` forwards the path; edge size limit).
 *
 *   GET /v1/admin/who-fixes   ?projectId= one app, or every app the caller can open
 *
 * Per app: its fix setting, whether a repo is connected, which cloud agent a
 * fix starts, its Cursor keys in the order a cloud fix tries them with the
 * one that fixes (and pays), the key whose spend-down starts fixes on its
 * own, the key review follow-ups use, and who pays for Mushi Mushi's own
 * fixer. Plus every Cursor key those apps can use, with its state.
 *
 * The fixing key is the dispatch's own pick (cursor-keys.ts
 * cursorKeyForNewWork). When that pick is the app's Integrations key, Cursor
 * is asked about it, and on a refusal the pick is made again without it,
 * which is what a fix does. That final key is then checked with Cursor too.
 * Other keys show their last test. Answers are kept 15 minutes
 * (cursor-key-check.ts). No key, and no account name, leaves the server;
 * someone else's universal key shows no label (ADR 0031).
 *
 * Local workers (`mushi work --daemon`) come from GET /v1/admin/work/lanes,
 * which the console already reads; the console puts the two together.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { log } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { dbError, enumerateAccessibleProjectIds, memberTeams, userCanAccessProject } from '../shared.ts'
import { resolveLlmKeys, resolveLlmKeySources } from '../../_shared/byok.ts'
import { cursorKeyForNewWork, type CursorKeyPick } from '../../_shared/cursor-keys.ts'
import { canReach, loadCursorReach } from '../../_shared/cursor-repo-reach.ts'
import { checkCursorKey, checkCursorKeyRef, type CursorKeyAnswer } from '../../_shared/cursor-key-check.ts'
import { keyOwnerFilter, keyOwnerForProject, ownerUserColumnReady, rowScope, withOwnerUserColumn } from '../../_shared/byok-scope.ts'
import { effectiveAutofixMode, type AutofixMode } from '../../_shared/autofix-mode.ts'
import { fixerRunsOnRequest } from '../../_shared/fix-availability.ts'
import { keyProjects } from '../../_shared/spend-down-db.ts'
import { spendDownWindow, type SpendDownKey } from '../../_shared/spend-down.ts'
import {
  aiPayer,
  cursorSteps,
  integrationsAccountId,
  integrationsKeyState,
  poolKeyState,
  SERVER_ACCOUNT_ID,
  type AccountStateView,
  type AiPayer,
  type CursorKeyRow,
  type CursorStep,
} from '../../_shared/who-fixes.ts'

type Ctx = Context<{ Variables: Variables }>
type Db = ReturnType<typeof getServiceClient>

const wlog = log.child('who-fixes')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const KEY_COLUMNS =
  'id, label, key_hint, provider_slug, project_id, organization_id, status, test_status, last_tested_at, exhausted_until, cooldown_until, credits_expire_at, spend_down_enabled, spend_down_model, spend_down_daily_limit, spend_down_window_days'

type KeyRow = CursorKeyRow & SpendDownKey

interface Account extends AccountStateView {
  id: string
  kind: 'app' | 'shared' | 'universal' | 'integrations' | 'server'
  /** The key's label; null for someone else's universal key and for Integrations keys. */
  label: string | null
  keyHint: string | null
  /** The app an app key or Integrations key belongs to. */
  appName: string | null
  /** A universal key: the caller owns it. */
  mine?: boolean
  /** Spend-down is starting fixes on this key now (its window is open). */
  spendDown: boolean
}

interface AppView {
  projectId: string
  name: string
  mode: AutofixMode
  hasRepo: boolean
  /** A person's Fix it starts a fix now without a Cursor key (fix-availability.ts; Home uses the same rule). */
  fixerOnRequest: boolean
  /** What a cloud fix runs (project_settings.autofix_agent). */
  cloudAgent: 'cursor_cloud' | 'claude_code' | 'github_cloud_agent' | 'other'
  cursor: CursorStep[]
  /** The Cursor key a cloud fix uses now: the step with `fixes`. Null when the app has no Cursor key. */
  cursorFixer: string | null
  /** The key whose spend-down starts Cursor fixes for this app on its own, if one does now. */
  spendDownBy: string | null
  /** Review follow-ups (ADR 0032), set per organization; null when they could not be read. */
  followups: { on: boolean; accountId: string | null } | null
  /** Who pays when Mushi Mushi's own fixer writes the fix. */
  ai: { payer: AiPayer; provider: 'anthropic' | 'openai' | null } | null
}

const CLOUD_AGENTS = new Set(['cursor_cloud', 'claude_code', 'github_cloud_agent'])

async function scopedIds(c: Ctx, db: Db, userId: string, requested: string | undefined): Promise<{ ids: string[] } | { denied: Response }> {
  if (requested) {
    if (!UUID_RE.test(requested)) return { denied: c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'projectId is not a uuid.' } }, 400) }
    const access = await userCanAccessProject(db, userId, requested)
    if (!access.allowed) return { denied: c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404) }
    return { ids: [requested] }
  }
  return { ids: await enumerateAccessibleProjectIds(c, db, userId) }
}

async function readSettings(db: Db, ids: string[]) {
  const base = 'project_id, autofix_enabled, autofix_agent, cursor_api_key_ref, github_repo_url'
  const withMode = await db.from('project_settings').select(`${base}, autofix_mode`).in('project_id', ids)
  const err = withMode.error as { code?: string; message: string } | null
  // Before migration 20261130181500 the dial falls back to autofix_enabled.
  if (err && (err.code === '42703' || err.code === 'PGRST204' || /autofix_mode/.test(err.message))) {
    return db.from('project_settings').select(base).in('project_id', ids)
  }
  return withMode
}

export function registerWhoFixesRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/who-fixes', jwtAuth, async (c: Ctx) => {
    const userId = c.get('userId') as string
    const db = getServiceClient()
    const scope = await scopedIds(c, db, userId, c.req.query('projectId'))
    if ('denied' in scope) return scope.denied
    const now = new Date()
    if (scope.ids.length === 0) return c.json({ ok: true, data: { generatedAt: now.toISOString(), accounts: [], apps: [] } })
    const ids = scope.ids

    const [projectsRes, settingsRes, reposRes] = await Promise.all([
      db.from('projects').select('id, name, organization_id').in('id', ids),
      readSettings(db, ids),
      db.from('project_repos').select('project_id, repo_url, is_primary').in('project_id', ids),
    ])
    for (const r of [projectsRes, settingsRes, reposRes]) if (r.error) return dbError(c, r.error)
    // Fix accounts are a team's (its keys, owners' keys, review follow-ups): only apps of teams the
    // caller is on (review r5). Someone given one app of another team sees nothing of its team here.
    const teams = await memberTeams(db, userId)
    const readable = (projectsRes.data ?? []) as Array<{ id: string; name: string; organization_id: string | null }>
    const projects = readable.filter((p) => !p.organization_id || teams.has(p.organization_id))
    // Apps the caller can open but whose team they are not on: counted, so an empty list never reads
    // "No app yet" beside the app they have open (Screens check 2026-12-11, r8: /credits).
    const hidden = readable.length - projects.length
    const settings = new Map(((settingsRes.data ?? []) as Array<Record<string, unknown>>).map((s) => [String(s.project_id), s]))
    const repoOf = new Map<string, string>()
    for (const r of (reposRes.data ?? []) as Array<{ project_id: string; repo_url: string | null; is_primary: boolean | null }>) {
      if (r.repo_url && (r.is_primary || !repoOf.has(r.project_id))) repoOf.set(r.project_id, r.repo_url)
    }
    for (const p of projects) {
      const url = settings.get(p.id)?.github_repo_url
      if (!repoOf.has(p.id) && typeof url === 'string' && url.trim()) repoOf.set(p.id, url.trim())
    }

    // Every Cursor key these apps may use: their own, their organizations'
    // shared ones and their owners' universal ones (ADR 0023, 0031).
    const columnReady = await ownerUserColumnReady(db)
    const keyRows = new Map<string, KeyRow>()
    try {
      await Promise.all(
        projects.map(async (p) => {
          const owner = await keyOwnerForProject(db, p)
          const { data, error } = await db
            .from('byok_keys')
            .select(withOwnerUserColumn(KEY_COLUMNS, columnReady))
            .eq('provider_slug', 'cursor')
            .or(keyOwnerFilter(owner))
          if (error) throw new Error(error.message)
          for (const row of (data ?? []) as unknown as KeyRow[]) keyRows.set(row.id, row)
        }),
      )
    } catch (err) {
      return dbError(c, { message: err instanceof Error ? err.message : String(err) })
    }
    const usedUp = new Set([...keyRows.values()].filter((k) => k.exhausted_until && Date.parse(k.exhausted_until) > now.getTime()).map((k) => k.id))
    const reach = keyRows.size > 0 ? await loadCursorReach(db).catch(() => new Map()) : new Map()

    // Review follow-ups are an organization's setting (ADR 0032).
    const orgIds = [...new Set(projects.map((p) => p.organization_id).filter((o): o is string => !!o))]
    const followupsByOrg = new Map<string, { on: boolean; keyId: string | null }>()
    let followupsRead = true
    if (orgIds.length > 0) {
      const { data, error } = await db.from('organizations').select('id, review_followup_enabled, review_followup_key_id').in('id', orgIds)
      if (error) followupsRead = false
      for (const o of (data ?? []) as Array<{ id: string; review_followup_enabled: boolean | null; review_followup_key_id: string | null }>) {
        followupsByOrg.set(o.id, { on: o.review_followup_enabled === true, keyId: o.review_followup_key_id })
      }
    }

    // Spend-down: the apps each key with an open window starts fixes for (the worker's own read).
    const spendDownBy = new Map<string, string>()
    const spending = new Set<string>()
    for (const k of keyRows.values()) {
      if (spendDownWindow({ ...k, spend_down_enabled: k.spend_down_enabled === true }, now).state !== 'active') continue
      spending.add(k.id)
      try {
        const served = await keyProjects(db, k)
        for (const id of served.ids) if (!spendDownBy.has(id)) spendDownBy.set(id, k.id)
      } catch (err) {
        wlog.warn('spend-down apps unreadable', { keyId: k.id, err: errorForLog(err) })
      }
    }

    const live = new Map<string, CursorKeyAnswer>()
    const integrations = new Map<string, CursorKeyAnswer>()
    const apps: AppView[] = await Promise.all(
      projects.map(async (p): Promise<AppView> => {
        const s = settings.get(p.id) ?? {}
        const repoUrl = repoOf.get(p.id) ?? null
        const ref = typeof s.cursor_api_key_ref === 'string' && s.cursor_api_key_ref.trim() ? s.cursor_api_key_ref : null
        const integrationsAnswer = ref ? await checkCursorKeyRef(db, ref).catch((): CursorKeyAnswer => 'unknown') : null
        if (integrationsAnswer) integrations.set(p.id, integrationsAnswer)

        // The dispatch's own pick; a refused Integrations key falls through, as a fix does.
        const pickOpts = { repoUrl, purpose: 'probe' as const }
        let pick: CursorKeyPick | null = await cursorKeyForNewWork(db, p.id, pickOpts).catch(() => null)
        if (pick?.source === 'legacy' && (integrationsAnswer === 'refused' || integrationsAnswer === 'empty')) {
          pick = await cursorKeyForNewWork(db, p.id, { ...pickOpts, skipLegacy: true }).catch(() => null)
        }
        if (pick?.source === 'pool' && pick.keyId && !live.has(pick.keyId)) live.set(pick.keyId, await checkCursorKey(pick.keyId, pick.key))
        if (pick?.source === 'env' && !live.has(SERVER_ACCOUNT_ID)) live.set(SERVER_ACCOUNT_ID, await checkCursorKey(SERVER_ACCOUNT_ID, pick.key))

        const candidates = await resolveLlmKeys(db, p.id, 'cursor').catch(() => [])
        const cursor = cursorSteps({
          projectId: p.id,
          candidates,
          integrations: integrationsAnswer,
          usedUp,
          cannotReach: (keyId) => canReach(reach.get(keyId) ?? null, repoUrl) === false,
          fixer: pick ? { source: pick.source, keyId: pick.keyId } : null,
        })
        const ai = await resolveLlmKeySources(db, p.id, ['anthropic', 'openai'])
          .then(aiPayer)
          .catch(() => null)
        const agent = typeof s.autofix_agent === 'string' ? s.autofix_agent : 'claude_code'
        const fu = p.organization_id ? followupsByOrg.get(p.organization_id) : undefined
        const cursorFixer = cursor.find((step) => step.fixes)?.accountId ?? null
        return {
          projectId: p.id,
          name: p.name,
          mode: effectiveAutofixMode(s),
          hasRepo: !!repoUrl,
          fixerOnRequest: fixerRunsOnRequest(s, !!repoUrl, !!cursorFixer),
          cloudAgent: CLOUD_AGENTS.has(agent) ? (agent as AppView['cloudAgent']) : agent === 'rest_fix_worker' || agent === 'llm' ? 'claude_code' : 'other',
          cursor,
          cursorFixer,
          spendDownBy: spendDownBy.get(p.id) ?? null,
          followups: !followupsRead ? null : fu ? { on: fu.on, accountId: fu.keyId ?? cursorFixer } : { on: false, accountId: null },
          ai,
        }
      }),
    )

    const names = new Map(projects.map((p) => [p.id, p.name]))
    const accounts: Account[] = []
    for (const k of keyRows.values()) {
      const scope = rowScope(k)
      const foreign = scope === 'universal' && k.owner_user_id !== userId
      accounts.push({
        id: k.id,
        kind: scope === 'project' ? 'app' : scope === 'organization' ? 'shared' : 'universal',
        label: foreign ? null : k.label,
        keyHint: k.key_hint,
        appName: k.project_id ? (names.get(k.project_id) ?? null) : null,
        ...(scope === 'universal' ? { mine: !foreign } : {}),
        spendDown: spending.has(k.id),
        ...poolKeyState(k, live.get(k.id) ?? null, now),
      })
    }
    for (const [projectId, answer] of integrations) {
      accounts.push({
        id: integrationsAccountId(projectId),
        kind: 'integrations',
        label: null,
        keyHint: null,
        appName: names.get(projectId) ?? null,
        spendDown: false,
        ...integrationsKeyState(answer, now),
      })
    }
    const serverAnswer = live.get(SERVER_ACCOUNT_ID)
    if (serverAnswer) {
      accounts.push({ id: SERVER_ACCOUNT_ID, kind: 'server', label: null, keyHint: null, appName: null, spendDown: false, ...integrationsKeyState(serverAnswer, now) })
    }
    return c.json({ ok: true, data: { generatedAt: now.toISOString(), accounts, apps, hidden } })
  })
}
