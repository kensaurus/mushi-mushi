/**
 * `MushiRN.getInstance()` reaches the mounted provider's SDK from code outside
 * the React tree. This package has no React renderer for Node, so the hooks
 * are plain stand-ins and the test runs the provider's effects itself.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as ReactModule from 'react'
import type { ReactElement } from 'react'

const { effects } = vi.hoisted(() => ({ effects: [] as Array<() => unknown> }))

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof ReactModule>()
  const hooks = {
    useState: (init: unknown) => [typeof init === 'function' ? (init as () => unknown)() : init, () => undefined],
    useRef: (init: unknown) => ({ current: init }),
    useMemo: (make: () => unknown) => make(),
    useCallback: (fn: unknown) => fn,
    useEffect: (run: () => unknown) => { effects.push(run) },
  }
  return { ...real, default: real, ...hooks }
})
vi.mock('react-native', () => ({
  Dimensions: { get: () => ({ width: 375, height: 812 }) },
  StyleSheet: { create: (styles: unknown) => styles },
  Platform: { OS: 'ios' },
}))

import { MushiProvider, MushiRN, type MushiRNInstance } from '../index'

/** Runs a provider's effects that register its instance; the rest (capture, config, queue) stays off. */
function mount(): { value: MushiRNInstance; unmount: () => void } {
  effects.length = 0
  const element = (MushiProvider as (p: object) => ReactElement<{ value: MushiRNInstance }>)({ projectId: 'p1', apiKey: 'k', children: null })
  const register = effects.filter((run) => String(run).includes('registerRNInstance'))
  expect(register).toHaveLength(1)
  return { value: element.props.value, unmount: register[0]() as () => void }
}

afterEach(() => vi.unstubAllGlobals())

describe('MushiRN.getInstance()', () => {
  it('is the instance useMushi() returns while the provider is mounted, and null before and after', () => {
    expect(MushiRN.getInstance()).toBeNull()
    const app = mount()
    expect(MushiRN.getInstance()).toBe(app.value)
    expect(typeof MushiRN.getInstance()?.identify).toBe('function')
    app.unmount()
    expect(MushiRN.getInstance()).toBeNull()
  })

  it('stays with the first of two providers, and warns in development', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.stubGlobal('__DEV__', true)
    const first = mount()
    const second = mount()
    expect(MushiRN.getInstance()).toBe(first.value)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Render only one MushiProvider'))
    second.unmount()
    expect(MushiRN.getInstance()).toBe(first.value)
    first.unmount()
    expect(MushiRN.getInstance()).toBeNull()
  })
})
