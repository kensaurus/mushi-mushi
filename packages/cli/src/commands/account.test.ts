import { expect, it } from 'vitest'
import { reportsLine } from './account.js'

it('whoami prints the counts of an agent key, and says why an SDK key has none', () => {
  expect(reportsLine({ stats: { total_reports: 42, open_reports: 5 } })).toBe('42 total · 5 open')
  expect(reportsLine({})).toBe('not shown for this key; an agent key with mcp:read shows them')
})
