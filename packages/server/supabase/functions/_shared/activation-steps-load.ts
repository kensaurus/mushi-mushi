/**
 * FILE: packages/server/supabase/functions/_shared/activation-steps-load.ts
 * PURPOSE: Read the rows behind the A1-A3 activation steps
 *          (activation-steps.ts) for one organization, and the operator's
 *          median minutes from sign-up to A1 for new accounts.
 *
 * Each step is a small "earliest matching row" read, ordered and limited on
 * the server, so a busy account is never cut short by a row cap. The rows are
 * checked again by the pure rules, so the filters here may be loose.
 * Read-only: no backfill and no stored state.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { END_USER_REPORT_SOURCES } from './activation.ts'
import {
  computeActivationSteps,
  OWN_REPORT_SOURCES,
  summarizeSignupToA1,
  summarizeSignupToA1ByGoal,
  type A1GoalSummary,
  type A1MedianSummary,
  type ActivationSteps,
  type SignupToA1,
  type StepReportRow,
} from './activation-steps.ts'
import { NOT_FIRST_REPORT_SOURCES } from './first-report.ts'
import { parseGoal, type GoalId } from './goal-steps.ts'
import { combineOrGroups } from './report-list-filters.ts'
import { LOCAL_DEV_URL_PATTERN, reportOriginFilter } from './report-origin.ts'
import { SAMPLE_REPORT_OR_FILTER } from './sample-report.ts'

type Db = SupabaseClient

const REPORT_COLS = 'id, created_at, source, custom_metadata, url:environment->>url, reporter_user_id'
/** Rows read per step: the first match is all a step needs; a few spare cover rows the pure rules reject. */
const STEP_ROWS = 5
const OUTSIDE_ROWS = 20

interface RawReport {
  id: string
  created_at: string
  source: string | null
  custom_metadata: Record<string, unknown> | null
  url: string | null
  reporter_user_id: string | null
}

function toRows(data: unknown, hasDiagnosis: boolean): StepReportRow[] {
  return ((data ?? []) as RawReport[]).map((r) => ({ ...r, has_diagnosis: hasDiagnosis }))
}

/**
 * Mushi's own project id (the console's product events live there), or null
 * when this install does not record them (self-hosted without the secret).
 * Read lazily so vitest can import this file.
 */
function selfProjectId(): string | null {
  const env = (globalThis as { Deno?: { env: { get(k: string): string | undefined } } }).Deno?.env
  return env?.get('MUSHI_SELF_PROJECT_ID')?.trim() || null
}

function must<T extends { error: { message: string } | null }>(res: T, what: string): T {
  if (res.error) throw new Error(`activation steps: ${what} read failed: ${res.error.message}`)
  return res
}

