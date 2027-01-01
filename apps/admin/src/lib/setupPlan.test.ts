import { describe, expect, it } from 'vitest'
import { firstSetupRequest } from './setupPlan'

describe('the request for an app that is not set up yet', () => {
  it('names the second file of a Next.js app, without which no button shows', () => {
    const text = firstSetupRequest('p1')
    expect(text).toContain('In Next.js, wrap {children} in app/layout.tsx with the new <Providers>')
    expect(text).toContain('the button does not show until you do this')
    // With the code step, before the agent is asked to restart.
    expect(text.indexOf('app/layout.tsx')).toBeLessThan(text.indexOf('2. So that you can use'))
  })
})
