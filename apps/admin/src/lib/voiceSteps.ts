/**
 * FILE: apps/admin/src/lib/voiceSteps.ts
 * PURPOSE: How far a voice request has come, as steps (StepLine): what was heard, the report, and for a
 *          request to change something your yes and the draft fix. Only what the session itself proves: a
 *          draft fix is done when there is a link to it, not when its status says somebody was told, for
 *          "told" is also what a failed fix ends with.
 */

import { effectiveVoiceStatus, type VoiceSession } from './voiceIntake'
import type { LineStep } from '../components/signal/StepLine'

export function voiceSteps(s: VoiceSession, now = Date.now()): LineStep[] {
  const status = effectiveVoiceStatus(s, now)
  const heard = Boolean(s.transcript?.trim())
  const failed = status === 'failed'
  const steps: LineStep[] = [
    { id: 'heard', label: 'Heard', ...(heard ? { status: 'passed' as const } : failed ? { status: 'failed' as const } : { status: 'running' as const }) },
  ]
  if (status === 'refused') return [...steps, { id: 'report', label: 'Report', status: 'failed', word: 'Refused' }]
  steps.push({
    id: 'report',
    label: 'Report',
    ...(s.report_id ? { status: 'passed' as const } : heard && failed ? { status: 'failed' as const } : heard ? { status: 'running' as const } : { status: 'idle' as const, word: 'Not reached' }),
  })
  if (s.action !== 'open_draft_pr') return steps

  const said = Boolean(s.confirmed_at) || ['confirmed', 'dispatched', 'notified', 'ended'].includes(status)
  steps.push({
    id: 'yes',
    label: 'Your yes',
    ...(status === 'awaiting_confirm'
      ? { status: 'waiting' as const, word: 'Waits for you' }
      : said
        ? { status: 'passed' as const, at: s.confirmed_at }
        : status === 'cancelled'
          ? { status: 'cancelled' as const, word: 'You said no' }
          : status === 'expired'
            ? { status: 'cancelled' as const, word: 'Too late' }
            : { status: 'idle' as const, word: 'Not reached' }),
  })
  steps.push({
    id: 'fix',
    label: 'Draft fix',
    ...(s.pr_url
      ? { status: 'passed' as const }
      : said && failed
        ? { status: 'failed' as const }
        : status === 'ended'
          ? { status: 'idle' as const, word: 'Ended without a link' }
          : said
            ? { status: 'running' as const }
            : { status: 'idle' as const, word: 'Not reached' }),
  })
  return steps
}
