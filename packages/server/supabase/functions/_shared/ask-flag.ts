/**
 * FILE: packages/server/supabase/functions/_shared/ask-flag.ts
 * PURPOSE: Whether "Ask for changes" continues a pull request in this app
 *          (MB-007, release flag ask_continues_pr). Any app's admin can choose
 *          "Get Mushi changes first", so ring 0 alone is not the owner's own
 *          apps: until the flag is for everyone, the app must be an
 *          operator's too. Fails closed: asking then closes the pull request,
 *          as before, and the dialog says so.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { isOperatorProject } from './operator-gate.ts'
import { releaseFlagOn, releaseFlagStage } from './rollout.ts'

const ASK_FLAG = 'ask_continues_pr'

export async function asksContinuePr(db: SupabaseClient, projectId: string): Promise<boolean> {
  try {
    if (!(await releaseFlagOn(db, projectId, ASK_FLAG))) return false
    return (await releaseFlagStage(db, ASK_FLAG)) === 'everyone' || (await isOperatorProject(db, projectId))
  } catch {
    return false
  }
}
