import { describe, expect, it } from 'vitest'
import { minimumHint } from './SentryIntakePanel'

// ADR 0076: only the automatic import re-checks the event/user minimum
// (alerts carry no counts; issue webhooks fire once, on creation).
describe('minimumHint', () => {
  it('says plainly that with the automatic import off an issue under the minimum leaves after 14 days', () => {
    expect(minimumHint(false)).toContain('Only the automatic import')
    expect(minimumHint(false)).toContain('leaves after 14 days')
  })

  it('says the import re-checks every 15 minutes when it is on', () => {
    expect(minimumHint(true)).toContain('every 15 minutes')
    expect(minimumHint(true)).not.toContain('leaves after 14 days')
  })
})
