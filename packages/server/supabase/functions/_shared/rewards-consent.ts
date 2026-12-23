/**
 * FILE: packages/server/supabase/functions/_shared/rewards-consent.ts
 * PURPOSE: What a person answered about rewards. The one place that reads
 *          end_users.opted_in_to_rewards: alone it does not say whether
 *          anybody was asked, so a yes counts only with a time and the
 *          version of the text they answered.
 *
 *            yes      activity is recorded and earns points
 *            no       nothing is recorded and nothing earns points, reports too
 *            unasked  only the reports they send earn points
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

export type RewardsAnswer = 'yes' | 'no' | 'unasked'

export interface RewardsConsentRow {
  opted_in_to_rewards?: boolean | null
  rewards_consent_at?: string | null
  rewards_consent_text?: string | null
}

export const REWARDS_CONSENT_COLUMNS = 'opted_in_to_rewards, rewards_consent_at, rewards_consent_text'

/** Pure. */
export function rewardsAnswer(row: RewardsConsentRow | null | undefined): RewardsAnswer {
  if (!row?.rewards_consent_at) return 'unasked'
  if (!row.opted_in_to_rewards) return 'no'
  return row.rewards_consent_text ? 'yes' : 'unasked'
}

/** What somebody who was never asked still earns: points for a report they sent. */
const REPORT_ACTIONS: ReadonlySet<string> = new Set(['report.submitted', 'report.triaged'])

/** Pure: may this action be recorded and earn points for a person with this answer? */
export function mayEarn(answer: RewardsAnswer, action: string): boolean {
  return answer === 'yes' || (answer === 'unasked' && REPORT_ACTIONS.has(action))
}

export interface NewRewardsAnswer {
  granted: boolean
  /** Version of the text they answered. A yes needs one. */
  text: string | null
  sdk: string | null
  how: 'question' | 'app'
}

/**
 * Stores an answer; the time is the server's. `onlyFirst` leaves an answer
 * that is already there alone: an activity batch repeats the yes of its own
 * device, and must not undo a no given on another one.
 * Returns the answer that counts now, or an error message.
 */
export async function saveRewardsAnswer(
  db: SupabaseClient,
  endUserId: string,
  answer: NewRewardsAnswer,
  onlyFirst = false,
): Promise<{ answer: RewardsAnswer; error: null } | { answer: null; error: string }> {
  const now = new Date().toISOString()
  const update = db
    .from('end_users')
    .update({
      opted_in_to_rewards: answer.granted,
      rewards_consent_at: now,
      rewards_consent_text: answer.text,
      rewards_consent_sdk: answer.sdk,
      rewards_consent_how: answer.how,
      updated_at: now,
    })
    .eq('id', endUserId)
  const { data, error } = await (onlyFirst ? update.is('rewards_consent_at', null) : update).select(REWARDS_CONSENT_COLUMNS)
  if (error) return { answer: null, error: error.message }
  const saved = (data as RewardsConsentRow[] | null)?.[0]
  if (saved) return { answer: rewardsAnswer(saved), error: null }
  // Somebody else answered first, or the person is gone.
  const { data: row, error: readErr } = await db.from('end_users').select(REWARDS_CONSENT_COLUMNS).eq('id', endUserId).maybeSingle()
  return readErr ? { answer: null, error: readErr.message } : { answer: rewardsAnswer(row as RewardsConsentRow | null), error: null }
}

/**
 * Did this report come with a no? The SDK sends the device's no with the report itself (`metadata.rewardsAnswer`). Without proof of the person their
 * stored answer stays as it is, but this report earns nothing, now and at triage. It can only take points
 * away from the report it came with, so it needs no proof; any other value changes nothing. A read that
 * fails counts as a no.
 */
export async function reportCameWithNo(db: SupabaseClient, reportId: string): Promise<boolean> {
  const { data, error } = await db.from('reports').select('id').eq('id', reportId).eq('custom_metadata->>rewardsAnswer', 'no').maybeSingle()
  return Boolean(error) || data !== null
}

/**
 * Did the person who sent this report say no to rewards? The report is linked
 * to its person in the background, so an unlinked one is looked up by the id
 * it carries. A read that fails counts as a no: no points rather than points
 * against somebody's answer.
 */
export async function reporterDeclinedRewards(db: SupabaseClient, reportId: string): Promise<boolean> {
  if (await reportCameWithNo(db, reportId)) return true
  const { data: report, error } = await db
    .from('reports')
    .select('end_user_id, reporter_user_id, project_id')
    .eq('id', reportId)
    .maybeSingle()
  if (error) return true
  const row = report as { end_user_id: string | null; reporter_user_id: string | null; project_id: string } | null
  if (!row || (!row.end_user_id && !row.reporter_user_id)) return false
  let query = db.from('end_users').select(REWARDS_CONSENT_COLUMNS)
  if (row.end_user_id) {
    query = query.eq('id', row.end_user_id)
  } else {
    const { data: project, error: projectErr } = await db.from('projects').select('organization_id').eq('id', row.project_id).maybeSingle()
    if (projectErr) return true
    const org = (project as { organization_id?: string | null } | null)?.organization_id
    if (!org) return false
    query = query.eq('organization_id', org).eq('external_user_id', row.reporter_user_id!)
  }
  const { data: person, error: personErr } = await query.maybeSingle()
  return Boolean(personErr) || rewardsAnswer(person as RewardsConsentRow | null) === 'no'
}
