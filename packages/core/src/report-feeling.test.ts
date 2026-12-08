/**
 * The reporter's optional "What happened?" choice (ADR 0131). The SDK's list
 * must stay the server's REPORTER_FEELINGS, value for value and in order: the
 * server drops a value it does not know, so a drifted SDK choice would be
 * lost without an error. The server file is read as text (it is Deno code).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MUSHI_REPORT_FEELINGS, isMushiReportFeeling, type MushiReport, type MushiReportFeeling } from './index';

const SERVER = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../server/supabase/functions/_shared/experience-breakdown.ts',
);

function serverFeelings(): string[] {
  const src = fs.readFileSync(SERVER, 'utf8');
  const start = src.indexOf('export const REPORTER_FEELINGS');
  expect(start, 'REPORTER_FEELINGS not found').toBeGreaterThan(-1);
  const body = src.slice(start, src.indexOf('] as const', start));
  return [...body.matchAll(/'([a-z_]+)'/g)].map((m) => m[1] as string);
}

describe('MUSHI_REPORT_FEELINGS', () => {
  it('lists the seven choices in display order', () => {
    expect(MUSHI_REPORT_FEELINGS).toEqual([
      'nothing_happened',
      'lost_or_reverted',
      'not_expected',
      'stuck_after_error',
      'dont_know_what_to_do',
      'changed_on_its_own',
      'numbers_dont_add_up',
    ]);
  });

  it('matches the server REPORTER_FEELINGS', () => {
    expect(serverFeelings()).toEqual([...MUSHI_REPORT_FEELINGS]);
  });

  it('isMushiReportFeeling accepts only the listed values', () => {
    for (const f of MUSHI_REPORT_FEELINGS) expect(isMushiReportFeeling(f)).toBe(true);
    for (const v of ['', 'Nothing happened', 'NOTHING_HAPPENED', 'ack', null, undefined, 3, {}]) {
      expect(isMushiReportFeeling(v)).toBe(false);
    }
  });

  it('rides on MushiReport as an optional field', () => {
    const feeling: MushiReportFeeling = 'numbers_dont_add_up';
    const base = { id: 'r', projectId: 'p', category: 'bug', description: 'd', reporterToken: 't', createdAt: 'now' } as const;
    const withChoice = { ...base, feeling } as Omit<MushiReport, 'environment'>;
    const without = { ...base } as Omit<MushiReport, 'environment'>;
    expect(withChoice.feeling).toBe('numbers_dont_add_up');
    expect(JSON.parse(JSON.stringify(without))).not.toHaveProperty('feeling');
  });
});
