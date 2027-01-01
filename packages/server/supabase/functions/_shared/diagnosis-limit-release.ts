/**
 * FILE: packages/server/supabase/functions/_shared/diagnosis-limit-release.ts
 * PURPOSE: Start the diagnosis of reports that waited for the plan limit
 *          (diagnosis-limit.ts), once their team has room again.
 *
 * usage-alerts runs releaseHeldReports every hour, which covers an upgrade, a
 * raised cap, a new month and an own AI key added on Free. Retry on the report
 * page releases one report.
 *
 * The limit: diagnoses are the team's, and classify-report answers before the
 * diagnosis is counted, so its own gate cannot see what this run started. Each
 * start is added to the count here, and the gate's own rule decides.
 *
 * The bill: a start above the included diagnoses costs the team extra, so only
 * reports held by the spend cap in this same period start there. They can only
 * start because someone raised the cap. Every other one waits for room in the
 * included diagnoses, or for a press on Retry (lead, 2027-01-01).
 *
 * Only classify-report is called. The first check ran and was paid for before
 * the report was held, and its result is on the row.
 */
import type { getServiceClient } from './db.ts'
import { LIMIT_HELD_ATTEMPTS, limitMarker } from './diagnosis-limit.ts'
import { byokLiftsFreeCap, decideDiagnosisQuota, readDiagnosisQuota } from './quota.ts'
import { projectHasOwnLlmKey } from './byok.ts'
import { postToFunction } from './encoded-body.ts'
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'

type Db = ReturnType<typeof getServiceClient>

const log = rootLog.child('diagnosis-limit')

/** Most reports started for one team, and in all, in one run. The rest wait for the next hour. */
const PER_TEAM = 20
const PER_RUN = 60
/** No new start after this long: the usage alerts run after this in the same call. */
const MAX_MS = 60_000
/** Most apps with waiting reports looked at in one run. */
const MAX_APPS = 500
/**
 * Attempts of a released report. Three, not zero: recovery's five-minute lane
 * takes reports under three, and would start the same diagnosis twice.
 */
const RELEASED_ATTEMPTS = 3

interface HeldRow {
  id: string
  project_id: string
  created_at: string
  processing_error: string | null
  stage1_classification: unknown
  extracted_symptoms: unknown
}

export type StartDiagnosis = (row: HeldRow) => Promise<{ status: number }>

const startDiagnosis: StartDiagnosis = async (row) => {
  const res = await postToFunction(`${Deno.env.get('SUPABASE_URL')!}/functions/v1/classify-report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!}` },
    body: JSON.stringify({
      reportId: row.id,
      projectId: row.project_id,
      stage1Extraction: row.stage1_classification ?? undefined,
      evidence: (row.extracted_symptoms as { evidence?: unknown } | null)?.evidence ?? undefined,
      airGap: true,
    }),
  })
  await res.body?.cancel()
  return { status: res.status }
}

const HELD_COLUMNS = 'id, project_id, created_at, processing_error, stage1_classification, extracted_symptoms'

const CAP_MARKER = limitMarker('SPEND_CAP_REACHED')

/** Waiting reports only: still new, nothing diagnosed, and no erasure waiting for a legal hold. */
// deno-lint-ignore no-explicit-any
const held = (db: Db, columns: string): any =>
  db
    .from('reports')
    .select(columns)
    .eq('processing_attempts', LIMIT_HELD_ATTEMPTS)
    .in('status', ['new', 'queued'])
    .is('stage2_analysis', null)
    .is('restricted_at', null)

/** Whether this app's next diagnosis would be refused now. Read fresh; null when it could not be read. */
export async function diagnosisLimitReached(db: Db, projectId: string): Promise<boolean | null> {
  const quota = await readDiagnosisQuota(db, projectId)
  if ('unavailable' in quota) return null
  const verdict = decideDiagnosisQuota(quota.input)
  if (verdict.reason !== 'NO_SUBSCRIPTION_OVER_FREE') return !verdict.allowed
  return !byokLiftsFreeCap(verdict, await projectHasOwnLlmKey(db, projectId)).allowed
}

/** 'taken': someone else started it a moment ago. 'failed': it was not started and waits again. */
export type ReleaseOutcome = 'started' | 'taken' | 'failed'

