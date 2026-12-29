/**
 * MushiFloatingButton — draggable, repositionable FAB for the Mushi SDK.
 *
 * Supports:
 * - PanResponder drag with tap-vs-drag threshold (6 px)
 * - Clamp to screen bounds with safe-area respect
 * - Optional edge-snap on release (`snapToEdge`)
 * - Persist position to AsyncStorage (opt-in via `persist` config)
 * - Press-in / press-out spring scale animation
 * - Dark/light adaptive colours
 */

import { useRef, useCallback, useEffect, type FC } from 'react'
import {
  Animated,
  PanResponder,
  StyleSheet,
  Platform,
  Dimensions,
  useColorScheme,
  useWindowDimensions,
} from 'react-native'
import { getLocale } from '@mushi-mushi/web/i18n'
import { widgetLocale } from '../locale'
import { mushiPalette, MUSHI_COPY, MUSHI_GEOMETRY } from '@mushi-mushi/core'

/** Shared footprint with web widget; RN keeps a circle for native FAB ergonomics. */
const FAB_SIZE = MUSHI_GEOMETRY.fabSize
const EDGE_PADDING = 12

function getScreenBounds() {
  const { width, height } = Dimensions.get('window')
  return { width, height }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

/** @internal Exported for tests only. After a rotation, fold or split screen: keep the distance to the edge the button was nearest to. */
export function fabXAfterResize(x: number, oldWidth: number, newWidth: number): number {
  const nearRight = x + FAB_SIZE / 2 > oldWidth / 2
  return clamp(nearRight ? newWidth - (oldWidth - x) : x, 0, newWidth - FAB_SIZE)
}

interface MushiFloatingButtonConfig {
  /** Allow the FAB to be dragged. Default: false. */
  draggable?: boolean
  /** Snap FAB to the nearest vertical edge on release. Default: true. */
  snapToEdge?: boolean
  /** Persist FAB position across app restarts via AsyncStorage. Default: false. */
  persist?: boolean
}

export interface MushiFloatingButtonProps {
  onPress: () => void
  position?: 'bottom-right' | 'bottom-left'
  inset?: { bottom?: number; left?: number; right?: number }
  /** Draggable + persist config */
  config?: MushiFloatingButtonConfig
  /** Accent color (hex) — falls back to platform blue */
  accent?: string
  /** Language of the spoken label (`widget.locale`); unset follows the phone. */
  locale?: string
}

const STORAGE_KEY = 'mushi:fab-pos'

async function loadStoredPos(): Promise<{ x: number; y: number } | null> {
  try {
    const AsyncStorage = (
      await import('@react-native-async-storage/async-storage')
    ).default
    const raw = await AsyncStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    return JSON.parse(raw) as { x: number; y: number }
  } catch {
    return null
  }
}

async function storePos(pos: { x: number; y: number }): Promise<void> {
  try {
    const AsyncStorage = (
      await import('@react-native-async-storage/async-storage')
    ).default
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(pos))
  } catch {
    // AsyncStorage unavailable — silently skip
  }
}

