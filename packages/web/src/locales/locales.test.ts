// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '@mushi-mushi/core';
import {
  REPORTER_CANONICAL_STATUSES,
  reporterCopy,
  reporterStatus,
  reporterTimelineText,
  reporterToastMessage,
  resolveReporterLocale,
} from '@mushi-mushi/core/reporter-ui';
import pkg from '../../package.json';
import { addedLocales } from '../i18n/added';
import { getAvailableLocales, getLocale } from '../i18n';
import { CONSENT_COPY, CONSENT_TEXT_VERSION, consentQuestion } from '../rewards-ui';
import { MushiWidget } from '../widget';

const LOAD = { de: () => import('./de'), fr: () => import('./fr'), ko: () => import('./ko') };
type Code = keyof typeof LOAD;
const CODES = Object.keys(LOAD) as Code[];

/** The language file runs again, as on a fresh page. */
const load = async (code: Code) => {
  vi.resetModules();
  await LOAD[code]();
};

const callbacks = { onSubmit: vi.fn(), onOpen: vi.fn(), onClose: vi.fn(), onScreenshotRequest: vi.fn() };
const feed = { unread_total: 1, latest: [{ report_id: 'r1', kind: 'comment', preview: 'x' }] } as unknown as Parameters<MushiWidget['showUpdatesFeedToast']>[0];
const live: MushiWidget[] = [];
const widget = (config: ConstructorParameters<typeof MushiWidget>[0]) => {
  const w = new MushiWidget(config, callbacks);
  w.mount();
  live.push(w);
  return w;
};
const shadow = (w: MushiWidget) => (w as unknown as { shadow: ShadowRoot }).shadow;
const find = (w: MushiWidget, sel: string) => shadow(w).querySelector<HTMLElement>(sel);
const notice = (w: MushiWidget) => find(w, '.mushi-toast strong')!.textContent;

afterEach(() => {
  live.splice(0).forEach((w) => w.destroy());
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('mushi-mushi.locales')];
  document.body.innerHTML = '';
});

const SAYS: Array<[Code, string, string, string, string]> = [
  ['de', 'Das Entwicklerteam hat auf deine Meldung geantwortet', 'Was ist passiert? (optional)', 'Die Zahlen oder der Status stimmen nicht', 'Problem melden'],
  ['fr', 'L’équipe a répondu à votre signalement', 'Que s’est-il passé\u00a0? (facultatif)', 'Les chiffres ou l’état ne sont pas justes', 'Signaler un problème'],
  ['ko', '개발자가 내 제보에 답장했어요', '무슨 일이 있었나요? (선택)', '숫자나 상태가 맞지 않아요', '문제 제보하기'],
];

describe('without an import', () => {
  it.each(CODES)('%s is English, as before', (code) => {
    expect(getAvailableLocales()).toEqual(['en', 'ja', 'th', 'es', 'zh']);
    expect(getLocale(code)).toBe(getLocale('en'));
    expect(reporterCopy(code)).toBe(reporterCopy('en'));
    const w = widget({ locale: code });
    w.showUpdatesFeedToast(feed, [], () => {});
    expect(notice(w)).toBe('The developer replied to your report');
  });
});

describe.each(SAYS)('with the import: %s', (code, replied, question, last, trigger) => {
  const speaks = (w: MushiWidget) => {
    w.open();
    const text = shadow(w).textContent!;
    expect(text).toContain(question);
    expect(text).toContain(last);
  };

  it('before the widget: the button, the notice and the form speak it', async () => {
    await load(code);
    expect(getAvailableLocales()).toEqual(['en', 'ja', 'th', 'es', 'zh', code]);
    const w = widget({ locale: `${code}-XX` });
    expect(find(w, '.mushi-trigger')!.getAttribute('aria-label')).toBe(trigger);
    w.showUpdatesFeedToast(feed, [], () => {});
    expect(notice(w)).toBe(replied);
    speaks(w);
  });

  it('after the widget: what is already on the page changes too', async () => {
    const w = widget({ locale: code });
    const seen = vi.fn();
    w.showUpdatesFeedToast(feed, [], seen);
    expect(notice(w)).toBe('The developer replied to your report');
    await load(code);
    expect(find(w, '.mushi-trigger')!.getAttribute('aria-label')).toBe(trigger);
    expect(notice(w)).toBe(replied);
    expect(seen).not.toHaveBeenCalled();
    speaks(w);
  });

  it('leaves the other languages as they are', async () => {
    await load(code);
    expect(getLocale('ja').widget.trigger).toBe('問題を報告');
    expect(getLocale('it')).toBe(getLocale('en'));
    expect(reporterCopy('it')).toBe(reporterCopy('en'));
    // The list of core's own languages, which React Native reads, does not grow.
    expect(resolveReporterLocale(code)).toBe('en');
  });
});

it('asks the rewards question in an added language, and stores which one', async () => {
  await load('de');
  const onChoice = vi.fn();
  const attach = vi.spyOn(Element.prototype, 'attachShadow');
  const close = consentQuestion({ place: (el) => { el.lang = 'de'; }, onChoice });
  const box = attach.mock.results[0]!.value as ShadowRoot;
  attach.mockRestore();
  expect(box.getElementById('body')!.textContent).toBe(addedLocales().de!.consent.body);
  box.getElementById('accept')!.click();
  expect(onChoice).toHaveBeenCalledWith(true, `${CONSENT_TEXT_VERSION}/de`);
  close();
});

