import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  REPORTER_CANONICAL_STATUSES,
  REPORTER_LOCALES,
  REPORTER_TIMELINE_KINDS,
  REPORTER_CLOSED_REASONS,
  reporterStatus,
  reporterTimelineText,
  reporterTimelineEntryText,
  reporterCopy,
  reporterFixLink,
  reporterToastMessage,
  resolveReporterLocale,
  type ReporterCopy,
} from './reporter-ui';

/** The server's list mirrors `reports_status_check`; core must agree with it. */
function serverCanonicalStatuses(): string[] {
  const src = readFileSync(
    resolve(__dirname, '../../server/supabase/functions/_shared/report-status.ts'),
    'utf8',
  );
  const block = src.split('CANONICAL_REPORT_STATUSES = [')[1]?.split(']')[0] ?? '';
  return [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
}

function flatten(copy: ReporterCopy): string[] {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === 'string') out.push(v);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(copy);
  return out;
}

describe('reporterStatus', () => {
  it('covers exactly the server status list', () => {
    expect([...REPORTER_CANONICAL_STATUSES].sort()).toEqual(serverCanonicalStatuses().sort());
    expect(REPORTER_CANONICAL_STATUSES).toHaveLength(14);
  });

  it.each(REPORTER_LOCALES)('maps every canonical status to a non-raw label (%s)', (locale) => {
    for (const status of REPORTER_CANONICAL_STATUSES) {
      const view = reporterStatus({ status }, locale);
      expect(view.label).toBeTruthy();
      expect(view.label).not.toBe(status);
      expect(view.label).not.toContain('_');
      expect(view.detail).toBeTruthy();
    }
  });

  it('never echoes an unknown status', () => {
    for (const status of ['dispatched', 'completed', '', 'weird_new_state']) {
      const view = reporterStatus({ status });
      expect(view.key).toBe('received');
      expect(view.label).toBe('Received');
    }
  });

  it('maps the base statuses per the spec table', () => {
    const label = (status: string) => reporterStatus({ status }).label;
    expect(['new', 'pending', 'submitted', 'queued'].map(label)).toEqual(Array(4).fill('Received'));
    expect(['classified', 'triaged', 'grouped'].map(label)).toEqual(Array(3).fill('Looking into it'));
    expect(label('reopened')).toBe('Looking into it again');
    expect(['fixing', 'in_progress'].map(label)).toEqual(['Fix in progress', 'Fix in progress']);
    expect(label('verified')).toBe('Confirmed fixed');
    // ADR 0139 / D14: not "Fixed" until the reporter (or another E4 route) confirms it.
    expect(label('fixed')).toBe('Fix coming in the next update');
    expect(label('resolved')).toBe('Fix in the app');
    expect(label('dismissed')).toBe('Closed');
  });

  it('uses the version variant for fixed and resolved', () => {
    for (const status of ['fixed', 'resolved']) {
      const view = reporterStatus({ status, fixed_in_version: '1.4.0' });
      expect(view.key).toBe('fixed_version');
      expect(view.label).toBe('Fix in v1.4.0');
      expect(view.detail).toBe('Update to v1.4.0. Does it work for you now?');
      expect(view.canVerify).toBe(true);
    }
  });

  // ADR 0131 N4: "Fixed" only once the fix is in the app.
  it('a merged fix not seen live reads "Fix merged · checking it\'s live" and can not be confirmed yet', () => {
    for (const status of ['fixed', 'resolved']) {
      const view = reporterStatus({ status, fix_rollout: 'checking' });
      expect(view.key).toBe('fixed_merged');
      expect(view.label).toBe("Fix merged · checking it's live");
      expect(view.detail).toBe("We'll tell you once it's in the app.");
      expect(view.canVerify).toBe(false);
    }
    for (const locale of REPORTER_LOCALES) {
      expect(reporterStatus({ status: 'fixed', fix_rollout: 'checking' }, locale).label).toBe(reporterCopy(locale).status.fixed_merged);
    }
    // An idea that merged is still being built, not shipped.
    expect(reporterStatus({ status: 'fixed', fix_rollout: 'checking', user_category: 'feature' }).label).toBe('Being built');
  });

  it('a fix seen live reads "Fix in the app" and asks, never "Fixed" before the answer', () => {
    const view = reporterStatus({ status: 'fixed', fix_rollout: 'live' });
    expect(view.key).toBe('fixed');
    expect(view.label).toBe('Fix in the app');
    expect(view.detail).toBe('A fix is now in the app — does it work for you?');
    expect(view.canVerify).toBe(true);
  });

  // ADR 0133: "fixed" only once it is confirmed. 7 days with no deploy signal is not a confirmation;
  // the reporter's answer is, so the label stays honest and still asks (posts review, 2026-12-08).
  it('a fix merged 7+ days ago and never seen live is not called "Fixed", and still asks', () => {
    const view = reporterStatus({ status: 'fixed', fix_rollout: 'unproven' });
    expect(view.key).toBe('fixed_unconfirmed');
    expect(view.label).toBe('Fix merged · not seen live yet');
    expect(view.label).not.toMatch(/^Fixed/);
    expect(view.detail).toBe('Does it work for you now? Tell us either way.');
    expect(view.canVerify).toBe(true);
    for (const locale of REPORTER_LOCALES) {
      const copy = reporterCopy(locale);
      expect(reporterStatus({ status: 'fixed', fix_rollout: 'unproven' }, locale).label).toBe(copy.status.fixed_unconfirmed);
      expect(copy.status.fixed_unconfirmed).not.toBe(copy.status.fixed);
    }
    expect(reporterStatus({ status: 'fixed', fix_rollout: 'unproven', user_category: 'feature' }).label).toBe('Being built');
  });

  it('a release version still wins, and no rollout keeps the old wording', () => {
    expect(reporterStatus({ status: 'fixed', fixed_in_version: '2.0', fix_rollout: 'checking' }).key).toBe('fixed_version');
    expect(reporterStatus({ status: 'fixed', fix_rollout: null }).key).toBe('fixed_next');
    // Only fixed reports: a reopened report with an old merged fix is not "merged".
    expect(reporterStatus({ status: 'reopened', fix_rollout: 'checking' }).key).toBe('reviewing_again');
  });

  it('renders the merged timeline entry', () => {
    expect(reporterTimelineText('merged')).toBe("Fix merged — we'll tell you once it's in the app");
    // ADR 0139 / D14: the `fixed` event says why its notice went, never "Fixed".
    expect(reporterTimelineText('fixed')).toBe('The developer made a fix for your report. Does it work for you now?');
    expect(reporterTimelineText('fixed', { fix_reason: 'live' })).toBe('A fix is now in the app — does it work for you?');
    expect(reporterTimelineText('fixed', { fix_reason: 'unproven' })).toBe('A fix for your report was merged 7 days ago. Tap to tell us if it works for you.');
    expect(reporterTimelineText('fixed', { fix_reason: 'live' }, 'ja')).toBe('修正がアプリに入りました。直っているか確かめてもらえますか？');
    expect(reporterTimelineEntryText({ kind: 'fixed', text: 'x', fix_reason: 'live' }, 'es')).toBe('Ya hay una corrección en la app. ¿Te funciona?');
  });

  it('only offers verification on fixed states', () => {
    for (const status of REPORTER_CANONICAL_STATUSES) {
      const view = reporterStatus({ status });
      expect(view.canVerify).toBe(['fixed', 'resolved'].includes(status));
    }
  });

  it('applies the waiting overlay to open statuses only', () => {
    expect(reporterStatus({ status: 'classified', awaiting_reporter: true }).label).toBe('Waiting on you');
    expect(reporterStatus({ status: 'fixing', awaiting_reporter_at: '2026-10-02T00:00:00Z' }).tone).toBe(
      'attention',
    );
    expect(reporterStatus({ status: 'fixed', awaiting_reporter: true }).key).toBe('fixed_next');
    expect(reporterStatus({ status: 'dismissed', awaiting_reporter: true }).key).toBe('closed');
  });

  it('adds a bucketed others note, never a number', () => {
    expect(reporterStatus({ status: 'grouped', group_bucket: 'few' }).othersNote).toBe(
      'You and a few others reported this',
    );
    expect(reporterStatus({ status: 'classified', group_bucket: 'many' }).othersNote).toBe(
      'Many people reported this',
    );
    expect(reporterStatus({ status: 'classified', group_bucket: 'none' }).othersNote).toBeNull();
    expect(reporterStatus({ status: 'fixed', group_bucket: 'many' }).othersNote).toBeNull();
  });

  it('gives every closed reason its copy and hides spam', () => {
    for (const reason of REPORTER_CLOSED_REASONS) {
      const view = reporterStatus({ status: 'dismissed', closed_reason: reason });
      expect(view.hidden).toBe(reason === 'spam');
      expect(view.detail).toBeTruthy();
    }
    expect(reporterStatus({ status: 'dismissed', closed_reason: 'duplicate' }).detail).toContain(
      "we'll update you there",
    );
    expect(reporterStatus({ status: 'dismissed' }).detail).toBe('Closed.');
    // The 30-day expiry tells its reporter why (2026-12-09), in every locale.
    expect(reporterStatus({ status: 'dismissed', closed_reason: 'expired_no_progress' }).detail).toBe(
      "We couldn't get to it for now and closed it. Reply if it still happens.",
    );
    for (const locale of REPORTER_LOCALES) {
      expect(reporterStatus({ status: 'dismissed', closed_reason: 'expired_no_progress' }, locale).detail).toBe(
        reporterCopy(locale).closedReason.expired_no_progress,
      );
    }
  });

  it('switches to the feature-request labels', () => {
    const idea = (status: string, v?: string) =>
      reporterStatus({ status, user_category: 'Feature request', fixed_in_version: v }).label;
    expect(idea('new')).toBe('Thanks for the idea');
    expect(idea('classified')).toBe('Under consideration');
    expect(idea('fixing')).toBe('Being built');
    expect(idea('fixed')).toBe('Shipped');
    expect(idea('resolved', '2.0')).toBe('Shipped in v2.0');
  });
});

