/**
 * FILE: slack-close-stops-work.test.ts
 * PURPOSE: Resolve / Dismiss on a Slack report card stops the fix still
 *          running on the report, the same way the console's close does
 *          (ADR 0104): local worker run, worker queues, and a cloud fix,
 *          with the vendor stop for a running cloud agent. Each stopped run
 *          is audited, and the reply in Slack says what was stopped.
 *
 *          index.ts imports Deno globals, so the wiring is asserted at the
 *          source level, like slack-interaction-thread-channel.test.ts.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const SOURCE = readFileSync(resolve(__dirname, '../../supabase/functions/slack-interactions/index.ts'), 'utf8')

/** The body of finishStatusTransition, the function behind both card buttons. */
const FINISH = (() => {
  const start = SOURCE.indexOf('async function finishStatusTransition(')
  const end = SOURCE.indexOf('\nfunction ephemeral(', start)
  return start >= 0 && end > start ? SOURCE.slice(start, end) : ''
})()

describe('Slack card close stops the running fix', () => {
  it('finds finishStatusTransition (sanity check on the source parse)', () => {
    expect(FINISH).toContain('applyReportStatusTransition(')
  })

  it('stops the work only when the change closed an open report', () => {
    expect(FINISH).toMatch(/if \(result\.ok && result\.changed && closesReport\(result\.previousStatus, result\.storedStatus\)\)/)
    expect(FINISH).toMatch(/stopWorkOnClose\(input\.db, \[input\.reportId\], \{[\s\S]*?cancelCloud: cancelCloudAgentAttempt,[\s\S]*?\}\)/)
  })

  it('audits each stopped run as the member the click acts as', () => {
    expect(FINISH).toMatch(/logAudit\(input\.db, s\.projectId, input\.memberId, 'fix_dispatch\.cancelled', 'work_claim', s\.id, \{[\s\S]*?via: 'slack'/)
  })

  it('says what it stopped in the thread and in the reply to the person who clicked', () => {
    expect(FINISH).toMatch(/stopLine = stop \? closeStopMessage\(stop\) : null/)
    expect(FINISH).toMatch(/from Slack\.\$\{stopLine \? ` \$\{stopLine\}` : ''\}/)
    expect(FINISH).toMatch(/The reporter has been notified\.\$\{stopLine \? ` \$\{stopLine\}` : ''\}/)
  })

  it('a click that came second leaves the card and the thread alone and says so (BL-432)', () => {
    expect(FINISH).toContain('const faster = result.ok && !result.changed ? somebodyWasFaster(result.previousStatus) : null')
    expect(FINISH).toContain('if (result.ok && result.changed && cardTs && input.channelId)')
    expect(FINISH).toContain('if (result.ok && result.changed && report.slack_message_ts)')
    expect(FINISH).toContain('text: faster ?? `')
  })
})
