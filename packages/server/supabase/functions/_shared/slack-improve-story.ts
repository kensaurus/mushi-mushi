/**
 * FILE: packages/server/supabase/functions/_shared/slack-improve-story.ts
 * PURPOSE: What the "Improve with AI" button on a failed test's Slack card does:
 *          it improves that one test, within the project's daily limits, and the
 *          answer says what really happened.
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { escapeMrkdwn } from './chat-text.ts'
import { claimImproveRun } from './story-improve.ts'

/** Why the improver kept no new version (pdca-runner's `reason`). */
const REASONS: Record<string, string> = {
  not_eligible: 'it only rewrites tests that were generated from a story, have a script and are not set to manual approval',
  no_recent_failure: 'it has no failed run in the last 24 hours',
  already_improved: 'an improved version already exists in QA Coverage. Delete that one first to get a new try',
  low_confidence: 'the AI was not sure enough that its version fixes the failure',
  secret_detected: 'the AI’s version contained something that looks like a key',
}

/** Starts the improver for one story and returns the text for the person who clicked. */
export async function improveStoryFromSlack(
  db: SupabaseClient,
  storyId: string,
  env: { supabaseUrl: string; serviceKey: string },
): Promise<string> {
  const { data: story, error } = await db.from('qa_stories').select('project_id').eq('id', storyId).maybeSingle()
  const projectId = (story as { project_id?: string } | null)?.project_id
  if (error || !projectId) return ':x: Could not find that test, so nothing was started.'

  const refused = await claimImproveRun(db, projectId)
  if (refused) return `:x: ${escapeMrkdwn(refused.message)}`

  try {
    const res = await fetch(`${env.supabaseUrl}/functions/v1/pdca-runner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.serviceKey}` },
      body: JSON.stringify({ mode: 'qa_story_improve', story_id: storyId, project_id: projectId }),
    })
    const out = await res.json().catch(() => null) as { improved?: number; reason?: string | null; approval?: string | null } | null
    if (!res.ok || !out) return `:x: Could not improve this test — HTTP ${res.status}`
    if (out.improved) {
      return out.approval === 'approved'
        ? ':robot_face: An improved version of this test is in QA Coverage, approved by this test’s automatic mode.'
        : ':robot_face: An improved version of this test is in QA Coverage under "Pending review".'
    }
    const why = out.reason ? REASONS[out.reason] : undefined
    return why
      ? `:information_source: This test was not changed: ${why}.`
      : ':x: The AI could not improve this test. Check the AI keys in Settings, then try again.'
  } catch (err) {
    return `:x: Could not improve this test — ${escapeMrkdwn(String(err))}`
  }
}
