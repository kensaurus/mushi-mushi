/**
 * FILE: apps/admin/src/lib/settingMarks.ts
 * PURPOSE: Who set each setting that binds Mushi Mushi's agents, and whether that was verified (ADR 0144,
 *          Proposed; owner's review r5, 2026-12-17). GET /v1/admin/projects/:id/setting-marks answers
 *          by key; a key with no mark was never set with a check, so it reads "Not verified".
 *
 *          A change that lets agents do more (more minutes, a lower target, Decide for me on, …) is
 *          refused with 403 PERSON_PROOF_REQUIRED until the person verifies it's them; a change that
 *          lets them do less saves at once. `saveSetting` sends it, asks for the check only on that
 *          refusal, and sends it again. The check is the session's own: nothing extra is sent.
 */

import type { ApiResult } from './apiEnvelope'
import { withPersonProof, type AskForProof } from './personProof'
import { usePageData } from './usePageData'

export interface SettingMark {
  setAt: string
  setBy: 'owner' | 'member' | 'agent' | 'unknown'
  verified: boolean
}

export type SettingMarks = Readonly<Record<string, SettingMark>>

const BY: Readonly<Record<SettingMark['setBy'], string>> = { owner: 'the owner', member: 'a member', agent: 'an agent', unknown: 'someone' }

/**
 * "Set by the owner, verified", "Set by a member, not verified", or "Not verified" for a setting with no
 * mark. `keys`: every part of the setting (a spend limit's columns); the newest mark speaks for it, and
 * it is verified only when every marked part is. Null while the marks are not read (or an older server).
 */
export function settingMarkWords(marks: SettingMarks | null | undefined, keys: readonly string[]): { text: string; verified: boolean; title: string } | null {
  if (!marks) return null
  const found = keys.map((k) => marks[k]).filter((m): m is SettingMark => m != null)
  if (found.length === 0) return { text: 'Not verified', verified: false, title: 'Set before checks existed, or without one.' }
  const newest = [...found].sort((a, b) => Date.parse(b.setAt) - Date.parse(a.setAt))[0]!
  const verified = found.every((m) => m.verified)
  const when = new Date(newest.setAt)
  return {
    text: `Set by ${BY[newest.setBy]}, ${verified ? 'verified' : 'not verified'}`,
    verified,
    title: Number.isFinite(when.getTime()) ? `Last set ${when.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : 'Last set: time not known',
  }
}

/** The app's marks; null while loading, on an older server, or when they could not be read. */
export function useSettingMarks(projectId: string | null): { marks: SettingMarks | null; reload: () => void } {
  const q = usePageData<{ marks: SettingMarks }>(projectId ? `/v1/admin/projects/${projectId}/setting-marks` : null)
  return { marks: q.data?.marks ?? null, reload: q.reload }
}

/**
 * Save a setting that binds agents. Sent as is first: a tightening change saves. A loosening one comes
 * back PERSON_PROOF_REQUIRED, then "Verify it's you" names the change and it is sent again. Null: the
 * person closed the check.
 */
export function saveSetting<R extends ApiResult<unknown>>(ask: AskForProof, change: string, run: () => Promise<R>): Promise<R | null> {
  return withPersonProof(ask, { title: "Verify it's you: let Mushi Mushi do more", action: 'let Mushi Mushi do more on its own', items: [change], gate: true }, () => run(), { upfront: false })
}
