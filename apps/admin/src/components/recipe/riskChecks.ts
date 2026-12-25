/**
 * FILE: apps/admin/src/components/recipe/riskChecks.ts
 * PURPOSE: One risk check in words: its mark, its line of cause, and the prompt that fixes it. Pure.
 */

import type { RadarView } from '../../lib/radarTypes'
import { radarBadge, radarErrorSentence } from '../portfolio/portfolioView'
import type { RunStatus } from '../signal/StatusMark'
import { formatRelative } from '../ui/metrics'

export type RiskCheck = RadarView['detectors'][number]

/** Red and amber are both "Not met"; one that could not finish, or is only suspected, is neither. */
export function riskCheckMark(d: Pick<RiskCheck, 'state' | 'findings'>): { status: RunStatus; label: string } {
  if (d.state === 'ok') return { status: 'passed', label: 'OK' }
  if (d.state === 'error') return { status: 'idle', label: 'Could not finish' }
  if (d.state !== 'finding') return { status: 'idle', label: 'Not checked' }
  const { tone } = radarBadge(d)
  return tone === 'neutral' ? { status: 'idle', label: 'Suspected' } : { status: tone === 'danger' ? 'failed' : 'waiting', label: 'Not met' }
}

export function riskCheckCause(d: Pick<RiskCheck, 'state' | 'reason' | 'checkedAt'>): string {
  return d.state === 'error' ? radarErrorSentence(d.checkedAt, formatRelative) : d.reason
}

/** Where a finding is: its file and line. */
export function findingPlace(f: Pick<RiskCheck['findings'][number], 'filePath' | 'line'>): string {
  return f.filePath ? `${f.filePath}${f.line != null ? `:${f.line}` : ''}` : ''
}

/** A check's fix prompt: every finding with its own fix, then the rule. */
export function checkFixPrompt(d: Pick<RiskCheck, 'title' | 'reason' | 'findings'>): string {
  const lines = d.findings.map((f) => `- ${f.message.trim()}${f.filePath ? ` (${findingPlace(f)})` : ''}${f.fix ? `\n  Fix: ${f.fix.trim()}` : ''}`)
  return [
    `Mushi Mushi's risk check "${d.title}" is not met: ${d.reason.trim()}`,
    lines.join('\n'),
    'Fix each one with the smallest change that makes the check pass, keep the existing behaviour, then run the tests.',
  ]
    .filter(Boolean)
    .join('\n\n')
}
