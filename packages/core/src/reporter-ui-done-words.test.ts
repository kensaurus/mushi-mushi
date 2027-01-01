/**
 * FILE: packages/core/src/reporter-ui-done-words.test.ts
 * PURPOSE: A reporter never hears "fixed" before the fix is confirmed (ADR 0139, decision D14).
 *
 * Until 2026-12-09 the widget read "Fixed" for a fix that was only in the app, or only marked done
 * by hand, and asked "does it work for you now?" in the same breath. Confirmation is the reporter's
 * own "Yes, it works" or another E4 route, and it shows as `verified`. Every other state, and every
 * timeline event but `verified`, must not say the bug is fixed, in any locale.
 *
 * The check runs the real functions over every state, so a new state or locale is covered without
 * touching this file.
 */
import { describe, it, expect } from 'vitest';
import {
  REPORTER_CANONICAL_STATUSES,
  REPORTER_LOCALES,
  REPORTER_TIMELINE_KINDS,
  reporterCopy,
  reporterStatus,
  reporterTimelineText,
  reporterToastMessage,
  type ReporterLocale,
  type ReporterStatusKey,
} from './reporter-ui';

/** Words that say the bug is gone, per locale. "Fix" and "修正" alone name the change, not the outcome. */
const DONE_WORDS: Record<ReporterLocale, RegExp> = {
  en: /\bfixed\b/i,
  ja: /修正済み|修正されました|直りました/,
  es: /corregid[oa]s?\b/i,
  th: /แก้แล้ว|แก้ไขแล้ว/,
  zh: /已修复|修好了/,
  de: /behoben|repariert|gelöst/i,
  // No \b: it does not see a word's edge at é, and "préparé" is not "réparé".
  fr: /(?<!\p{L})(corrig|répar)ée?s?(?!\p{L})|(?<!\p{L})résolue?s?(?!\p{L})/iu,
  ko: /해결|고쳤|고쳐졌|수정됨|수정됐|수정되었|수정 완료/,
};

/** Japanese and Chinese name the confirmation itself; the others use the words above. */
const CONFIRMED: Record<ReporterLocale, RegExp> = { ...DONE_WORDS, ja: /修正を確認/, zh: /确认/ };

/** The only state and event that may say it: the reporter (or another E4 route) confirmed it. */
const CONFIRMED_KEY: ReporterStatusKey = 'verified';

const ROLLOUTS = [null, 'checking', 'live', 'unproven'] as const;
const VERSIONS = [null, '1.4.0'] as const;
const CATEGORIES = [null, 'feature'] as const;

describe('reporter copy: no "fixed" before confirmation', () => {
  for (const locale of REPORTER_LOCALES) {
    const done = DONE_WORDS[locale];

    it(`${locale}: every status label and detail but "verified"`, () => {
      const copy = reporterCopy(locale);
      for (const key of Object.keys(copy.status) as ReporterStatusKey[]) {
        if (key === CONFIRMED_KEY) continue;
        expect(copy.status[key], `${locale} status.${key}`).not.toMatch(done);
        expect(copy.detail[key], `${locale} detail.${key}`).not.toMatch(done);
      }
    });

    it(`${locale}: every view a report can be in, before it is verified`, () => {
      for (const status of REPORTER_CANONICAL_STATUSES) {
        if (status === 'verified') continue;
        for (const fix_rollout of ROLLOUTS) {
          for (const fixed_in_version of VERSIONS) {
            for (const user_category of CATEGORIES) {
              const view = reporterStatus({ status, fix_rollout, fixed_in_version, user_category }, locale);
              const where = `${locale} ${status}/${fix_rollout}/${fixed_in_version}/${user_category}`;
              expect(view.label, where).not.toMatch(done);
              expect(view.detail, where).not.toMatch(done);
            }
          }
        }
      }
    });

    it(`${locale}: every timeline event but "verified", and the toast`, () => {
      for (const kind of REPORTER_TIMELINE_KINDS) {
        if (kind === 'verified' || kind === 'comment' || kind === 'reporter_comment') continue;
        expect(reporterTimelineText(kind, { version: '1.4.0' }, locale), `${locale} timeline.${kind}`).not.toMatch(done);
      }
      for (const fix_reason of ['live', 'unproven', null]) {
        expect(reporterTimelineText('fixed', { fix_reason }, locale), `${locale} fixed/${fix_reason}`).not.toMatch(done);
      }
      for (const kind of ['fixed', 'released']) {
        expect(reporterToastMessage({ unread_total: 1, latest: [{ kind }] }, locale)).not.toMatch(done);
      }
    });
  }

  it('a confirmed report still says so', () => {
    expect(reporterStatus({ status: 'verified' }).label).toBe('Confirmed fixed');
    // And the words above find it, so a check that can never fail is noticed.
    for (const locale of REPORTER_LOCALES) expect(reporterTimelineText('verified', {}, locale), locale).toMatch(CONFIRMED[locale]);
  });

  it('wording per state (en, ja)', () => {
    expect(reporterStatus({ status: 'fixed', fix_rollout: 'checking' }).label).toBe("Fix merged · checking it's live");
    expect(reporterStatus({ status: 'fixed', fix_rollout: 'checking' }).canVerify).toBe(false);
    const live = reporterStatus({ status: 'fixed', fix_rollout: 'live' });
    expect([live.label, live.detail, live.canVerify]).toEqual(['Fix in the app', 'A fix is now in the app — does it work for you?', true]);
    expect(reporterStatus({ status: 'fixed', fix_rollout: 'live' }, 'ja').detail).toBe('修正がアプリに入りました。直っているか確かめてもらえますか？');
    expect(reporterStatus({ status: 'fixed', fix_rollout: 'unproven' }).label).toBe('Fix merged · not seen live yet');
    expect(reporterStatus({ status: 'fixed' }).label).toBe('Fix coming in the next update');
    expect(reporterStatus({ status: 'fixed', fixed_in_version: '1.4.0' }).label).toBe('Fix in v1.4.0');
  });
});
