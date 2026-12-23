/**
 * FILE: packages/server/supabase/functions/_shared/skill-intake.ts
 * PURPOSE: Two checks before skill-sync stores a skill (ADR 0154).
 *
 *   - A skill's text becomes an agent's instructions, so the AI scan reads it
 *     first. A fact with high severity keeps the new text out; the version
 *     stored before stays, and the source's sync message says why.
 *   - Mushi Mushi's own GitHub token can read repos the app's team cannot. A
 *     private repo is read only when the app's own GitHub connection can read it.
 */
import { AI_RULES, scanAiFiles } from './ai-scan/core.ts'

/** Why this SKILL.md is not stored, or null. The path is normalised: a nested catalog folder is still a skill. */
export function skillHoldReason(slug: string, text: string): string | null {
  const hit = scanAiFiles([{ path: `.claude/skills/${slug}/SKILL.md`, text }]).findings.find(
    (f) => f.severity === 'high' && !AI_RULES[f.ruleId].guess,
  )
  return hit ? `not stored, line ${hit.line}: ${AI_RULES[hit.ruleId].title}` : null
}

type RepoRead = (token: string | null) => Promise<{ status: number; private?: boolean }>

/** Throws when a repo is private and the app's own connection cannot read it. */
export async function assertSkillRepoReadable(input: {
  platformToken: string | null
  read: RepoRead
  /** The app's own GitHub token, never Mushi Mushi's. */
  appToken: () => Promise<string | null>
}): Promise<void> {
  // Without the platform token GitHub itself hides private repos.
  if (!input.platformToken) return
  const seen = await input.read(input.platformToken)
  // A failed read is reported by the commit lookup that follows, with GitHub's own words.
  if (seen.status !== 200) return
  if (seen.private === false) return
  const token = await input.appToken()
  if (token && (await input.read(token)).status === 200) return
  throw new Error('This repo is private. Connect GitHub for this app with access to it, then sync again.')
}
