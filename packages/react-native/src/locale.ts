/**
 * FILE: locale.ts
 * PURPOSE: The one place that decides the widget's language, so the form, the
 *          threads, the button and the update toast can never differ: what the
 *          app says (`widget.locale`), else the phone's language, else English.
 */

import { I18nManager, Platform, Settings } from 'react-native'
import { resolveReporterLocale, type ReporterLocale } from '@mushi-mushi/core/reporter-ui'

/**
 * The phone's language tag ("ja-JP", "th_TH"), or undefined when it can't be read.
 * React Native has no `navigator.language` (react-native-web has), and on its new
 * architecture `NativeModules.X` carries no constants; these two public APIs do.
 */
export function phoneLanguage(): string | undefined {
  try {
    const tag: unknown =
      Platform.OS === 'ios'
        ? (Settings.get('AppleLanguages')?.[0] ?? Settings.get('AppleLocale'))
        : I18nManager.getConstants().localeIdentifier
    if (typeof tag === 'string' && tag) return tag
  } catch {
    /* not on this platform */
  }
  return typeof navigator === 'undefined' ? undefined : (navigator as { language?: string }).language
}

/** `appLocale` is `widget.locale`: a language tag, or 'auto' / unset for the phone's language. */
export function widgetLocale(appLocale?: string): ReporterLocale {
  return resolveReporterLocale(appLocale && appLocale !== 'auto' ? appLocale : phoneLanguage())
}
