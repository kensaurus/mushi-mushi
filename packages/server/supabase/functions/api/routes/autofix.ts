/**
 * autofix.ts — the project's autofix flag.
 *
 *   GET  /v1/admin/projects/:id/autofix          adminOrApiKey(mcp:read)
 *   POST /v1/admin/projects/:id/autofix/toggle   adminOrApiKey(mcp:write), owner or admin
 *
 * Autofix and codebase indexing are the two flags that gate
 * /v1/admin/fixes/dispatch; CodebaseIndexCard (IntegrationsPage) shows both.
 * GET returns the flag, the autonomy dial (`autofix_mode`, ADR 0075 §5),
 * `can_toggle`, so members see the control disabled with a reason, and
 * `certified_kinds`: the kinds of report "Draft fixes for confident diagnoses"
 * fixes on its own, in words (ADR 0134; empty until the nightly fit finds one), with `certified_min_apps`, how
 * many apps on this server a kind has to come from. POST takes
 * `{ mode }` or the old `{ enabled: boolean }` (decideAutofixToggle, mapped
 * with modeForLegacyToggle), writes autofix_mode and autofix_enabled together,
 * and is audited. A project-bound key reaches only its own project; any key acts
 * with its owner's real role.
 *
 * Deps are injected so autofix-toggle-contract.test.ts drives these handlers.
 */

import type { Hono, MiddlewareHandler } from 'npm:hono@4'
import { adminOrApiKey } from '../../_shared/auth.ts'
import { logAudit } from '../../_shared/audit.ts'
import { canToggleAutofix, decideAutofixToggle } from '../../_shared/autofix-toggle.ts'
import { autofixModeColumns, effectiveAutofixMode, modeForLegacyToggle, type AutofixMode } from '../../_shared/autofix-mode.ts'
import { kindWaitsForPerson } from '../../_shared/autofix-brakes.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { loadFixOutcomeStrata } from '../../_shared/fix-outcome-strata-db.ts'
import { kindWords, STRATA_RULES } from '../../_shared/fix-outcome-strata.ts'
import { log } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { callerCanAccessProject, dbError } from '../shared.ts'
import type { Variables } from '../types.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type DbError = { code?: string; message: string } | null
/** Before migration 20261130181500 there is no autofix_mode column. */
function missingModeColumn(err: DbError): boolean {
  return !!err && (err.code === '42703' || err.code === 'PGRST204' || /autofix_mode/.test(err.message))
}

interface AutofixRow {
  autofix_mode?: unknown
  autofix_enabled?: unknown
  /** "Decide for me": who merges, said beside the dial (Settings, General). */
  auto_decide_enabled?: unknown
}

/** The project's settings row for the dial, falling back to autofix_enabled alone. */
async function readAutofixRow(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
): Promise<{ row: AutofixRow | null; hasModeColumn: boolean; error: DbError }> {
  const first = await db.from('project_settings').select('autofix_mode, autofix_enabled, auto_decide_enabled').eq('project_id', projectId).maybeSingle()
  if (!missingModeColumn(first.error as DbError)) {
    return { row: (first.data as AutofixRow | null) ?? null, hasModeColumn: true, error: first.error as DbError }
  }
  const legacy = await db.from('project_settings').select('autofix_enabled').eq('project_id', projectId).maybeSingle()
  return { row: (legacy.data as { autofix_enabled?: unknown } | null) ?? null, hasModeColumn: false, error: legacy.error as DbError }
}

export interface AutofixRouteDeps {
  getServiceClient: typeof getServiceClient
  adminOrApiKeyRead: MiddlewareHandler
  adminOrApiKeyWrite: MiddlewareHandler
  logAudit: typeof logAudit
}

