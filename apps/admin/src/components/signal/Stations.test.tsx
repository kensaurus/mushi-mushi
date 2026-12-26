/** @vitest-environment jsdom */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Stations, type Station } from './Stations'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const station = (step: string, status: Station['status'], over: Partial<Station> = {}): Station => ({
  id: `at-${step}`, step, label: step, summary: `how ${step} stands`, status, verb: 'Open', open: false, done: status === 'passed', onToggle: () => {}, body: () => `${step} controls`, ...over,
})
const joints = () => [...host.querySelectorAll('[data-joint]')].map((j) => j.getAttribute('data-joint'))

describe('Stations', () => {
  it('draws the line solid up to the step to do, and open after it', () => {
    act(() => root.render(<Stations label="Wire up" stations={[station('app', 'passed'), station('key', 'waiting', { current: true }), station('button', 'idle'), station('report', 'idle')]} />))
    expect(joints()).toEqual(['done', 'ahead', 'ahead'])
    expect(host.querySelector('[aria-current="step"]')?.textContent).toContain('2. key')
  })

  it('a finished later step does not draw the way before it as done', () => {
    act(() => root.render(<Stations label="Connect" stations={[station('app', 'passed'), station('editor', 'waiting'), station('code', 'passed')]} />))
    expect(joints()).toEqual(['done', 'ahead'])
  })

  it('draws the line under the steps only while one is open', () => {
    const lines = () => [...host.querySelectorAll('button')].map((b) => /@3xl:border-(fg|edge-subtle|transparent)/.exec(b.className)?.[1])
    act(() => root.render(<Stations label="Connect" stations={[station('app', 'passed', { open: true }), station('editor', 'waiting')]} />))
    expect(lines()).toEqual(['fg', 'edge-subtle'])
    act(() => root.render(<Stations label="Connect" stations={[station('app', 'passed'), station('editor', 'waiting')]} />))
    expect(lines()).toEqual(['transparent', 'transparent'])
  })

  it('mounts only the open step, and says so on its button', () => {
    const onToggle = vi.fn()
    act(() => root.render(<Stations label="Connect" stations={[station('app', 'passed', { onToggle }), station('editor', 'waiting', { open: true })]} />))
    expect(host.textContent).toContain('editor controls')
    expect(host.textContent).not.toContain('app controls')
    const [app, editor] = [...host.querySelectorAll('button')]
    expect([app!.getAttribute('aria-expanded'), editor!.getAttribute('aria-expanded')]).toEqual(['false', 'true'])
    expect(document.getElementById(editor!.getAttribute('aria-controls')!)?.textContent).toBe('editor controls')
    act(() => app!.click())
    expect(onToggle).toHaveBeenCalledOnce()
  })
})
