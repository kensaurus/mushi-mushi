import { describe, expect, it } from 'vitest'
import { toLockfileHelperUi } from './useLockfileHelper'

describe('toLockfileHelperUi (ADR 0108)', () => {
  it('maps the server answer to what the console shows', () => {
    expect(toLockfileHelperUi({ state: 'present' })).toEqual({ kind: 'present', repo: undefined })
    expect(toLockfileHelperUi({ state: 'missing', repo: 'o/r' })).toEqual({ kind: 'missing', repo: 'o/r' })
    expect(toLockfileHelperUi({ state: 'pr_opened', prUrl: 'u', prNumber: 3 })).toMatchObject({ kind: 'pr', justOpened: true, prNumber: 3 })
    expect(toLockfileHelperUi({ state: 'pr_open', prUrl: 'u', prNumber: 3 })).toMatchObject({ kind: 'pr', justOpened: false })
  })
})
