import { describe, expect, it } from 'vitest'
import { nextStepLine } from './nextStepLine'

const NO_CODE = "Nothing here names a file to change, so a coding agent usually can't fix this one. If it is a setting or an outage, close it."
const line = (text: string, more?: Parameters<typeof nextStepLine>[1]) => nextStepLine({ line: text }, more)

describe('nextStepLine', () => {
  it("is the server's line", () => {
    expect(line('Copy the fix prompt.')).toBe('Copy the fix prompt.')
  })

  it('does not say a pull request twice, and keeps a line that is only that', () => {
    expect(line('PR #14 was closed without merging. Copy the prompt.', { clause: 'fix PR #14 closed, not merged' })).toBe('Copy the prompt.')
    expect(line('PR #14 was closed without merging. Copy the prompt.', { clause: 'fix PR #1 closed' })).toContain('PR #14')
    expect(line('PR #14 was closed.', { clause: 'fix PR #14 closed' })).toBe('PR #14 was closed.')
  })

  it('asks to check a weak cause before a fix', () => {
    expect(line('Mushi Mushi found the likely cause. Copy the prompt. No fix was drafted: no repo.', { unsure: true })).toBe('This is the likely cause. Check it before you start a fix. No fix was drafted: no repo.')
  })

  it('with nothing to change says why, after what happened to the fix and not after what the picture shows', () => {
    expect(line('PR #14 was closed without merging. Copy the prompt.', { noCode: true })).toBe(`PR #14 was closed without merging. ${NO_CODE}`)
    expect(line('Mushi Mushi sorted this report but has not diagnosed its cause. Copy the prompt.', { noCode: true })).toBe(NO_CODE)
  })
})
