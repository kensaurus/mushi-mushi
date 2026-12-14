import { describe, expect, it } from 'vitest'
import { slackToDiscordMarkdown } from '../../supabase/functions/_shared/slack.ts'

// Owner, 2026-12-14: Discord showed "<https://…|View run>" as raw text on QA recoveries.
describe('slackToDiscordMarkdown', () => {
  it('turns Slack links and bold into Discord markdown', () => {
    expect(slackToDiscordMarkdown('🟢 QA story *Checkout* recovered. <https://x.test/run/1|View run>')).toBe(
      '🟢 QA story **Checkout** recovered. [View run](https://x.test/run/1)',
    )
  })

  it('leaves text already in Discord form, and arithmetic, alone', () => {
    expect(slackToDiscordMarkdown('**Checkout** [View run](https://x.test)')).toBe('**Checkout** [View run](https://x.test)')
    expect(slackToDiscordMarkdown('2 * 3 * 4')).toBe('2 * 3 * 4')
    expect(slackToDiscordMarkdown('a*b*c')).toBe('a*b*c')
  })
})