async function release(db: Db, row: HeldRow, start: StartDiagnosis): Promise<ReleaseOutcome> {
  const { data, error } = await db
    .from('reports')
    .update({ processing_attempts: RELEASED_ATTEMPTS, processing_error: null })
    .eq('id', row.id)
    .eq('processing_attempts', LIMIT_HELD_ATTEMPTS)
    .is('restricted_at', null)
    .select('id')
  if (error) {
    log.error('a waiting report could not be claimed', { reportId: row.id, err: errorForLog(error) })
    return 'failed'
  }
  if (!data?.length) return 'taken'

  // The report page counts "running now" from here, not from the day the first check ran.
  await db.from('processing_queue').update({ completed_at: new Date().toISOString() }).eq('report_id', row.id).eq('stage', 'stage1').eq('status', 'completed')

  let why: string
  try {
    const { status } = await start(row)
    if (status >= 200 && status < 300) return 'started'
    // 402: the limit was reached in between, and classify-report held the report again itself.
    if (status === 402) return 'failed'
    why = `HTTP ${status}`
  } catch (err) {
    why = errorForLog(err)
  }
  log.warn('a waiting report was not started; it waits for the next run', { reportId: row.id, err: why })
  const { error: backErr } = await db
    .from('reports')
    .update({ processing_attempts: LIMIT_HELD_ATTEMPTS, processing_error: row.processing_error ?? limitMarker(null) })
    .eq('id', row.id)
    .is('stage2_analysis', null)
  if (backErr) log.error('a waiting report could not be put back', { reportId: row.id, err: errorForLog(backErr) })
  return 'failed'
}

/** Retry on the report page. The caller has checked that there is room. */
export async function releaseHeldReport(db: Db, reportId: string, start: StartDiagnosis = startDiagnosis): Promise<ReleaseOutcome> {
  const { data, error } = await held(db, HELD_COLUMNS).eq('id', reportId).maybeSingle()
  if (error) return 'failed'
  return data ? release(db, data as HeldRow, start) : 'taken'
}

/** The apps with waiting reports and the time of each one's oldest: one small read per app. */
async function appsWithHeld(db: Db): Promise<Array<{ projectId: string; oldest: string }>> {
  const apps: Array<{ projectId: string; oldest: string }> = []
  let after = '00000000-0000-0000-0000-000000000000'
  while (apps.length < MAX_APPS) {
    const { data, error } = await held(db, 'project_id, created_at')
      .gt('project_id', after)
      .order('project_id', { ascending: true })
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()
    if (error) throw new Error(`waiting reports could not be read: ${error.message}`)
    if (!data) break
    after = data.project_id
    apps.push({ projectId: data.project_id, oldest: data.created_at })
  }
  return apps.sort((a, b) => a.oldest.localeCompare(b.oldest))
}

/** Start what fits into each team's included diagnoses, or under a raised cap, oldest first. Returns how many started. */
export async function releaseHeldReports(db: Db, start: StartDiagnosis = startDiagnosis): Promise<number> {
  const waiting = (await appsWithHeld(db)).map((a) => a.projectId)
  const done = new Set<string>()
  let started = 0
  const stopAt = Date.now() + MAX_MS
  for (const projectId of waiting) {
    if (started >= PER_RUN || Date.now() > stopAt) break
    if (done.has(projectId)) continue
    const quota = await readDiagnosisQuota(db, projectId)
    // Already logged where it failed; the next run reads it again.
    if ('unavailable' in quota) continue

    // The whole team at once: its apps share the count.
    let apps = waiting.filter((id) => id === projectId || quota.projectIds.includes(id))
    for (const id of apps) done.add(id)

    // Free and used up: only an app with its own AI key goes on, and for that one there is no limit.
    let used: number | null = quota.input.used
    const now = decideDiagnosisQuota(quota.input)
    if (now.reason === 'NO_SUBSCRIPTION_OVER_FREE') {
      const own = await Promise.all(apps.map((id) => projectHasOwnLlmKey(db, id)))
      apps = apps.filter((_, i) => own[i])
      used = null
    }
    if (apps.length === 0) continue

    let rows = held(db, HELD_COLUMNS).in('project_id', apps)
    if (now.overage) rows = rows.eq('processing_error', CAP_MARKER).gte('created_at', quota.periodStart)
    const { data, error } = await rows
      .order('created_at', { ascending: true })
      .limit(Math.min(PER_TEAM, PER_RUN - started))
    if (error) {
      log.error('waiting reports of a team could not be read', { projectId, err: errorForLog(error) })
      continue
    }
    for (const row of (data ?? []) as HeldRow[]) {
      if (Date.now() > stopAt) break
      if (used !== null) {
        const verdict = decideDiagnosisQuota({ ...quota.input, used })
        if (!verdict.allowed) break
        // The included diagnoses ran out during this run.
        if (verdict.overage && !(row.processing_error === CAP_MARKER && Date.parse(row.created_at) >= Date.parse(quota.periodStart))) continue
      }
      if ((await release(db, row, start)) !== 'started') continue
      started++
      if (used !== null) used++
    }
  }
  return started
}
