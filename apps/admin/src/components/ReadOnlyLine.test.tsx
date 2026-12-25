/** @vitest-environment jsdom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'

const role = vi.hoisted(() => ({ canEditProject: true }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => role }))

import { DeviancePanel } from './design/DeviancePanel'
import { ReadOnlyLine } from './ReadOnlyLine'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function text(el: React.ReactNode): string {
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() => root.render(el))
  const said = host.textContent ?? ''
  act(() => root.unmount())
  return said
}

describe('what a viewer sees instead of buttons the server refuses', () => {
  it('says who can help, only to someone who may not change the app', () => {
    role.canEditProject = true
    expect(text(<ReadOnlyLine />)).toBe('')
    role.canEditProject = false
    expect(text(<ReadOnlyLine />)).toContain('An owner or admin of your team can give you access.')
  })

  it('a panel without its action shows no button', () => {
    const deviance = { latest: null, history: [], findings: [] } as unknown as Parameters<typeof DeviancePanel>[0]['deviance']
    expect(text(<DeviancePanel deviance={deviance} running={false} runningSince={null} notice={null} onRun={() => {}} compact />)).toContain('Check for drift')
    expect(text(<DeviancePanel deviance={deviance} running={false} runningSince={null} notice={null} compact />)).not.toContain('Check for drift')
  })
})
