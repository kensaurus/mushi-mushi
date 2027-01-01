// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
import type { ReporterCopy } from '@mushi-mushi/core/reporter-ui';
import type { MushiLocale } from './types';

/**
 * Languages an app adds with `import '@mushi-mushi/web/locales/de'`. The table is on `globalThis`
 * because each entry of this package is its own file: a table in a module would exist once in the
 * widget and once more in the language file. Core's `reporterCopy` reads the same table.
 */
export interface ConsentCopy { title: string; body: string; yes: string; no: string }

export interface AddedLocale {
  widget: MushiLocale;
  reporter: ReporterCopy;
  consent: ConsentCopy;
}

const KEY = Symbol.for('mushi-mushi.locales');

/** Sent when a language comes after the widget, which then draws itself again. */
export const LOCALE_ADDED = 'mushi:locale';

export function addedLocales(): Record<string, AddedLocale | undefined> {
  return (globalThis as { [KEY]?: Record<string, AddedLocale> })[KEY] ?? {};
}

export function addLocale(code: string, words: AddedLocale): void {
  (globalThis as { [KEY]?: object })[KEY] = { ...addedLocales(), [code]: words };
  globalThis.dispatchEvent?.(new Event(LOCALE_ADDED));
}
