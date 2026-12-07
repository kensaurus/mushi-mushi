/**
 * FILE: packages/server/supabase/functions/_shared/goal-steps-load.ts
 * PURPOSE: Read the signals behind one goal's First steps (goal-steps.ts,
 *          ADR 0128) for one app, on the existing Home read.
 *
 * Only the goal's own tables are read. Each read is an "earliest matching
 * row" or an existence check, ordered and limited on the server. Nothing
 * calls GitHub or another API, and nothing is written. The SDK signal and
 * A1-A3 come from what Home already loaded.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import type { ActivationSteps } from './activation-steps.ts'
import type { GoalId, GoalSignals } from './goal-steps.ts'
import { loadIntegrationSignals } from './setup-signals.ts'
import { keyStatusRows } from './byok-scope.ts'

type Db = SupabaseClient

/** A worker counts as running when it beat within this window. */
const WORKER_FRESH_MS = 7 * 24 * 3600_000
/** The MCP tools that pull a bug's fix context into the editor. */
const FIX_CONTEXT_TOOLS = ['get_fix_context', 'get_report_detail']
/** A model key a self-hoster's own models can use. */
const MODEL_PROVIDERS = ['anthropic', 'openai']

export interface GoalSignalInput {
  projectId: string
  organizationId: string | null
  userId: string | null
  /** The app's project_api_keys ids (MCP calls can be logged by key with no project). */
  keyIds: readonly string[]
  /** Home's own SDK signal (an SDK key of this app checked in). */
  sdkInstalled: boolean
  /** The account's A1-A3, as Home already read them (null when that read failed). */
  activation: ActivationSteps | null
}

export interface GoalSignalDeps {
  /** setup-signals.ts `loadIntegrationSignals` by default. */
  integration?: (db: Db, projectIds: string[]) => Promise<Map<string, { hasGithub: boolean }>>
  /** byok-scope.ts `keyStatusRows` by default: the app's own, its team's shared and its owners' universal keys. */
  keyRows?: typeof keyStatusRows
  now?: () => Date
}

function must<T extends { error: { message: string } | null }>(res: T, what: string): T {
  if (res.error) throw new Error(`goal steps: ${what} read failed: ${res.error.message}`)
  return res
}

/** The first row's string column, or null. */
function firstAt(data: unknown, col: string): string | null {
  const row = ((data ?? []) as Array<Record<string, unknown>>)[0]
  const v = row?.[col]
  return typeof v === 'string' ? v : null
}

const NONE: Omit<GoalSignals, 'activation' | 'sdkInstalled'> = {
  githubConnected: false,
  prCheckOn: false,
  prCheckPostedAt: null,
  prCheckScreens: false,
  prCheckBlock: false,
  nativeOriginAt: null,
  mcpOkAt: null,
  mcpFixContextAt: null,
  byokKey: false,
  workerSeenAt: null,
}

async function github(db: Db, input: GoalSignalInput, deps: GoalSignalDeps): Promise<boolean> {
  const signals = await (deps.integration ?? (loadIntegrationSignals as unknown as NonNullable<GoalSignalDeps['integration']>))(db, [input.projectId])
  return signals.get(input.projectId)?.hasGithub === true
}

async function prCheck(db: Db, projectId: string): Promise<Pick<GoalSignals, 'prCheckOn' | 'prCheckBlock' | 'prCheckPostedAt' | 'prCheckScreens'>> {
  const [mode, posted, screens] = await Promise.all([
    db.from('project_settings').select('pr_check_mode').eq('project_id', projectId).maybeSingle(),
    db.from('pr_checks').select('created_at').eq('project_id', projectId).eq('status', 'done').not('check_run_id', 'is', null).order('created_at', { ascending: true }).limit(1),
    db.from('pr_checks').select('id').eq('project_id', projectId).not('screens_run_id', 'is', null).limit(1),
  ])
  const m = (must(mode, 'pr check mode').data as { pr_check_mode?: string | null } | null)?.pr_check_mode ?? 'off'
  return {
    prCheckOn: m !== 'off',
    prCheckBlock: m === 'block',
    prCheckPostedAt: firstAt(must(posted, 'pr checks').data, 'created_at'),
    prCheckScreens: ((must(screens, 'pr check screens').data ?? []) as unknown[]).length > 0,
  }
}