describe('reporterTimelineText', () => {
  it('renders every kind in every locale without leftover placeholders', () => {
    for (const locale of REPORTER_LOCALES) {
      for (const kind of REPORTER_TIMELINE_KINDS) {
        const text = reporterTimelineText(kind, { text: 'hi', version: '1.2' }, locale);
        expect(text).toBeTruthy();
        expect(text).not.toMatch(/\{\w+\}/);
      }
    }
  });

  it('passes developer text through verbatim and ignores it for pipeline kinds', () => {
    expect(reporterTimelineText('comment', { text: 'Can you send the URL?' })).toBe('Can you send the URL?');
    expect(reporterTimelineText('reviewing', { text: 'classified as bug/high' })).toBe(
      'The developer is looking into it',
    );
    expect(reporterTimelineText('released', { version: '1.4' })).toBe('Shipped in v1.4 — update to get it');
    expect(reporterTimelineText('closed', { closed_reason: 'wont_fix' })).toBe('We decided not to change this.');
  });
});

describe('copy tables', () => {
  it('has the same keys in every locale', () => {
    const keys = (c: ReporterCopy) => JSON.stringify(c, (_k, v) => (typeof v === 'string' ? '' : v));
    for (const locale of REPORTER_LOCALES) {
      expect(keys(reporterCopy(locale))).toBe(keys(reporterCopy('en')));
    }
  });

  it('never mentions severity, category, PRs or agents', () => {
    for (const locale of REPORTER_LOCALES) {
      for (const s of flatten(reporterCopy(locale))) {
        expect(s).not.toMatch(/severity|pull request|agent|critical|high\/|bug\/\w/i);
        expect(s).not.toMatch(/(^|\s)PR(\s|$)/);
      }
    }
  });

  it('leaves no English sentence in another language', () => {
    const english = new Set(flatten(reporterCopy('en')).filter((s) => s.includes(' ')));
    for (const locale of REPORTER_LOCALES.filter((l) => l !== 'en')) {
      expect(flatten(reporterCopy(locale)).filter((s) => english.has(s)), locale).toEqual([]);
    }
  });

  it.each([
    ['de', 'Das Entwicklerteam hat auf deine Meldung geantwortet', '3 Neuigkeiten zu deinen Meldungen'],
    ['fr', 'L’équipe a répondu à votre signalement', '3 nouvelles sur vos signalements'],
    ['ko', '개발자가 내 제보에 답장했어요', '내 제보에 새 소식 3개'],
  ])('the notice speaks %s', (locale, replied, several) => {
    expect(reporterToastMessage({ unread_total: 1, latest: [{ kind: 'comment' }] }, locale)).toBe(replied);
    expect(reporterToastMessage({ unread_total: 3, latest: [] }, locale)).toBe(several);
  });

  it('resolves locale tags', () => {
    expect(resolveReporterLocale('ja-JP')).toBe('ja');
    expect(resolveReporterLocale('es_419')).toBe('es');
    expect(resolveReporterLocale('de-AT')).toBe('de');
    expect(resolveReporterLocale('fr_CA')).toBe('fr');
    expect(resolveReporterLocale('ko-KR')).toBe('ko');
    expect(resolveReporterLocale('it')).toBe('en');
    expect(resolveReporterLocale(undefined)).toBe('en');
  });
});

