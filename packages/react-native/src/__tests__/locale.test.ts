/**
 * The phone's language on both systems. `NativeModules` is left without its
 * constants, as React Native's new architecture hands it over: read from there,
 * every phone was English.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const phone = vi.hoisted(() => ({ os: 'ios', settings: {} as Record<string, unknown>, android: undefined as string | undefined }))
vi.mock('react-native', () => ({
  NativeModules: { SettingsManager: { getConstants: () => ({}) }, I18nManager: { getConstants: () => ({}) } },
  Platform: { get OS() { return phone.os }, Version: 36 },
  Settings: { get: (key: string) => phone.settings[key] },
  I18nManager: { getConstants: () => ({ isRTL: false, localeIdentifier: phone.android }) },
  Dimensions: { get: () => ({ width: 400, height: 800 }) },
  PixelRatio: { get: () => 2, getFontScale: () => 1 },
}))

import { getDeviceInfo } from '../capture/device-info'
import { phoneLanguage, widgetLocale } from '../locale'

beforeEach(() => vi.stubGlobal('navigator', undefined))
afterEach(() => {
  vi.unstubAllGlobals()
  Object.assign(phone, { os: 'ios', settings: {}, android: undefined })
})

describe('the phone language', () => {
  it('iPhone: the first language of the list, before the region format', () => {
    phone.settings = { AppleLanguages: ['ja-JP', 'en-JP'], AppleLocale: 'en_JP' }
    expect(phoneLanguage()).toBe('ja-JP')
    expect(widgetLocale()).toBe('ja')
    phone.settings = { AppleLocale: 'th_TH' }
    expect(widgetLocale()).toBe('th')
  })

  it('Android: the locale of the app, written with an underscore', () => {
    phone.os = 'android'
    phone.android = 'zh_TW_#Hant'
    expect(widgetLocale()).toBe('zh')
  })

  it('a report names the same language', () => {
    phone.os = 'android'
    phone.android = 'th_TH'
    expect(getDeviceInfo().locale).toBe('th_TH')
  })

  it('unreadable: English, and the browser language under react-native-web', () => {
    expect(phoneLanguage()).toBeUndefined()
    expect(widgetLocale()).toBe('en')
    expect(getDeviceInfo().locale).toBe('en')
    phone.os = 'web'
    vi.stubGlobal('navigator', { language: 'es-MX' })
    expect(widgetLocale()).toBe('es')
  })
})