async function nativeOrigin(db: Db, projectId: string): Promise<string | null> {
  const res = await db
    .from('project_api_key_origins')
    .select('first_seen_at')
    .eq('project_id', projectId)
    .eq('origin_kind', 'native')
    .order('first_seen_at', { ascending: true })
    .limit(1)
  return firstAt(must(res, 'key origins').data, 'first_seen_at')
}

async function mcp(db: Db, input: GoalSignalInput): Promise<Pick<GoalSignals, 'mcpOkAt' | 'mcpFixContextAt'>> {
  // One connection reaches several apps (ADR 0026), so a call may carry only the key.
  const scope = input.keyIds.length > 0 ? `project_id.eq.${input.projectId},api_key_id.in.(${input.keyIds.join(',')})` : `project_id.eq.${input.projectId}`
  const base = () => db.from('mcp_tool_invocations').select('created_at').or(scope).eq('status', 'ok')
  const [ok, fix] = await Promise.all([
    base().order('created_at', { ascending: true }).limit(1),
    base().in('tool_name', FIX_CONTEXT_TOOLS).order('created_at', { ascending: true }).limit(1),
  ])
  return { mcpOkAt: firstAt(must(ok, 'mcp calls').data, 'created_at'), mcpFixContextAt: firstAt(must(fix, 'mcp fix context').data, 'created_at') }
}

async function selfHost(db: Db, input: GoalSignalInput, now: Date, deps: GoalSignalDeps): Promise<Pick<GoalSignals, 'byokKey' | 'workerSeenAt'>> {
  const [keys, worker] = await Promise.all([
    // A shared or universal key works for this app too (ADR 0023, 0031), so never the app's rows alone.
    (deps.keyRows ?? keyStatusRows)(db, [input.projectId], [input.organizationId]),
    input.userId
      ? db
          .from('work_hosts')
          .select('last_heartbeat_at')
          .eq('owner_user_id', input.userId)
          .is('revoked_at', null)
          .gte('last_heartbeat_at', new Date(now.getTime() - WORKER_FRESH_MS).toISOString())
          .order('last_heartbeat_at', { ascending: false })
          .limit(1)
      : Promise.resolve({ data: [], error: null }),
  ])
  const pid = input.projectId
  const oid = input.organizationId
  const usable = [...(keys.byProject.get(pid) ?? []), ...(oid ? keys.byOrg.get(oid) ?? [] : []), ...(oid ? keys.universalByOrg.get(oid) ?? [] : [])]
  return {
    byokKey: usable.some((k) => MODEL_PROVIDERS.includes(k.provider_slug) && (k.status ?? 'active') === 'active'),
    workerSeenAt: firstAt(must(worker as { data: unknown; error: { message: string } | null }, 'local workers').data, 'last_heartbeat_at'),
  }
}

/** The signals one goal's steps read. A failed read throws; Home then shows no goal steps. */
export async function loadGoalSignals(db: Db, input: GoalSignalInput, goal: GoalId, deps: GoalSignalDeps = {}): Promise<GoalSignals> {
  const now = (deps.now ?? (() => new Date()))()
  const s: GoalSignals = { ...NONE, activation: input.activation, sdkInstalled: input.sdkInstalled }
  switch (goal) {
    case 'web':
      s.githubConnected = await github(db, input, deps)
      break
    case 'pr_check': {
      const [gh, pr] = await Promise.all([github(db, input, deps), prCheck(db, input.projectId)])
      Object.assign(s, pr, { githubConnected: gh })
      break
    }
    case 'mobile':
      s.nativeOriginAt = await nativeOrigin(db, input.projectId)
      break
    case 'agent':
      Object.assign(s, await mcp(db, input))
      break
    case 'self_host':
      Object.assign(s, await selfHost(db, input, now, deps))
      break
    case 'explore':
      break
  }
  return s
}
