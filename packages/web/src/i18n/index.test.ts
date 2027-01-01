import { afterEach, describe, it, expect, vi } from 'vitest';
import { getLocale, getAvailableLocales } from './index';

describe('getLocale', () => {
  it('returns English by default', () => {
    const locale = getLocale();
    expect(locale.widget.trigger).toBe('Report Issue');
  });

  it('returns Japanese for "ja"', () => {
    const locale = getLocale('ja');
    expect(locale.widget.trigger).toBe('問題を報告');
  });

  it('returns Thai for "th"', () => {
    const locale = getLocale('th');
    expect(locale.widget.trigger).toBe('รายงานปัญหา');
  });

  it('returns Spanish for "es"', () => {
    const locale = getLocale('es');
    expect(locale.widget.trigger).toBe('Reportar problema');
  });

  it('returns Simplified Chinese for "zh" and its regions', () => {
    expect(getLocale('zh').widget.trigger).toBe('反馈问题');
    expect(getLocale('zh-CN').step1.categories.bug).toBe('错误');
  });

  it('returns German, French and Korean, with their regions', () => {
    expect(getLocale('de-AT').widget.close).toBe('Schließen');
    expect(getLocale('fr-CA').widget.close).toBe('Fermer');
    expect(getLocale('ko-KR').widget.close).toBe('닫기');
  });

  it('falls back to English for unknown locale', () => {
    const locale = getLocale('zz');
    expect(locale.widget.trigger).toBe('Report Issue');
  });

  it('handles locale with region code', () => {
    const locale = getLocale('ja-JP');
    expect(locale.widget.trigger).toBe('問題を報告');
  });

  it('has all categories for every locale', () => {
    const locales = getAvailableLocales();
    for (const code of locales) {
      const locale = getLocale(code);
      expect(locale.step1.categories.bug).toBeTruthy();
      expect(locale.step1.categories.slow).toBeTruthy();
      expect(locale.step1.categories.visual).toBeTruthy();
      expect(locale.step1.categories.confusing).toBeTruthy();
      expect(locale.step1.categories.other).toBeTruthy();
    }
  });

  // mushi-report: 5ec5f9e8-0f0a-474e-955b-3310e0ef4f51
  it('every picker hint mentions the keyboard, in its own language', () => {
    const english = getLocale('en').step3;
    for (const code of getAvailableLocales()) {
      const step3 = getLocale(code).step3;
      expect(step3.elementSelectorHint, code).toMatch(/Tab/);
      if (code !== 'en') expect(step3.elementSelectorHint, code).not.toBe(english.elementSelectorHint);
    }
  });
});

describe('every language has every text', () => {
  /** Texts a language leaves out on purpose, with the reason: `'th panel.ready': 'why'`. The widget shows them in English. */
  const LEFT_OUT: Record<string, string> = {};
  const keys = (texts: object, path = ''): string[] =>
    Object.entries(texts).flatMap(([key, text]) =>
      text && typeof text === 'object' && !Array.isArray(text) ? keys(text, `${path}${key}.`) : [`${path}${key}`]);
  const filled = (code: string, path: string) => {
    const text = path.split('.').reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], getLocale(code));
    return Array.isArray(text) ? text.length > 0 && text.every(Boolean) : Boolean(text);
  };
  const missing = (code: string) => keys(getLocale('en')).filter((path) => !filled(code, path)).map((path) => `${code} ${path}`);

  it.each(getAvailableLocales())('%s lacks nothing that English has', (code) => {
    expect(missing(code).filter((entry) => !(entry in LEFT_OUT))).toEqual([]);
  });

  it('the list of texts left out names only what is missing', () => {
    const all = getAvailableLocales().flatMap(missing);
    expect(Object.keys(LEFT_OUT).filter((entry) => !all.includes(entry))).toEqual([]);
  });
});

describe('getAvailableLocales', () => {
  it('returns at least en, ja, th, es', () => {
    const locales = getAvailableLocales();
    expect(locales).toContain('en');
    expect(locales).toContain('ja');
    expect(locales).toContain('th');
    expect(locales).toContain('es');
  });
});

describe('languages an app leaves out', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('carries all eight when no flag is set', () => {
    expect(getAvailableLocales()).toEqual(['en', 'ja', 'th', 'es', 'zh', 'de', 'fr', 'ko']);
  });

  it('drops only the language whose flag is false, and answers it in English', async () => {
    vi.stubGlobal('__MUSHI_LOCALE_TH__', false);
    vi.stubGlobal('__MUSHI_LOCALE_JA__', true);
    vi.resetModules();
    const lean = await import('./index');
    expect(lean.getAvailableLocales()).toEqual(['en', 'ja', 'es', 'zh', 'de', 'fr', 'ko']);
    expect(lean.getLocale('th').widget.trigger).toBe('Report Issue');
    expect(lean.getLocale('ja').widget.trigger).toBe('問題を報告');
  });

  it('has a flag for every language but English', async () => {
    const codes = getAvailableLocales().filter((code) => code !== 'en');
    for (const code of codes) vi.stubGlobal(`__MUSHI_LOCALE_${code.toUpperCase()}__`, false);
    vi.resetModules();
    expect((await import('./index')).getAvailableLocales()).toEqual(['en']);
  });
});
