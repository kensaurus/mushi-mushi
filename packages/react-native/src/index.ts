// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
export { MushiProvider } from './provider'
export type { MushiRNConfig, MushiRNInstance } from './provider'
export { MushiRN } from './instance'
export type { RNAnalyticsConfig } from './analytics/event-tracker'

export { useMushi } from './hooks/useMushi'
export { useMushiReport } from './hooks/useMushiReport'
export { useMushiWidget } from './hooks/useMushiWidget'

export { MushiBottomSheet } from './components/MushiBottomSheet'
export type { MushiBottomSheetProps } from './components/MushiBottomSheet'

export { MushiFloatingButton } from './components/MushiFloatingButton'
export type { MushiFloatingButtonProps } from './components/MushiFloatingButton'

export { MushiBanner } from './components/MushiBanner'
export type { MushiBannerProps } from './components/MushiBanner'
export { MUSHI_BANNER_DEFAULT_HEIGHT } from './components/MushiBanner'

export { MushiTrigger } from './components/MushiTrigger'
export type { MushiTriggerProps } from './components/MushiTrigger'

export { getDeviceInfo } from './capture/device-info'
export type { DeviceInfo } from './capture/device-info'

export { setupConsoleCapture } from './capture/console-capture'
export type { ConsoleEntry } from './capture/console-capture'

export { setupNetworkCapture } from './capture/network-capture'
export type { NetworkEntry } from './capture/network-capture'

export { useNavigationCapture } from './capture/navigation-capture'
export type { NavigationEntry } from './capture/navigation-capture'

export { AsyncStorageQueue } from './storage/async-storage-queue'

// Re-export shared types that host apps commonly need
export type { MushiReporterReport, MushiReporterComment, MushiHallOfFameEntry } from '@mushi-mushi/core'

// Optional native modules a host can pass in config (netInfo, viewShot, expoSensors).
export type { MushiNetInfoModule, MushiViewShotModule, MushiExpoSensorsModule } from './optional-modules'