export const defaultAutofixRouteDeps: AutofixRouteDeps = {
  getServiceClient,
  adminOrApiKeyRead: adminOrApiKey({ scope: 'mcp:read' }) as MiddlewareHandler,
  adminOrApiKeyWrite: adminOrApiKey({ scope: 'mcp:write' }) as MiddlewareHandler,
  logAudit,
}

export function registerAutofixRoutes(
  app: Hono<{ Variables: Variables }>,
  deps: AutofixRouteDeps = defaultAutofixRouteDeps,
): void {
  app.get('/v1/admin/projects/:id/autofix', deps.adminOrApiKeyRead, async (c) => {
    const projectId = c.req.param('id') ?? ''
    const userId = c.get('userId') as string
    const db = deps.getServiceClient()

    if (!UUID_RE.test(projectId)) {
      return c.json({ ok: false, error: { code: 'INVALID_PROJECT_ID', message: 'Project id must be a UUID' } }, 400)
    }

    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404)
    }

    const { row, error } = await readAutofixRow(db, projectId)
    if (error) return dbError(c, error)
    // ADR 0134: what "confident" fixes on its own, largest kind first. Never a number on screen.
    const strata = await loadFixOutcomeStrata(db as never)
    const certified_kinds = [...strata.values()]
      // Not a kind whose every source waits for a person: no fix would start from it.
      .filter((k) => k.auto_certified && !kindWaitsForPerson(k.source_kind))
      .sort((a, b) => b.n - a.n)
      .map((k) => kindWords(k.method, k.source_kind))

    return c.json({
      ok: true,
      data: {
        autofix_enabled: Boolean(row?.autofix_enabled),
        autofix_mode: effectiveAutofixMode(row),
        can_toggle: canToggleAutofix(access.role),
        auto_decide: row?.auto_decide_enabled === true,
        certified_kinds,
        certified_min_apps: STRATA_RULES.minProjects,
      },
    })
  })

  app.post('/v1/admin/projects/:id/autofix/toggle', deps.adminOrApiKeyWrite, async (c) => {
    const projectId = c.req.param('id') ?? ''
    const userId = c.get('userId') as string
    const db = deps.getServiceClient()

    if (!UUID_RE.test(projectId)) {
      return c.json({ ok: false, error: { code: 'INVALID_PROJECT_ID', message: 'Project id must be a UUID' } }, 400)
    }

    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404)
    }

    const body: unknown = await c.req.json().catch(() => null)
    const decision = decideAutofixToggle(access.role, body)
    if (!decision.ok) {
      return c.json({ ok: false, error: { code: decision.code, message: decision.message } }, decision.status)
    }
    const current = await readAutofixRow(db, projectId)
    if (current.error) return dbError(c, current.error)
    const mode: AutofixMode = 'mode' in decision ? decision.mode : modeForLegacyToggle(decision.enabled, effectiveAutofixMode(current.row))
    const columns = autofixModeColumns(mode)
    const enabled = columns.autofix_enabled

    // Both columns in one statement, so autofix_enabled never disagrees with
    // the dial. Before the migration only autofix_enabled exists.
    const { error } = await db
      .from('project_settings')
      .upsert(current.hasModeColumn ? { project_id: projectId, ...columns } : { project_id: projectId, autofix_enabled: enabled }, { onConflict: 'project_id' })
    if (error) return dbError(c, error)

    const via = c.get('authMethod') === 'apiKey' ? 'api_key' : 'console'
    // The flag is already saved, so a failed audit write does not fail the
    // request; it is logged where an operator will see it.
    await deps
      .logAudit(db, projectId, userId, 'settings.updated', 'autofix', projectId, {
        action: 'autofix.toggle',
        enabled,
        mode,
        via,
      })
      .catch((err: unknown) => {
        log.warn('autofix toggle audit write failed', {
          scope: 'autofix',
          projectId,
          userId,
          via,
          enabled,
          err: errorForLog(err),
        })
      })

    return c.json({ ok: true, data: { autofix_enabled: enabled, autofix_mode: mode } })
  })
}
