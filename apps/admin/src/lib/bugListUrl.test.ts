import { describe, expect, it } from 'vitest'
import { bugListPath, openBugPath } from './bugListUrl'

const APP = '450e6ba8-cf2b-4841-bb38-08141e1ebe77'

describe('the addresses of Bugs', () => {
  it('keeps the list’s filters while a bug is open, and drops what belonged to one moment', () => {
    expect(openBugPath('b1', 'severity=high&q=pay&preview=b2&import=sentry', APP)).toBe(`/reports/b1?severity=high&q=pay&project=${APP}`)
    expect(bugListPath('severity=high&view=reporter&file=1')).toBe('/reports?severity=high')
  })

  it('is the plain address when there is nothing to keep', () => {
    expect(openBugPath('b1', '')).toBe('/reports/b1')
    expect(bugListPath('preview=b2')).toBe('/reports')
  })
})
