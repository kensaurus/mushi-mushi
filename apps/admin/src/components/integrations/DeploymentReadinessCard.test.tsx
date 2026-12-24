/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/integrations/DeploymentReadinessCard.test.tsx
 * PURPOSE: The rule and the workflow to copy name the repo's own default branch. With a fixed
 *          "main" they never matched in a repo that ships from another branch.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => api)

import { DeploymentReadinessCard } from './DeploymentReadinessCard'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function textFor(default_branch: string | null): Promise<string> {
  api.apiFetch.mockResolvedValue({ ok: true, data: { repo_url: 'https://github.com/acme/shop', default_branch } })
  await act(async () => {
    root.render(createElement(DeploymentReadinessCard, { projectId: `p-${default_branch}`, githubAppInstalled: true }))
    for (let i = 0; i < 5; i += 1) await Promise.resolve()
  })
  return host.textContent ?? ''
}

describe('DeploymentReadinessCard', () => {
  it("names the repo's own default branch in the rule and in the workflow", async () => {
    const text = await textFor('trunk')
    expect(text).toContain('Protect `trunk` from auto-merging fix PRs')
    expect(text).toContain('branch_name_pattern: trunk')
    expect(text).toContain('branches: [trunk]')
    expect(text).not.toMatch(/\bmain\b/)
  })

  it('quotes a name YAML would read as something else', async () => {
    expect(await textFor('1.0')).toContain('branches: ["1.0"]')
  })

  it('says main only when the branch is not known', async () => {
    expect(await textFor(null)).toContain('branches: [main]')
  })
})