export const MushiFloatingButton: FC<MushiFloatingButtonProps> = ({
  onPress,
  position = 'bottom-right',
  inset,
  config,
  accent,
  locale,
}) => {
  const scheme = useColorScheme()
  const dark = scheme === 'dark'
  const draggable = config?.draggable ?? false
  const snapToEdge = config?.snapToEdge ?? true
  const persist = config?.persist ?? false

  const baseBottom = inset?.bottom ?? (Platform.OS === 'ios' ? 50 : 28)
  const baseX =
    position === 'bottom-left'
      ? inset?.left ?? EDGE_PADDING
      : (() => {
          const { width } = getScreenBounds()
          return width - FAB_SIZE - (inset?.right ?? EDGE_PADDING)
        })()

  const scale = useRef(new Animated.Value(1)).current
  const posX = useRef(new Animated.Value(baseX)).current
  const posY = useRef(new Animated.Value(0)).current

  const currentX = useRef(baseX)
  const currentY = useRef(0)
  const isDragging = useRef(false)
  // The pan responder is made once, so it reads the current handler from here.
  const onPressRef = useRef(onPress)
  onPressRef.current = onPress

  const { width: windowWidth, height: windowHeight } = useWindowDimensions()
  const lastWidth = useRef(windowWidth)
  useEffect(() => {
    currentX.current = fabXAfterResize(currentX.current, lastWidth.current, windowWidth)
    currentY.current = clamp(currentY.current, Math.min(0, -(windowHeight - FAB_SIZE - baseBottom - 60)), 0)
    lastWidth.current = windowWidth
    posX.setValue(currentX.current)
    posY.setValue(currentY.current)
  }, [windowWidth, windowHeight, baseBottom, posX, posY])

  // Default to the shared Mushi hanko-red accent (cross-platform coherence)
  // instead of platform blue, so the RN FAB matches the web widget. Hosts can
  // still override via the `accent` prop / console accent.
  const pal = mushiPalette(dark ? 'dark' : 'light')
  const accentColor = accent ?? pal.accent

  useEffect(() => {
    if (!persist) return
    void loadStoredPos().then((pos) => {
      if (!pos) return
      // Saved in another orientation, it may be off this screen.
      const { width, height } = getScreenBounds()
      currentX.current = clamp(pos.x, 0, width - FAB_SIZE)
      currentY.current = clamp(pos.y, Math.min(0, -(height - FAB_SIZE - baseBottom - 60)), 0)
      posX.setValue(currentX.current)
      posY.setValue(currentY.current)
    })
  }, [persist, posX, posY, baseBottom])

  const pressIn = useCallback(() => {
    Animated.spring(scale, {
      toValue: 0.85,
      useNativeDriver: false,
      damping: 15,
      stiffness: 300,
    }).start()
  }, [scale])

  const snapAndPersist = useCallback(
    (x: number, y: number) => {
      const { width, height } = getScreenBounds()
      let snappedX = x
      if (snapToEdge) {
        const midX = width / 2
        snappedX = x + FAB_SIZE / 2 < midX ? EDGE_PADDING : width - FAB_SIZE - EDGE_PADDING
      }
      const clampedX = clamp(snappedX, EDGE_PADDING, width - FAB_SIZE - EDGE_PADDING)
      const clampedY = clamp(y, -(height - FAB_SIZE - baseBottom - 60), 0)
      currentX.current = clampedX
      currentY.current = clampedY
      Animated.spring(posX, {
        toValue: clampedX,
        useNativeDriver: false,
        damping: 18,
        stiffness: 220,
      }).start()
      Animated.spring(posY, {
        toValue: clampedY,
        useNativeDriver: false,
        damping: 18,
        stiffness: 220,
      }).start()
      if (persist) void storePos({ x: clampedX, y: clampedY })
    },
    [snapToEdge, persist, posX, posY, baseBottom],
  )

  const panResponder = useRef(
    draggable
      ? PanResponder.create({
          onStartShouldSetPanResponder: () => true,
          onMoveShouldSetPanResponder: (_, g) =>
            Math.abs(g.dx) > 6 || Math.abs(g.dy) > 6,
          onPanResponderGrant: () => {
            isDragging.current = false
            pressIn()
            posX.stopAnimation()
            posY.stopAnimation()
          },
          onPanResponderMove: (_, g) => {
            if (Math.abs(g.dx) > 6 || Math.abs(g.dy) > 6) {
              isDragging.current = true
              // Suppress scale bounce while dragging
              scale.setValue(1)
            }
            const { width, height } = getScreenBounds()
            const newX = clamp(
              currentX.current + g.dx,
              EDGE_PADDING,
              width - FAB_SIZE - EDGE_PADDING,
            )
            const newY = clamp(
              currentY.current + g.dy,
              -(height - FAB_SIZE - baseBottom - 60),
              0,
            )
            posX.setValue(newX)
            posY.setValue(newY)
          },
          onPanResponderRelease: (_, g) => {
            scale.setValue(1)
            if (isDragging.current) {
              snapAndPersist(currentX.current + g.dx, currentY.current + g.dy)
            } else {
              onPressRef.current()
            }
            isDragging.current = false
          },
        })
      : PanResponder.create({}),
  ).current

  const handlePressOut = useCallback(() => {
    Animated.spring(scale, {
      toValue: 1,
      useNativeDriver: false,
      damping: 10,
      stiffness: 250,
    }).start()
    onPress()
  }, [scale, onPress])

  return (
    <Animated.View
      {...(draggable
        ? panResponder.panHandlers
        : { onStartShouldSetResponder: () => true, onResponderGrant: pressIn, onResponderRelease: handlePressOut })}
      accessible
      accessibilityRole="button"
      accessibilityLabel={getLocale(widgetLocale(locale)).widget.trigger}
      accessibilityActions={[{ name: 'activate' }]}
      onAccessibilityAction={onPress}
      style={[
        s.fab,
        {
          left: posX,
          bottom: Animated.add(new Animated.Value(baseBottom), Animated.multiply(posY, -1)),
          backgroundColor: accentColor,
          shadowColor: dark ? accentColor : pal.ink,
          transform: [{ scale }],
        },
      ]}
    >
      <Animated.Text style={s.emoji}>{MUSHI_COPY.triggerText}</Animated.Text>
    </Animated.View>
  )
}

const s = StyleSheet.create({
  fab: {
    position: 'absolute',
    width: FAB_SIZE,
    height: FAB_SIZE,
    borderRadius: FAB_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 9999,
    elevation: 8,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 6,
  },
  emoji: {
    fontSize: 26,
  },
})
