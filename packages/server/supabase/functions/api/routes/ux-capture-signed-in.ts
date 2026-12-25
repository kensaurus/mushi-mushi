/**
 * FILE: packages/server/supabase/functions/api/routes/ux-capture-signed-in.ts
 * PURPOSE: Screens' "Check signed-in pages" (ADR 0110), served by `api-loop`
 *          (`api` forwards the path). "Check my website" opens pages signed
 *          out (Firecrawl); an app whose pages are behind a sign-in had no way
 *          to be re-checked from the console. Here a computer of the person's
 *          (a local worker, ADR 0048) opens the app's saved address in its
 *          own browser, signs in with a test account when the app has them on
 *          (ADR 0073), takes the pages and uploads them into the queued run.
 *
 *   GET  /v1/admin/projects/:pid/ux-captures/signed-in
 *        { address (the saved web address, or null), runner ({ state,
 *          hostname, line }: whether a computer of the person's can take it),
 *          account ({ signsIn, why }: whether the check signs in, and why not),
 *          newest (the newest such check: { runId, status, step, startedAt,
 *          pages, why } | null) }
 *   POST /v1/admin/projects/:pid/ux-captures/signed-in { size?: desktop | phone }
 *        Owner, admin or member. Queues one check (its pages planned and its
 *        AI budget reserved): 202 { runId, on, signsIn, already? }. One open
 *        capture per app: a second press answers the open one. 409
 *        NO_ADDRESS without a saved address, NO_COMPUTER when no computer of
 *        the person's can take it (with the plain line). 6 an hour.
 *
 *        The test account is never made here: the claim makes it, for the
 *        computer of the person who pressed it, within 2 hours, and sends it
 *        in that answer only. The website check never gets one.
 *
 *   Explore (ADR 0137, operators' feature screens_explore): POST { mode: "explore",
 *   personaId?, size? } queues a run only a computer whose daemon takes
 *   'screens_explore' claims: it signs in as the persona's test account and
 *   maps every page and the tabs, dialogs, menus and sections they open, then
 *   uploads the pictures and a coverage map. The persona sets the browser size
 *   (unless size is given), the language and the label. 409 NOT_AVAILABLE with
 *   the flag off, NO_COMPUTER when no computer of the person's explores yet.
 *   GET adds `explore: { available, line, personas }`.
 */

import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { logAudit } from '../../_shared/audit.ts'
import { claimTenantRateLimit } from '../../_shared/tenant-observability.ts'
import { isOperatorUser } from '../../_shared/operator-gate.ts'
import { testAccountMode, testAccountUnavailable, type Runner } from '../../_shared/fresh-eyes-queue.ts'
import { expireQueuedCaptures, readCaptureRunner, settleStaleCapture, workerCaptureRuns } from '../../_shared/screens-capture-io.ts'
import { queueWebCapture, savedWebAddress } from '../../_shared/screens-capture-plan.ts'
import { CAPTURE_EXPLORE_TAKE, CAPTURE_WEB_TAKE, captureRunnerUpdate, EXPLORE_BUDGET_DEFAULT, SCREENS_EXPLORE_FLAG, webCaptureRunnerLine, workerCaptureView } from '../../_shared/screens-capture-queue.ts'
import { releaseFlagOn } from '../../_shared/rollout.ts'
import { callerCanAccessProject, jsonError } from '../shared.ts'

const RUNS_PER_HOUR = 6
/** The two sizes the console offers, as "Check my site" names them. */
const SIZES = {
  desktop: { viewport: { width: 1440, height: 900 }, device: 'Desktop browser 1440x900' },
  phone: { viewport: { width: 412, height: 915 }, device: 'Phone size' },
} as const

type Db = ReturnType<typeof getServiceClient>

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const BODY_KEYS = new Set(['size', 'mode', 'personaId'])

interface ExplorePersona {
  id: string
  name: string
  locale: string
  device: string
}

/** The app's live personas (not archived), for the explore picker. Best effort: none on an error. */
async function explorePersonas(db: Db, projectId: string): Promise<ExplorePersona[]> {
  const { data, error } = await db.from('project_personas').select('id, name, locale, device').eq('project_id', projectId).is('archived_at', null).order('created_at', { ascending: true }).limit(24)
  if (error) return []
  return (data ?? []) as ExplorePersona[]
}

/** The line about the computer that explores: the web line, or why this computer cannot explore yet. */
function exploreRunnerLine(r: Runner): string {
  if (r.state === 'outdated') return `The Mushi Mushi CLI on${r.hostname ? ` ${r.hostname}` : ' your computer'} is too old to explore your app. Update it there, then restart the worker.`
  return webCaptureRunnerLine(r)
}

/** Whether this person's check would sign in, and the plain reason when not. */
async function accountState(db: Db, projectId: string, userId: string, role: string | null | undefined, authMethod: string | undefined): Promise<{ signsIn: boolean; why: string | null }> {
  const { data } = await db.from('project_settings').select('fresh_eyes_accounts').eq('project_id', projectId).maybeSingle()
  const mode = testAccountMode((data as { fresh_eyes_accounts?: unknown } | null)?.fresh_eyes_accounts)
  const why = testAccountUnavailable({ mode, role: role ?? 'viewer', isOperator: isOperatorUser(userId), authMethod })
  return why ? { signsIn: false, why: `${why} Without one, the pages are taken signed out.` } : { signsIn: true, why: null }
}

export function registerUxCaptureSignedInRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:pid/ux-captures/signed-in', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    const now = new Date()
    const [address, read, account] = await Promise.all([
      savedWebAddress(db, projectId).catch(() => null),
      readCaptureRunner(db, projectId, now, CAPTURE_WEB_TAKE).catch(() => null),
      accountState(db, projectId, userId, access.role, c.get('authMethod') as string | undefined),
    ])
    const runner = read && 'runner' in read ? { state: read.runner.state, hostname: read.runner.hostname, line: webCaptureRunnerLine(read.runner), update: captureRunnerUpdate(read.runner, null, true) } : null
    // Explore (ADR 0137): only while the release flag is on for this app, and said apart from the plain check.
    const exploreOn = await releaseFlagOn(db, projectId, SCREENS_EXPLORE_FLAG).catch(() => false)
    let explore: { available: boolean; line: string | null; personas: ExplorePersona[] } = { available: false, line: null, personas: [] }
    if (exploreOn) {
      const [er, personas] = await Promise.all([readCaptureRunner(db, projectId, now, CAPTURE_EXPLORE_TAKE).catch(() => null), explorePersonas(db, projectId)])
      explore = { available: true, line: er && 'runner' in er ? exploreRunnerLine(er.runner) : null, personas }
    }
    await expireQueuedCaptures(db, projectId, now).catch(() => 0)
    let runs = await workerCaptureRuns(db, projectId, 5, ['web']).catch(() => [])
    if (runs[0] && (await settleStaleCapture(db, runs[0], now).catch(() => false))) runs = await workerCaptureRuns(db, projectId, 5, ['web']).catch(() => [])
    const newest = runs[0] ? workerCaptureView(runs[0]) : null
    return c.json({ ok: true, data: { address, runner, account, newest, explore } })
  })

  app.post('/v1/admin/projects/:pid/ux-captures/signed-in', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    if (access.role === 'viewer') return jsonError(c, 'FORBIDDEN', 'Viewers cannot start a check.', 403)
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
    const unknownKey = Object.keys(body ?? {}).find((k) => !BODY_KEYS.has(k))
    // Sign-in details never come in a request: the claim makes the account (ADR 0110).
    if (unknownKey) return jsonError(c, 'VALIDATION_ERROR', `Unknown field "${unknownKey.slice(0, 40)}". Send only size (desktop or phone), mode and personaId.`)
    const mode = body.mode === undefined ? 'pages' : body.mode
    if (mode !== 'pages' && mode !== 'explore') return jsonError(c, 'VALIDATION_ERROR', 'mode is pages or explore.')
    if (body.personaId !== undefined && (mode !== 'explore' || typeof body.personaId !== 'string' || !UUID_RE.test(body.personaId))) {
      return jsonError(c, 'VALIDATION_ERROR', 'personaId is a persona id, and only with mode explore.')
    }
    if (body.size !== undefined && body.size !== 'desktop' && body.size !== 'phone') return jsonError(c, 'VALIDATION_ERROR', 'size is desktop or phone.')
    const address = await savedWebAddress(db, projectId).catch(() => null)
    if (!address) return jsonError(c, 'NO_ADDRESS', "Save your app's web address first (Settings, General).", 409)
    const now = new Date()
    let persona: ExplorePersona | null = null
    if (mode === 'explore') {
      if (!(await releaseFlagOn(db, projectId, SCREENS_EXPLORE_FLAG).catch(() => false))) return jsonError(c, 'NOT_AVAILABLE', 'Exploring your app is not on for this app yet.', 409)
      if (body.personaId) {
        const { data: p } = await db.from('project_personas').select('id, name, locale, device').eq('id', body.personaId as string).eq('project_id', projectId).is('archived_at', null).maybeSingle()
        if (!p) return jsonError(c, 'NOT_FOUND', 'That persona is not in this app (or it was archived).', 404)
        persona = p as ExplorePersona
      }
    }
    // A persona on a phone or tablet is checked at phone size unless the person picked a size.
    const size = body.size === 'desktop' || body.size === 'phone' ? body.size : persona && persona.device !== 'desktop' ? 'phone' : 'desktop'
    const read = await readCaptureRunner(db, projectId, now, mode === 'explore' ? CAPTURE_EXPLORE_TAKE : CAPTURE_WEB_TAKE).catch(() => null)
    const runner = read && 'runner' in read ? read.runner : null
    if (!runner || (runner.state !== 'ready' && runner.state !== 'busy')) {
      return jsonError(c, 'NO_COMPUTER', runner ? (mode === 'explore' ? exploreRunnerLine(runner) : webCaptureRunnerLine(runner)) : 'Could not read your workers. Try again in a minute.', 409)
    }
    const account = await accountState(db, projectId, userId, access.role, c.get('authMethod') as string | undefined)
    const q = await queueWebCapture(db, {
      projectId,
      userId,
      url: address,
      viewport: SIZES[size].viewport,
      device: SIZES[size].device,
      hostname: runner.hostname,
      grantAccount: account.signsIn,
      now,
      explore: mode === 'explore' ? { budget: EXPLORE_BUDGET_DEFAULT, persona: persona ? { id: persona.id, label: persona.name, locale: persona.locale } : null } : null,
      admit: async () => (await claimTenantRateLimit(db, `project:${projectId}:ux_capture_run`, RUNS_PER_HOUR, 3600)).allowed,
    })
    if (!q.ok) return jsonError(c, q.code, q.message, q.status)
    if (!q.created) return c.json({ ok: true, data: { runId: q.run.local_run_id, on: runner.hostname, signsIn: account.signsIn, already: true } }, 202)
    await logAudit(db, projectId, userId, 'ux_run.cloud_requested', 'ux_run', q.run.local_run_id, { screensSignedIn: true, size, signsIn: account.signsIn, on: runner.hostname, ...(mode === 'explore' ? { explore: true, personaId: persona?.id ?? null } : {}) }).catch(() => null)
    return c.json({ ok: true, data: { runId: q.run.local_run_id, on: runner.hostname, signsIn: account.signsIn } }, 202)
  })
}
