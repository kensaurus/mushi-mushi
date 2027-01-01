/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/NextStep.test.tsx
 * PURPOSE: A page with no data shows the setup step it lacks, by the name Home and Set up use, else its own empty
 *          words; and every setup list marks the same step (nextSetupStepId).
 */

import { act, createElement, Fragment, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SetupProject, SetupStep, SetupStepId } from '../lib/useSetupStatus'

const state = vi.hoisted(() => ({
  project: null as SetupProject | null,
}))

vi.mock('../lib/useSetupStatus', () => ({
  useSetupStatus: () => {
    const project = state.project
    const byId = new Map(project?.steps.map((s) => [s.id, s]) ?? [])
    return {
      data: null,
      loading: false,
      error: null,
      reload: () => {},
      hasAnyProject: project !== null,
      activeProject: project,
      selectors: {},
      isStepIncomplete: (id: SetupStepId) => !byId.get(id)?.complete,
      getStep: (id: SetupStepId) => byId.get(id) ?? null,
    }
  },
}))
vi.mock('./ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))

import { NextStep } from './NextStep'
import { SetupChecklist } from './SetupChecklist'
import { nextSetupStepId } from '../lib/setupGuideSteps'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function step(id: SetupStepId, complete: boolean, required = true): SetupStep {
  return { id, label: `Label ${id}`, description: `Why ${id}`, complete, required, cta_to: `/go/${id}`, cta_label: `Do ${id}` }
}

function project(steps: SetupStep[], extra: Partial<SetupProject> = {}): SetupProject {
  const required = steps.filter((s) => s.required)
  return {
    project_id: 'p1',
    project_name: 'Acme',
    project_slug: 'acme',
    created_at: '2026-10-01T00:00:00.000Z',
    steps,
    required_total: required.length,
    required_complete: required.filter((s) => s.complete).length,
    total: steps.length,
    complete: steps.filter((s) => s.complete).length,
    done: required.every((s) => s.complete),
    report_count: 3,
    fix_count: 2,
    merged_fix_count: 0,
    ...extra,
  }
}

const SET_UP = project([step('project_created', true), step('api_key_generated', true), step('sdk_installed', true), step('github_connected', true, false)])
describe('NextStep', () => {
  let container: HTMLDivElement
  let root: Root

  function render(...children: ReactNode[]) {
    act(() =>
      root.render(
        createElement(MemoryRouter, { initialEntries: ['/reports'] }, createElement(Fragment, null, ...children)),
      ),
    )
  }

  beforeEach(() => {
    state.project = SET_UP
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    window.localStorage.clear()
  })

  const missing = (requires: Array<SetupStepId | 'project'>) => createElement(NextStep, { requires, emptyTitle: 'No fixes yet' })

  it('shows the missing step by the name Home and Set up use, with its button', () => {
    state.project = project([...SET_UP.steps.filter((s) => s.id !== 'github_connected'), step('github_connected', false, false)])
    render(missing(['github_connected']))
    expect(container.textContent).toContain('Connect GitHub')
    expect(container.querySelector('a[href="/go/github_connected"]')).not.toBeNull()
  })

  it('with nothing missing it is just the page\'s empty words', () => {
    render(missing(['github_connected']))
    expect(container.textContent).toBe('No fixes yet')
  })

  it('asks for the first app when there is none', () => {
    state.project = null
    render(missing(['project']))
    expect(container.textContent).toContain('No apps yet')
    expect(container.textContent).toContain('Add your first app')
  })

  it('the checklist marks the step the setup guide marks, prerequisites first', () => {
    // Out of chain order: the SDK row comes first, but it needs the API key.
    const p = project([step('project_created', true), step('sdk_installed', false), step('api_key_generated', false)])
    expect(nextSetupStepId(p)).toBe('api_key_generated')
    render(createElement(SetupChecklist, { project: p, mode: 'wizard' }))
    const marked = Array.from(container.querySelectorAll('li')).filter((li) => /do this next/i.test(li.textContent ?? ''))
    expect(marked).toHaveLength(1)
    // The checklist shows known steps in plain words (lib/setupStepWords.ts, 2026-11-11).
    expect(marked[0].textContent).toContain('Make an app key')
  })
})
