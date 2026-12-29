/**
 * FILE: packages/server/src/__tests__/report-ingest-array-bounds.test.ts
 * PURPOSE: Every array a public ingest request can send has a length cap.
 *          zod collects one issue per failing element with no limit
 *          (GHSA-mrhx-c7xc-m3w5), so an unbounded array in a request body
 *          lets one POST exhaust the edge function's memory, and `.max()`
 *          alone does not stop it in zod 3 (see `_shared/bounded-array.ts`).
 *          A list that comes along with a report is shortened, never a reason to
 *          refuse it: Cheezu keeps 200 steps, and until 2026-12-29 the 101st
 *          lost the person's whole report.
 *          The caps sit well above what the SDKs buffer (web: 50 console,
 *          30 network, 120 timeline; React Native: 100 console, 50 network).
 */

import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { newestOf } from '../../supabase/functions/_shared/bounded-array.ts';
import { reportSubmissionSchema } from '../../supabase/functions/_shared/schemas.ts';
import { inventorySchema } from '../../supabase/functions/_shared/inventory.ts';

const base = {
  projectId: 'proj_bounds',
  category: 'bug',
  description: 'The save button does nothing',
  environment: {
    userAgent: 'Mozilla/5.0',
    platform: 'web',
    language: 'en',
    viewport: { width: 1280, height: 800 },
    url: 'https://example.com/settings',
    referrer: '',
    timestamp: '2026-11-26T00:00:00.000Z',
    timezone: 'UTC',
  },
  reporterToken: 'mushi_0f6e7d8c-1b2a-4c3d-9e8f-7a6b5c4d3e2f', // gitleaks:allow — fake reporter token fixture
  createdAt: '2026-11-26T00:00:00.000Z',
};

const consoleLog = { level: 'error', message: 'boom', timestamp: 1 };
const networkLog = { method: 'GET', url: '/x', status: 500, duration: 10, timestamp: 1 };
const timelineEntry = { ts: 1, kind: 'click', payload: {} };

const step = { timestamp: 1, category: 'ui.tap', level: 'info', message: 'Save' };

const times = <T>(n: number, v: T): T[] => Array.from({ length: n }, () => v);

describe('report ingest array caps', () => {
  it('accepts the largest buffers the SDKs send', () => {
    const r = reportSubmissionSchema.safeParse({
      ...base,
      consoleLogs: times(100, consoleLog),
      networkLogs: times(50, networkLog),
      timeline: times(120, timelineEntry),
    });
    expect(r.success).toBe(true);
  });

  it.each([
    ['consoleLogs', consoleLog, 'timestamp', 500],
    ['networkLogs', networkLog, 'timestamp', 500],
    ['timeline', timelineEntry, 'ts', 500],
    ['replayEvents', { type: 2 }, 'timestamp', 500],
    ['breadcrumbs', step, 'timestamp', 100],
  ])('keeps the newest %s and accepts the report', (field, entry, at, max) => {
    const sent = Array.from({ length: max + 100 }, (_, i) => ({ ...entry, [at]: i }));
    const r = reportSubmissionSchema.safeParse({ ...base, [field]: sent });
    expect(r.success).toBe(true);
    const kept = (r.data as unknown as Record<string, Record<string, number>[]>)[field]!;
    expect(kept.map((e) => e[at])).toEqual(sent.slice(-max).map((e) => (e as Record<string, unknown>)[at]));
  });

  it('leaves out an entry it cannot read and keeps the others', () => {
    const r = reportSubmissionSchema.safeParse({
      ...base,
      consoleLogs: [consoleLog, { level: 'nope' }, null, consoleLog],
      networkLogs: 'not a list',
      breadcrumbs: [{ ...step, category: 'swipe', level: 'loud', message: 'x'.repeat(3_000) }, { message: 'no time' }],
    });
    expect(r.success).toBe(true);
    expect(r.data!.consoleLogs).toEqual([consoleLog, consoleLog]);
    expect(r.data!.networkLogs).toBeUndefined();
    // A kind of step this server does not know yet is still a step; its text is cut at ingest.
    expect(r.data!.breadcrumbs).toMatchObject([{ category: 'custom', level: 'info', timestamp: 1 }]);
  });

  it('looks at no more entries than it keeps, and holds no issue for a bad one', () => {
    let looked = 0;
    const entry = z.unknown().refine(() => (looked++, false));
    const r = newestOf(entry, 500).safeParse(times(20_000, {}));
    expect(r).toEqual({ success: true, data: [] });
    expect(looked).toBe(500);
  });
});

describe('inventory.yaml array caps', () => {
  const page = { id: 'home', path: '/' };
  const inventory = {
    schema_version: '2.0',
    app: { id: 'bounds', name: 'Bounds', base_url: 'https://example.com' },
    pages: [page],
  };

  it('rejects more than 1000 pages', () => {
    const pages = Array.from({ length: 1001 }, (_, i) => ({ id: `p${i}`, path: `/p${i}` }));
    const r = inventorySchema.safeParse({ ...inventory, pages });
    expect(r.success).toBe(false);
    expect(r.error?.issues.some((i) => i.path[0] === 'pages' && i.code === 'too_big')).toBe(true);
  });
});
