/**
 * @vitest-environment jsdom
 *
 * No machine of ours on the board (2026-12-23, live console): mushi-mushi's tests run on GitHub's
 * machines, and "No machine has reported in" read as a fault. A machine says its own state in a word, so there is no key.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CiJob } from '../../lib/ciTypes'
import { ciOverviewFixture } from './__fixtures__/ciOverview'
import { CiStatusBoard } from './CiStatusBoard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const base = ciOverviewFixture()
const done = base.jobs.find((j) => j.id === 'j7')!

function board(jobs: Array<Partial<CiJob>>, hosts: typeof base.hosts = [], groupByApp = false) {
  const overview = { ...base, hosts, jobs: jobs.map((j, i) => ({ ...done, id: `x${i}`, runnerName: null, ...j })) }
  act(() => root.render(createElement(MemoryRouter, null, createElement(CiStatusBoard, { overview, groupByApp }))))
  return { line: host.querySelector('[data-testid="ci-no-machines"]')?.textContent, machines: [...host.querySelectorAll('[data-testid^="ci-machine-lane-"]')].map((m) => /running|idle|offline/.exec(m.textContent!)?.[0]) }
}

const GITHUB: Partial<CiJob> = { runnerKind: 'github_hosted', runnerName: 'GitHub Actions 2', labels: ['ubuntu-latest'] }

describe('the machines section with no machine on it', () => {
  it("says where the tests run when every job is GitHub's, and shows none", () => {
    expect(board([GITHUB, { runnerKind: 'unknown', labels: ['ubuntu-latest'] }])).toEqual({ line: "This app's tests run on GitHub's machines.", machines: [] })
    expect(board([GITHUB], [], true).line).toBe("These apps' tests run on GitHub's machines.")
  })

  it('says no machine has reported in only when a job asks for ours', () => {
    const asks = { runnerKind: 'unknown', labels: ['self-hosted', 'linux'] } as const
    expect(board([GITHUB, { ...asks, labels: [...asks.labels] }])).toEqual({ line: 'No machine has reported in.', machines: [] })
    expect(board([{ runnerKind: 'unknown', labels: ['kensaurus-local'] }]).line).toBe('No machine has reported in.')
  })

  it('claims neither when no job says, and a machine that is shown says its own state', () => {
    expect(board([]).line).toBe('No recent job to show a machine for.')
    expect(board([GITHUB], base.hosts)).toEqual({ line: undefined, machines: base.hosts.map(() => expect.any(String)) })
  })
})
