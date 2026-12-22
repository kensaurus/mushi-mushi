/**
 * The floating button keeps its edge when the screen changes shape, and a
 * draggable one still opens the form on a tap (its press handlers used to
 * replace the drag handlers, so neither a tap nor a snap worked).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ReactModule from 'react'
import type { ReactElement } from 'react'

const { pan } = vi.hoisted(() => ({ pan: { config: null as null | Record<string, (e: unknown, g: { dx: number; dy: number }) => unknown> } }))

vi.mock('react', async (original) => ({
  ...(await original<typeof ReactModule>()),
  useRef: (current: unknown) => ({ current }),
  useCallback: (fn: unknown) => fn,
  useEffect: (run: () => unknown) => void run(),
}))

vi.mock('react-native', () => {
  const animation = (value: { setValue(v: number): void }, to: { toValue: number }) => ({ start: () => value.setValue(to.toValue) })
  return {
    Animated: {
      View: 'Animated.View',
      Text: 'Animated.Text',
      Value: class {
        constructor(public value: number) {}
        setValue(v: number) { this.value = v }
        stopAnimation() {}
      },
      spring: animation,
      add: () => 0,
      multiply: () => 0,
    },
    PanResponder: {
      create: (config: typeof pan.config) => {
        pan.config = config
        return { panHandlers: { fromPanResponder: true } }
      },
    },
    StyleSheet: { create: <T,>(styles: T) => styles },
    Platform: { OS: 'ios' },
    Dimensions: { get: () => ({ width: 390, height: 844 }) },
    useColorScheme: () => 'light',
    useWindowDimensions: () => ({ width: 390, height: 844 }),
  }
})

import { MushiFloatingButton, fabXAfterResize } from '../components/MushiFloatingButton'

const render = (onPress: () => void, draggable = false) =>
  (MushiFloatingButton({ onPress, config: { draggable } }) as ReactElement<Record<string, unknown>>).props
const left = (props: Record<string, unknown>) => ((props.style as Array<{ left?: { value: number } }>)[1].left!).value

describe('MushiFloatingButton', () => {
  beforeEach(() => { pan.config = null })

  it('keeps its distance to the nearest edge when the screen changes shape', () => {
    expect(fabXAfterResize(326, 390, 844)).toBe(780) // right edge, portrait to landscape
    expect(fabXAfterResize(780, 844, 390)).toBe(326) // and back
    expect(fabXAfterResize(12, 390, 844)).toBe(12) // left edge stays left
    expect(fabXAfterResize(300, 390, 60)).toBeGreaterThanOrEqual(0)
  })

  it('is a named button that a tap or a screen reader can press', () => {
    const onPress = vi.fn()
    const props = render(onPress)
    expect(props).toMatchObject({ accessible: true, accessibilityRole: 'button', accessibilityLabel: 'Report Issue' })
    expect((props.onStartShouldSetResponder as () => boolean)()).toBe(true)
    ;(props.onResponderRelease as () => void)()
    ;(props.onAccessibilityAction as () => void)()
    expect(onPress).toHaveBeenCalledTimes(2)
  })

  it('draggable: a tap opens the form, a drag only moves it to the edge', () => {
    const onPress = vi.fn()
    const props = render(onPress, true)
    expect(props.fromPanResponder).toBe(true)
    expect(props).not.toHaveProperty('onResponderRelease')

    const still = { dx: 0, dy: 0 }
    pan.config!.onPanResponderGrant({}, still)
    pan.config!.onPanResponderRelease({}, still)
    expect(onPress).toHaveBeenCalledTimes(1)

    const far = { dx: -300, dy: -100 }
    pan.config!.onPanResponderGrant({}, far)
    pan.config!.onPanResponderMove({}, far)
    pan.config!.onPanResponderRelease({}, far)
    expect(onPress).toHaveBeenCalledTimes(1)
    expect(left(props)).toBe(12)
  })
})
