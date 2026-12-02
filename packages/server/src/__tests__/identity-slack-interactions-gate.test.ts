/**
 * ADR 0093 item 6: every Slack button that changes something checks the
 * linked member before it acts, and runs as that member. index.ts imports
 * Deno globals, so the wiring is asserted at the source level; the checks
 * themselves are tested in identity-slack-link.test.ts and
 * identity-slack-approval.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const SOURCE = readFileSync(resolve(__dirname, '../../supabase/functions/slack-interactions/index.ts'), 'utf8')
const HANDLER = SOURCE.slice(SOURCE.indexOf('Deno.serve('), SOURCE.indexOf('/** Keep the Deno isolate alive'))

/** Each action that changes something, and the call that does it. */
const ACTIONS: Array<{ name: string; call: string }> = [
  { name: 'pause_story', call: 'finishPauseStory(' },
  { name: 'improve_story', call: 'finishImproveStory(' },
  { name: 'reply_reporter (open)', call: 'openReporterReplyModal(' },
  { name: 'reply_reporter (submit)', call: 'submitSlackReporterReply(' },
  { name: 'resolve/dismiss', call: 'finishStatusTransition(' },
  { name: 'voice confirm/cancel', call: 'finishVoiceDecision(' },
  { name: 'dispatch_fix', call: 'finishDispatch(' },
]

describe('slack-interactions: a linked member, or nothing', () => {
  for (const a of ACTIONS) {
    it(`${a.name} is checked before it runs`, () => {
      const at = HANDLER.indexOf(a.call)
      expect(at, a.call).toBeGreaterThan(0)
      // The branch: from the closest action header above the call.
      const branchStart = HANDLER.lastIndexOf('// ── ', at)
      const branch = HANDLER.slice(branchStart, at)
      expect(branch).toMatch(/actAsMember\(|refuseUnlessMember\(/)
      expect(branch).toMatch(/return (refused|ephemeral\(gate\.refusal\)|new Response\(JSON\.stringify\(\{ response_action: 'errors')/)
    })
  }

  it('approve / decline go through the member check in decideApprovalFromSlack', () => {
    expect(HANDLER).toMatch(/actionKind === APPROVE_ACTION \|\| actionKind === DECLINE_ACTION/)
    expect(SOURCE).toMatch(/decideApprovalFromSlack\(/)
  })

  it('a dispatch runs as the member, with the membership check on', () => {
    expect(SOURCE).not.toMatch(/skipMembershipCheck: true/)
    expect(SOURCE).not.toMatch(/requestedBy: null/)
    expect(SOURCE).toMatch(/requestedBy: input\.memberId/)
  })

  it('resolve/dismiss and voice record the member', () => {
    expect(SOURCE).toMatch(/actor: \{ kind: 'slack', id: input\.slackUser, userId: input\.memberId \}/)
    expect(SOURCE).toMatch(/const actor = input\.memberId/)
  })

  it('writes an audit row with the member id before acting', () => {
    const fn = SOURCE.slice(SOURCE.indexOf('async function actAsMember('))
    expect(fn.indexOf("logAudit(db, projectId, member.userId, 'slack.action'")).toBeGreaterThan(0)
  })
})
