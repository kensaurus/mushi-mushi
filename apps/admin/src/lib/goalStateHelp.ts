/**
 * FILE: apps/admin/src/lib/goalStateHelp.ts
 * PURPOSE: Two states of an experience goal say nothing about what to do: "Can't tell yet" and
 *          "Measured, no target". This says what is missing and what a person can do about it (often
 *          nothing: the targets are fixed in lib/promiseTiles.ts, and a thin sample only needs time).
 *          Beside the state on Experience goals; the state's own words are unchanged everywhere.
 */

import { restsOnWords, type TileNumber } from './promiseTiles'

export interface GoalStateHelp {
  missing: string
  next: string
}

export function goalStateHelp(n: Pick<TileNumber, 'id' | 'state' | 'n' | 'populationKind' | 'visits' | 'stale'>): GoalStateHelp | null {
  if (n.state === 'no_target') {
    return {
      missing: 'A target is missing. Mushi Mushi has not chosen one for this number, so it cannot say good or bad.',
      next: 'You have nothing to set. Look at whether the number goes up or down.',
    }
  }
  if (n.state !== 'cant_tell') return null
  if (n.stale) {
    return { missing: 'New data is missing. The number is old, so it cannot say how things are today.', next: 'You have nothing to set. The answer comes with the next data.' }
  }
  if (n.id.startsWith('visit_')) {
    return { missing: 'Too few visits were measured to be sure.', next: 'You have nothing to set. The answer comes as more people use your app.' }
  }
  if (n.id === 'ai_vs_hand_regression') {
    return { missing: 'Too few fixes went live and were watched after that.', next: 'You have nothing to set. The answer comes as more fixes go live.' }
  }
  const rests = restsOnWords(n)
  return {
    missing: `Too little was counted to be sure${rests ? ` (${rests})` : ''}. The true share can be above or below the target.`,
    next: 'You have nothing to set. The answer comes as more is counted.',
  }
}