// Plan A2, §I.5: a report closed through another PR links to the change that fixed it.
describe('reporterFixLink ("See the fix")', () => {
  const URL = 'https://github.com/acme/app/pull/1392';

  it('links a fixed or resolved report to its GitHub PR (the statuses the server sends it for)', () => {
    for (const status of ['fixed', 'resolved']) {
      expect(reporterFixLink({ status, fix_url: URL })).toBe(URL);
    }
  });

  it('no link for an open report, a missing URL, or anything but a GitHub PR page', () => {
    expect(reporterFixLink({ status: 'fixing', fix_url: URL })).toBeNull();
    expect(reporterFixLink({ status: 'reopened', fix_url: URL })).toBeNull();
    expect(reporterFixLink({ status: 'fixed' })).toBeNull();
    expect(reporterFixLink({ status: 'fixed', fix_url: null })).toBeNull();
    for (const bad of ['javascript:alert(1)', 'http://github.com/acme/app/pull/1', 'https://github.com/acme/app/pull/1?x', 'https://example.com/acme/app/pull/1', 'https://github.com/acme/app/commit/abc']) {
      expect(reporterFixLink({ status: 'fixed', fix_url: bad })).toBeNull();
    }
  });

  it('every locale names the link', () => {
    expect(reporterCopy('en').ui.seeFix).toBe('See the fix');
    expect(reporterCopy('ja').ui.seeFix).toBe('修正内容を見る');
    for (const locale of REPORTER_LOCALES) {
      expect(reporterCopy(locale).ui.seeFix.trim().length).toBeGreaterThan(0);
    }
  });
});
