/** @vitest-environment jsdom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'

const role = vi.hoisted(() => ({ canEditProject: true }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => role }))

import { DriftPane } from './design/DriftPane'
import { ReadOnlyLine } from './ReadOnlyLine'

type DriftPaneProps = Parameters<typeof DriftPane>[0]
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
    const drift = {
      projectId: 'p1', deviance: { latest: null, trend: [], topFindings: [] }, rules: [], files: 0, running: false, runFirst: true,
      settings: { data: null, loading: false, error: null, reload: () => {} }, onRules: () => {}, notice: null,
    } as unknown as DriftPaneProps
    const pane = (over: Partial<DriftPaneProps>) => text(<MemoryRouter><DriftPane {...drift} {...over} /></MemoryRouter>)
    expect(pane({ onRun: () => {} })).toContain('Check for drift')
    expect(pane({})).not.toContain('Check for drift')
  })
})
