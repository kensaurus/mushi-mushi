/**
 * FILE: packages/server/supabase/functions/_shared/setting-marks.ts
 * PURPOSE: The settings that bind Mushi Mushi's agents, and which way loosens each (ADR 0144, Proposed).
 *          A change that lets agents do more needs a fresh check that a person made it, bound to that
 *          exact change. A change that lets them do less never does: the brake is always one click away.
 *
 * Pure. The check and the stored marks are setting-marks-db.ts.
 */

import type { SettingChange, SettingKey, SettingValue } from './setting-guard.ts'

export const SETTING_KEYS = [
  'attention_budget',
  'backlog_share',
  'promise_target_high',
  'promise_target_other',
  'decide_for_me',
  'merge_without_ci',
  'ready_local_drafts',
  'owner_merges_only',
  'bounty_redemptions',
  'gift_card_budget',
  'north_star_baseline',
  'release_ring',
  'release_flag',
  'ai_budget',
  'upkeep_worker',
] as const satisfies readonly SettingKey[]

/** Settings of the person, not of one app: the same on every app they own. */
const PERSON_SETTINGS: ReadonlySet<SettingKey> = new Set(['attention_budget', 'backlog_share', 'north_star_baseline'])

export function scopeOf(key: SettingKey): 'user' | 'project' {
  return PERSON_SETTINGS.has(key) ? 'user' : 'project'
}

/** A limit where null means "no limit": raising or clearing it loosens. */
const limitLoosens = (from: SettingValue, to: SettingValue) => from !== null && (to === null || Number(to) > Number(from))

/**
 * Release flags that hold fixes back (rollout-flags.ts): turning one off lets more start. Every other
 * flag does more when it is on.
 */
export const HOLDING_FLAGS: ReadonlySet<string> = new Set(['attention_budget', 'pr_check_bug_guards', 'fix_guard_gate'])
/** Who does an app's upkeep jobs (ADR 0161), as one value: "on lane 3". The number of jobs a day is in it, so a check is good for that number only. */
export const upkeepWorkerValue = (on: boolean, runOn: string, jobsPerDay: number) => `${on ? 'on' : 'off'} ${runOn} ${jobsPerDay}`
const STAGE: Readonly<Record<string, number>> = { off: 0, ring0: 1, everyone: 2 }

/** The changes another function sent (setting-guard.ts), or null when any is not one. */
export function parseChanges(raw: unknown): SettingChange[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 20) return null
  const value = (v: unknown): v is SettingValue => v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
  const out: SettingChange[] = []
  for (const r of raw as Array<{ key?: unknown; part?: unknown; from?: unknown; to?: unknown } | null>) {
    const key = SETTING_KEYS.find((k) => k === r?.key)
    if (!r || !key || !value(r.from) || !value(r.to) || (r.part !== undefined && (typeof r.part !== 'string' || !/^[a-z_0-9]{1,48}$/.test(r.part)))) return null
    out.push({ key, ...(r.part ? { part: r.part as string } : {}), from: r.from, to: r.to })
  }
  return out
}

/** Does this change let agents do more? Saving the same value changes nothing. */
export function loosens(c: SettingChange): boolean {
  if (c.from === c.to) return false
  switch (c.key) {
    // No weekly time set means nothing waits.
    case 'attention_budget':
    case 'ai_budget':
      return limitLoosens(c.from, c.to)
    case 'backlog_share':
      return Number(c.to) < Number(c.from)
    // With no target the number reads Needs you, never OK: setting one, or a lower one, loosens.
    case 'promise_target_high':
    case 'promise_target_other':
      return c.to !== null && (c.from === null || Number(c.to) < Number(c.from))
    // Each lets a fix merge with less checked by a person or by CI.
    case 'decide_for_me':
    case 'merge_without_ci':
    case 'ready_local_drafts':
      return c.to === true
    // Anyone but the owner may merge once it is off (loosen-rule.ts says who may turn it off).
    case 'owner_merges_only':
      return c.to === false
    // Testers may spend points on gift cards (ADR 0146).
    case 'bounty_redemptions':
      return c.to === true
    // An app's monthly gift-card budget: 0 pays none, so any raise loosens.
    case 'gift_card_budget':
      return Number(c.to) > Number(c.from)
    // Which app speaks for the users; null goes back to what the data says.
    case 'north_star_baseline':
      return c.to !== null
    // Early access both adds what agents may do and holds some of it back, so neither way is a brake.
    case 'release_ring':
      return true
    // A worker takes jobs by itself. Choosing it loosens also while upkeep is off: the two halves can come one by one.
    case 'upkeep_worker': {
      const [was, now] = [c.from, c.to].map((v) => String(v).split(' '))
      if (now![1] !== 'lane') return false
      return was![1] !== 'lane' || (now![0] === 'on' && (was![0] !== 'on' || !(Number(now![2]) <= Number(was![2]))))
    }
    case 'release_flag': {
      const up = (STAGE[String(c.to)] ?? 2) > (STAGE[String(c.from)] ?? 0)
      return HOLDING_FLAGS.has(c.part ?? '') ? !up : up
    }
  }
}

/** The change as the proof is bound to it, and as the person is shown it. */
export function changeItem(scopeId: string, c: SettingChange): string {
  return `${c.key}${c.part ? `.${c.part}` : ''}:${scopeId}:${JSON.stringify(c.from)}>${JSON.stringify(c.to)}`.slice(0, 200)
}
