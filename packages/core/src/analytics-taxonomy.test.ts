/**
 * FILE: packages/core/src/analytics-taxonomy.test.ts
 * PURPOSE: Pin the page-view vocabulary. Before 2026-09-22 the SDK's
 *          autoPageviews emitted `pageview`, a name outside MUSHI_EVENTS, and
 *          the docs site tracked only three routes, so visits undercounted
 *          every other docs page.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HABIT_EVENTS, MUSHI_EVENTS, isValidEventName } from './analytics-taxonomy';
import { CONSOLE_EVENTS } from './console-events';
import * as SDK from './index';

describe('page-view events', () => {
  it('page_view is a taxonomy event for every surface that auto-tracks pages', () => {
    expect(isValidEventName('page_view')).toBe(true);
    expect(MUSHI_EVENTS.page_view.surface).toEqual(['web', 'docs', 'console']);
    expect(MUSHI_EVENTS.page_view.required).toEqual([]);
  });

  it('docs_page_view is a docs event that requires its route', () => {
    expect(MUSHI_EVENTS.docs_page_view.surface).toBe('docs');
    expect(MUSHI_EVENTS.docs_page_view.required).toEqual(['route']);
  });

  it('the pre-rename name stays out of the taxonomy', () => {
    expect('pageview' in MUSHI_EVENTS).toBe(false);
  });
});

describe('server activation events', () => {
  // emitProductEvent drops any name outside MUSHI_EVENTS with only a warn, so
  // a missing entry here silently empties the funnel step.
  it('first_diagnosis_ready is a server event keyed on its project', () => {
    expect(isValidEventName('first_diagnosis_ready')).toBe(true);
    expect(MUSHI_EVENTS.first_diagnosis_ready.surface).toBe('server');
    expect(MUSHI_EVENTS.first_diagnosis_ready.required).toEqual(['project_id']);
  });
});

describe('console diagnosis events', () => {
  // POST /v1/sdk/events drops every event whose taxonomy surface is only
  // 'server' (SERVER_OWNED_EVENTS), so a console-emitted name must not be one.
  it('diagnosis_viewed is a console event keyed on report, project and surface', () => {
    expect(isValidEventName('diagnosis_viewed')).toBe(true);
    expect(MUSHI_EVENTS.diagnosis_viewed.surface).toBe('console');
    expect(MUSHI_EVENTS.diagnosis_viewed.required).toEqual(['report_id', 'project_id', 'surface']);
  });

  it('a sample diagnosis view is not a habit event', () => {
    expect(HABIT_EVENTS).not.toContain('diagnosis_viewed');
  });
});

describe('starting point (ADR 0128)', () => {
  // The console emits it from the first-run question and from Change; Growth's change rate reads it.
  it('starting_point_chosen is a console event that requires goal, from and suggested', () => {
    expect(isValidEventName('starting_point_chosen')).toBe(true);
    expect(CONSOLE_EVENTS.starting_point_chosen.surface).toBe('console');
    expect(CONSOLE_EVENTS.starting_point_chosen.required).toEqual(['goal', 'from', 'suggested']);
  });

  // Console-only events stay out of the SDK entry: apps that install the SDK don't carry them.
  it('is not in the SDK entry: not in MUSHI_EVENTS, and index.ts never loads console-events', () => {
    expect(Object.prototype.hasOwnProperty.call(MUSHI_EVENTS, 'starting_point_chosen')).toBe(false);
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const index = readFileSync(path.join(dir, 'index.ts'), 'utf8');
    expect(index).not.toMatch(/console-events/);
    expect(Object.keys(SDK)).not.toContain('CONSOLE_EVENTS');
    expect(Object.keys(SDK.MUSHI_EVENTS)).not.toContain('starting_point_chosen');
  });
});