/** A1-A3 for one organization (its projects and members). Throws on a failed read. */
export async function loadActivationSteps(db: Db, organizationId: string): Promise<ActivationSteps> {
  const [projectsRes, membersRes] = await Promise.all([
    db.from('projects').select('id').eq('organization_id', organizationId),
    db.from('organization_members').select('user_id').eq('organization_id', organizationId),
  ])
  must(projectsRes, 'projects')
  must(membersRes, 'members')
  const projectIds = ((projectsRes.data ?? []) as Array<{ id: string }>).map((p) => p.id)
  const members = ((membersRes.data ?? []) as Array<{ user_id: string }>).map((m) => m.user_id)
  const memberIds = new Set(members)
  if (projectIds.length === 0) return computeActivationSteps({ ownReports: [], outsideReports: [], firstMergedAt: null, memberIds })

  // The account's diagnosed reports; each read below takes the oldest few.
  const diagnosed = () =>
    db.from('reports').select(REPORT_COLS).in('project_id', projectIds).not('stage2_analysis', 'is', null)

  const deployed = reportOriginFilter('deployed')
  const outsideFilter = combineOrGroups([
    deployed?.kind === 'or' ? deployed.clause : '',
    `custom_metadata->>source.is.null,custom_metadata->>source.not.in.(${[...NOT_FIRST_REPORT_SOURCES].join(',')})`,
    'environment->>url.is.null,environment->>url.not.ilike."cli://*"',
    members.length > 0 ? `reporter_user_id.is.null,reporter_user_id.not.in.(${members.join(',')})` : '',
  ])
  let outsideQ = db.from('reports').select(REPORT_COLS).in('project_id', projectIds).in('source', [...END_USER_REPORT_SOURCES])
  if (outsideFilter) outsideQ = outsideQ.or(outsideFilter)

  // A1 by the free check of the account's own site (claimedCheck.ts): the
  // console's own_check_viewed event, read only from Mushi's own project so a
  // customer app's SDK cannot stamp it. It is a measurement signal, not proof:
  // the console's own ingest key is public, so someone who knows a project id
  // could send it. It changes only that account's First steps line and the
  // operator's median, never access. Index product_events_project_name_ts.
  const selfId = selfProjectId()
  const checkViewed = selfId
    ? db
        .from('product_events')
        .select('ts')
        .eq('project_id', selfId)
        .eq('event_name', 'own_check_viewed')
        .in('properties->>project_id', projectIds)
        .order('ts', { ascending: true })
        .limit(1)
    : Promise.resolve({ data: [] as unknown[], error: null })

  // J6: every bug-button report, for "your N reports came from you or from localhost" while A2 is open.
  const allReportsQ = db.from('reports').select('id', { count: 'exact', head: true }).in('project_id', projectIds).in('source', [...END_USER_REPORT_SOURCES])

  const [ownSources, ownLocal, ownMember, outside, merged, viewed, allReports] = await Promise.all([
    diagnosed().in('custom_metadata->>source', [...OWN_REPORT_SOURCES]).order('created_at', { ascending: true }).limit(STEP_ROWS),
    diagnosed()
      .in('source', [...END_USER_REPORT_SOURCES])
      .filter('environment->>url', 'imatch', LOCAL_DEV_URL_PATTERN)
      .or(SAMPLE_REPORT_OR_FILTER)
      .order('created_at', { ascending: true })
      .limit(STEP_ROWS),
    members.length > 0
      ? diagnosed().in('reporter_user_id', members).or(SAMPLE_REPORT_OR_FILTER).order('created_at', { ascending: true }).limit(STEP_ROWS)
      : Promise.resolve({ data: [] as unknown[], error: null }),
    outsideQ.order('created_at', { ascending: true }).limit(OUTSIDE_ROWS),
    db
      .from('fix_attempts')
      // The first fix that reached the app, through its own PR or a batch (2026-12-05).
      .select('merged_at:shipped_at')
      .in('project_id', projectIds)
      .not('shipped_at', 'is', null)
      .order('shipped_at', { ascending: true })
      .limit(1),
    checkViewed,
    allReportsQ,
  ])
  must(ownSources, 'own reports')
  must(ownLocal, 'local reports')
  must(ownMember, 'member reports')
  must(outside, 'outside reports')
  must(merged, 'merged fixes')

  const steps = computeActivationSteps({
    ownReports: [...toRows(ownSources.data, true), ...toRows(ownLocal.data, true), ...toRows(ownMember.data, true)],
    outsideReports: toRows(outside.data, false),
    firstMergedAt: ((merged.data ?? []) as Array<{ merged_at: string | null }>)[0]?.merged_at ?? null,
    memberIds,
    // Optional signal: a failed read leaves A1 to the reports, never fails Home.
    ownCheckViewedAt: viewed.error ? null : (((viewed.data ?? []) as Array<{ ts: string | null }>)[0]?.ts ?? null),
  })
  // A failed count only costs the explanation, never the steps.
  const own = allReports.error ? 0 : allReports.count ?? 0
  return !steps.a2.done && own > 0 ? { ...steps, a2OwnReports: own } : steps
}

/** Accounts read for the operator median; Growth only looks back 30 days. */
const MAX_NEW_ACCOUNTS = 200
const ACCOUNT_CONCURRENCY = 8

/**
 * Median minutes from sign-up to A1 for accounts (personal organizations)
 * created in the last `windowDays`, operators left out as in the company
 * funnel. Sign-up is the owner's auth created_at, else the organization's.
 */
export async function loadSignupToA1Summary(
  db: Db,
  now: Date,
  windowDays = 30,
): Promise<A1MedianSummary & { windowDays: number; byGoal: A1GoalSummary[] }> {
  const since = new Date(now.getTime() - windowDays * 86_400_000).toISOString()
  const [orgsRes, operatorsRes] = await Promise.all([
    db
      .from('organizations')
      .select('id, owner_id, created_at')
      .eq('is_personal', true)
      .gte('created_at', since)
      .order('created_at', { ascending: true })
      .limit(MAX_NEW_ACCOUNTS),
    db.from('operator_users').select('user_id'),
  ])
  must(orgsRes, 'organizations')
  must(operatorsRes, 'operators')
  const operators = new Set(((operatorsRes.data ?? []) as Array<{ user_id: string }>).map((o) => o.user_id))
  const orgs = ((orgsRes.data ?? []) as Array<{ id: string; owner_id: string | null; created_at: string }>).filter(
    (o) => !(o.owner_id && operators.has(o.owner_id)),
  )

  const rows: SignupToA1[] = []
  for (let i = 0; i < orgs.length; i += ACCOUNT_CONCURRENCY) {
    const batch = await Promise.all(
      orgs.slice(i, i + ACCOUNT_CONCURRENCY).map(async (o): Promise<SignupToA1> => {
        let signedUpAt = o.created_at
        let goal: GoalId | 'none' = 'none'
        if (o.owner_id) {
          const { data } = await db.auth.admin.getUserById(o.owner_id)
          if (data?.user?.created_at) signedUpAt = data.user.created_at
          // ADR 0128: the owner's starting point, a preference the person wrote; read, never trusted.
          const picked = (data?.user?.user_metadata as { mushi_goal?: { id?: unknown } } | undefined)?.mushi_goal
          goal = parseGoal(picked?.id) ?? 'none'
        }
        const steps = await loadActivationSteps(db, o.id)
        return { signedUpAt, a1At: steps.a1.at, goal }
      }),
    )
    rows.push(...batch)
  }
  return { ...summarizeSignupToA1(rows), windowDays, byGoal: summarizeSignupToA1ByGoal(rows) }
}