// An answer is stored with the version and the language: changed words need a new version (rewards-ui.ts).
it('the rewards questions have the version they are stored with', async () => {
  for (const code of CODES) await load(code);
  const words = JSON.stringify(CODES.map((code) => addedLocales()[code]!.consent));
  expect({ [CONSENT_TEXT_VERSION]: (await sha256Hex(words)).slice(0, 12) }).toEqual({ 'mushi-2026-12-23c': 'c6ea4f8f43d2' });
});

it('keeps what somebody is typing when a language comes late', async () => {
  const w = widget({ locale: 'de' });
  w.open();
  const box = find(w, 'textarea') as HTMLTextAreaElement;
  box.value = 'The total is wrong';
  box.dispatchEvent(new Event('input', { bubbles: true }));
  await load('de');
  expect((find(w, 'textarea') as HTMLTextAreaElement).value).toBe('The total is wrong');
});

it('a closed notice does not come back with a language, and a removed widget stays away', async () => {
  const w = widget({ locale: 'de' });
  w.showUpdatesFeedToast(feed, [], () => {});
  w.removeToast();
  const gone = new MushiWidget({ locale: 'de' }, callbacks);
  gone.mount();
  gone.destroy();
  const again = vi.spyOn(gone, 'updateConfig');
  await load('de');
  expect(find(w, '.mushi-toast')).toBeNull();
  expect(again).not.toHaveBeenCalled();
});

/** Every text with its place, so a table can be compared with the English one. */
const flatten = (value: unknown, path = ''): Array<[string, string]> =>
  typeof value === 'string' ? [[path, value]] : Object.entries(value as object).flatMap(([k, v]) => flatten(v, `${path}.${k}`));

/** Words that say the bug is gone (core's reporter-ui-done-words.test.ts). No \b in French: it does not see a word's edge at é. */
const DONE: Record<Code, RegExp> = {
  de: /behoben|repariert|gelöst/i,
  fr: /(?<!\p{L})(corrig|répar)ée?s?(?!\p{L})|(?<!\p{L})résolue?s?(?!\p{L})/iu,
  ko: /해결|고쳤|고쳐졌|수정됨|수정됐|수정되었|수정 완료/,
};

describe.each(CODES)('the words of %s', (code) => {
  const words = async () => {
    await load(code);
    return addedLocales()[code]!;
  };

  it('has every text, with the same places to fill in, and no English sentence', async () => {
    const added = await words();
    for (const [mine, english] of [[added.widget, getLocale('en')], [added.reporter, reporterCopy('en')], [added.consent, CONSENT_COPY.en]] as const) {
      const own = new Map(flatten(mine));
      for (const [path, text] of flatten(english)) {
        expect(own.get(path)?.trim(), path).toBeTruthy();
        expect(own.get(path)!.match(/\{\w+\}/g)?.sort() ?? [], path).toEqual(text.match(/\{\w+\}/g)?.sort() ?? []);
        if (/\S+ \S+ \S+/.test(text)) expect(own.get(path), path).not.toBe(text);
      }
    }
    expect(added.widget.assistant.aiNotice).toMatch(/\bIA\b|\bKI\b|AI/);
  });

  it('says "fixed" only after the person confirmed it (ADR 0139)', async () => {
    await words();
    for (const status of REPORTER_CANONICAL_STATUSES.filter((s) => s !== 'verified')) {
      for (const fix_rollout of [null, 'checking', 'live', 'unproven'] as const) {
        for (const fixed_in_version of [null, '1.4.0']) {
          const view = reporterStatus({ status, fix_rollout, fixed_in_version }, code);
          expect(`${view.label} ${view.detail}`, `${status}/${fix_rollout}/${fixed_in_version}`).not.toMatch(DONE[code]);
        }
      }
    }
    const { timeline, status, detail, ui } = reporterCopy(code);
    for (const [key, text] of Object.entries({ ...timeline, ...status, ...detail, ...ui })) {
      if (key !== 'verified') expect(text, key).not.toMatch(DONE[code]);
    }
    for (const kind of ['fixed', 'released']) expect(reporterToastMessage({ unread_total: 1, latest: [{ kind }] }, code)).not.toMatch(DONE[code]);
    expect(reporterTimelineText('verified', {}, code)).toMatch(DONE[code]);
  });
});

describe('the package', () => {
  it.each(CODES)('offers %s, and bundlers keep an import that only runs', (code) => {
    const file = `./dist/locales/${code}`;
    expect((pkg.exports as Record<string, unknown>)[`./locales/${code}`]).toEqual({
      import: { types: `${file}.d.ts`, default: `${file}.js` },
      require: { types: `${file}.d.cts`, default: `${file}.cjs` },
    });
    expect(pkg.typesVersions['*']).toHaveProperty(`locales/${code}`, [`${file}.d.ts`]);
    expect(pkg.sideEffects).toEqual(['./dist/locales/*']);
    expect(pkg['size-limit'].some((limit) => limit.path === `dist/locales/${code}.js`)).toBe(true);
  });
});
