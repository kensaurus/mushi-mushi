// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
import type { MushiLocale } from './types';
import { en } from './en';
import { ja } from './ja';
import { th } from './th';
import { es } from './es';
import { zh } from './zh';
import { de } from './de';
import { fr } from './fr';
import { ko } from './ko';

export type { MushiLocale } from './types';

/**
 * An app leaves a language out of its bundle by setting its flag to `false` in the bundler's
 * `define` (README, "Leave out languages you do not use"). Unset means included. One flag per
 * language, written out in full: bundlers only drop code behind a constant they can read.
 */
declare const __MUSHI_LOCALE_JA__: boolean | undefined;
declare const __MUSHI_LOCALE_TH__: boolean | undefined;
declare const __MUSHI_LOCALE_ES__: boolean | undefined;
declare const __MUSHI_LOCALE_ZH__: boolean | undefined;
declare const __MUSHI_LOCALE_DE__: boolean | undefined;
declare const __MUSHI_LOCALE_FR__: boolean | undefined;
declare const __MUSHI_LOCALE_KO__: boolean | undefined;

const locales: Record<string, MushiLocale> = {
  en,
  ...(typeof __MUSHI_LOCALE_JA__ === 'undefined' || __MUSHI_LOCALE_JA__ ? { ja } : {}),
  ...(typeof __MUSHI_LOCALE_TH__ === 'undefined' || __MUSHI_LOCALE_TH__ ? { th } : {}),
  ...(typeof __MUSHI_LOCALE_ES__ === 'undefined' || __MUSHI_LOCALE_ES__ ? { es } : {}),
  ...(typeof __MUSHI_LOCALE_ZH__ === 'undefined' || __MUSHI_LOCALE_ZH__ ? { zh } : {}),
  ...(typeof __MUSHI_LOCALE_DE__ === 'undefined' || __MUSHI_LOCALE_DE__ ? { de } : {}),
  ...(typeof __MUSHI_LOCALE_FR__ === 'undefined' || __MUSHI_LOCALE_FR__ ? { fr } : {}),
  ...(typeof __MUSHI_LOCALE_KO__ === 'undefined' || __MUSHI_LOCALE_KO__ ? { ko } : {}),
};

export function getLocale(code?: string): MushiLocale {
  // `undefined` or the sentinel `'auto'` both fall through to navigator.language.
  const resolved =
    code && code !== 'auto'
      ? code
      : typeof navigator !== 'undefined'
        ? (navigator.language ?? navigator.languages?.[0])
        : undefined;
  if (!resolved) return en;
  const base = resolved.split('-')[0].toLowerCase();
  return locales[base] ?? en;
}

export function getAvailableLocales(): string[] {
  return Object.keys(locales);
}
