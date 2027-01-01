// ============================================================
// quest-tracker.ts — P3 multi-step goal tracking
//
// Called by the activity ingest route (POST /v1/sdk/activity)
// after points are awarded, for one event after the other, and only for
// events that countsAsQuestStep (reputation.ts) lets through. For each
// event, advances any in-progress quest_progress rows where the next
// step matches the action (and optionally the metadata). An app moves
// its own quests and the team-wide ones (no project_id).
//
// The last step is one database step, complete_quest_once (migration
// 20261224192000): the bonus set on the quest goes into
// end_user_activity in the same transaction that completes it, once per
// completion, and never without a yes to rewards. A repeatable quest is
// completed at most once per person and UTC day. After that:
//   - the person's tier is looked at again;
//   - a `reward.quest_completed` host webhook goes out via
//     dispatchRewardWebhook (_shared/reward-webhooks.ts) when the project
//     has one configured. Reward events never travel the marketplace
//     plugin bus (dispatchPluginEvent) — see the note on MushiEventName in
//     _shared/plugins.ts.
// ============================================================

import { getServiceClient } from './db.ts'
import { dispatchRewardWebhook } from './reward-webhooks.ts'
import { evaluateTier } from './tier-evaluator.ts'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'

const qlog = log.child('quest-tracker')

interface QuestStep {
  action: string
  label: string
  /** Optional subset of metadata keys that must match */
  metadata_match?: Record<string, unknown> | null
}

interface QuestRow {
  id: string
  name: string
  project_id: string | null
  steps: QuestStep[]
  repeatable: boolean
  expires_after_days: number | null
}

interface ProgressRow {
  id: string
  next_step_index: number
  expires_at: string | null
}

function stepMatches(step: QuestStep | undefined, action: string, metadata: Record<string, unknown>): boolean {
  if (!step || step.action !== action) return false
  return Object.entries(step.metadata_match ?? {}).every(([k, v]) => metadata[k] === v)
}

export async function evaluateQuestProgress(opts: {
  endUserId: string
  organizationId: string
  projectId: string
  action: string
  metadata: Record<string, unknown>
}): Promise<void> {
  const db = getServiceClient()
  const { endUserId, organizationId, projectId, action, metadata } = opts

  const { data, error } = await db
    .from('reward_quests')
    .select('id, name, project_id, steps, repeatable, expires_after_days')
    .eq('organization_id', organizationId)
    .eq('enabled', true)
  if (error) return qlog.warn('quests_read_failed', { organizationId, error: errorForLog(error) })
  const quests = ((data ?? []) as QuestRow[]).filter((q) => (!q.project_id || q.project_id === projectId) && q.steps?.length)

  for (const quest of quests) {
    const failed = (what: string, err: unknown) => qlog.warn(what, { questId: quest.id, endUserId, error: errorForLog(err) })

    const { data: running, error: runningErr } = await db
      .from('quest_progress')
      .select('id, next_step_index, expires_at')
      .eq('quest_id', quest.id)
      .eq('end_user_id', endUserId)
      .eq('status', 'in_progress')
      .maybeSingle()
    if (runningErr) { failed('quest_progress_read_failed', runningErr); continue }

    const last = quest.steps.length - 1
    let progress = running as ProgressRow | null

    if (!progress) {
      if (!stepMatches(quest.steps[0], action, metadata)) continue

      if (!quest.repeatable) {
        const { data: done, error: doneErr } = await db
          .from('quest_progress')
          .select('id')
          .eq('quest_id', quest.id)
          .eq('end_user_id', endUserId)
          .eq('status', 'completed')
          .limit(1)
        if (doneErr) { failed('quest_progress_read_failed', doneErr); continue }
        if ((done ?? []).length > 0) continue
      }

      // A quest of one step is completed below like any other, so its row waits at step 0.
      const { data: created, error: createErr } = await db
        .from('quest_progress')
        .insert({
          quest_id: quest.id,
          end_user_id: endUserId,
          organization_id: organizationId,
          next_step_index: last === 0 ? 0 : 1,
          status: 'in_progress',
          ...(quest.expires_after_days
            ? { expires_at: new Date(Date.now() + quest.expires_after_days * 86400 * 1000).toISOString() }
            : {}),
        })
        .select('id, next_step_index, expires_at')
        .single()
      // 23505: the same person started it at the same moment, from another request.
      if (createErr) { if (createErr.code !== '23505') failed('quest_start_failed', createErr); continue }
      progress = created as ProgressRow
      if (last > 0) continue
    } else if (progress.expires_at && new Date(progress.expires_at) < new Date()) {
      const { error: expireErr } = await db.from('quest_progress').update({ status: 'expired' }).eq('id', progress.id).eq('status', 'in_progress')
      if (expireErr) failed('quest_expire_failed', expireErr)
      continue
    }

    const step = progress.next_step_index
    if (!stepMatches(quest.steps[step], action, metadata)) continue

    if (step < last) {
      const { error: stepErr } = await db
        .from('quest_progress')
        .update({ next_step_index: step + 1 })
        .eq('id', progress.id)
        .eq('status', 'in_progress')
        .eq('next_step_index', step)
      if (stepErr) failed('quest_step_failed', stepErr)
      continue
    }

    const { data: result, error: completeErr } = await db.rpc('complete_quest_once', {
      p_progress_id: progress.id,
      p_project_id: projectId,
      p_step: step,
    })
    if (completeErr) { failed('quest_complete_failed', completeErr); continue }
    const outcome = result as { completed: boolean; points: number; reason?: string }
    if (!outcome.completed) { qlog.info('quest_not_completed', { questId: quest.id, endUserId, reason: outcome.reason }); continue }

    await onQuestCompleted({ quest, endUserId, organizationId, points: outcome.points })
  }
}

async function onQuestCompleted(opts: { quest: QuestRow; endUserId: string; organizationId: string; points: number }): Promise<void> {
  const { quest, endUserId, organizationId, points } = opts
  const db = getServiceClient()

  qlog.info('quest_completed', { questId: quest.id, endUserId, points })

  if (points > 0) {
    try {
      await evaluateTier(db, endUserId, organizationId, points)
    } catch (err) {
      qlog.warn('quest_tier_failed', { questId: quest.id, error: errorForLog(err) })
    }
  }

  // Fire host webhook
  try {
    await dispatchRewardWebhook(db, organizationId, {
      event: 'reward.quest_completed',
      end_user_id: endUserId,
      occurred_at: new Date().toISOString(),
      quest_id: quest.id,
      quest_name: quest.name,
      bonus_points: points,
    })
  } catch (err) {
    qlog.warn('quest_webhook_failed', { questId: quest.id, error: errorForLog(err) })
  }
}
