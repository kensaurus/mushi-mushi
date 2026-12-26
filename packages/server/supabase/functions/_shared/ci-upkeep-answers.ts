/**
 * FILE: packages/server/supabase/functions/_shared/ci-upkeep-answers.ts
 * PURPOSE: What people said about the finds of ci_upkeep, and what follows from it (ADR 0162): a rule that is not
 *          useful in more than 10 % of at least 20 answers switches itself off, and only a person switches it on
 *          again. Counted per organization, so one organization does not decide for another.
 *
 * Pure: no database, no network.
 */

import type { CiFindRule } from './ci-upkeep-rules.ts'

/** With a version: raise it when a rule changes what it finds, and its answers start again. */
export const CI_RULE_ID: Record<CiFindRule, string> = {
  tiny_job: 'tiny_job@1',
  repeated_on_main: 'repeated_on_main@1',
  often_red: 'often_red@1',
  time_limit: 'time_limit@1',
}
export const CI_RULES = Object.keys(CI_RULE_ID) as CiFindRule[]

const RULE_OFF = { answers: 20, notUsefulShare: 0.1 } as const

export interface CiAnswerRow {
  rule: string
  answer: 'useful' | 'not_useful' | 'rule_on'
  answered_at: string
}

export interface RuleStanding {
  rule: CiFindRule
  /** Since a person switched it on last, or ever. */
  answers: number
  notUseful: number
  off: boolean
}

export function ruleStandings(rows: readonly CiAnswerRow[]): RuleStanding[] {
  return CI_RULES.map((rule) => {
    const own = rows.filter((r) => r.rule === CI_RULE_ID[rule])
    const since = Math.max(0, ...own.filter((r) => r.answer === 'rule_on').map((r) => Date.parse(r.answered_at)))
    const said = own.filter((r) => r.answer !== 'rule_on' && Date.parse(r.answered_at) > since)
    const notUseful = said.filter((r) => r.answer === 'not_useful').length
    return { rule, answers: said.length, notUseful, off: said.length >= RULE_OFF.answers && notUseful / said.length > RULE_OFF.notUsefulShare }
  })
}
