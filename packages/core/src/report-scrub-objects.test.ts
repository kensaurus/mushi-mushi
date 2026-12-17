/**
 * Metadata holds more than plain objects. The scrub copies a value key by key, and a Date or a URL
 * has no keys of its own, so each was sent as `{}` (2026-12-18). What is sent must be what JSON
 * would have sent, scrubbed.
 */
import { describe, expect, it } from 'vitest';
import { scrubReport } from './report-scrub';
import type { MushiReport } from './types';

const WHEN = '2026-12-17T12:30:45.000Z';

function sentMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const report = { description: 'x', metadata } as unknown as MushiReport;
  return JSON.parse(JSON.stringify(scrubReport(report))).metadata;
}

describe('scrubReport metadata that is not a plain object', () => {
  it('sends a Date as its ISO text, at any depth', () => {
    expect(sentMetadata({ at: new Date(WHEN), order: { items: [{ shipped: new Date(WHEN) }] } })).toEqual({
      at: WHEN,
      order: { items: [{ shipped: WHEN }] },
    });
  });

  it('sends an invalid Date as null, as JSON does', () => {
    expect(sentMetadata({ at: new Date('nope') })).toEqual({ at: null });
  });

  it('sends a URL as its address', () => {
    expect(sentMetadata({ page: new URL('https://app.example/orders/7') })).toEqual({ page: 'https://app.example/orders/7' });
  });

  it('scrubs what toJSON returns, text or object', () => {
    const sent = sentMetadata({
      page: new URL('https://app.example/cb?token=opaque-value-123'),
      owner: { toJSON: () => 'jake@example.com' },
      account: { toJSON: () => ({ contact: 'jake@example.com', plan: 'pro' }) },
    });
    const text = JSON.stringify(sent);
    expect(text).not.toContain('opaque-value-123');
    expect(text).not.toContain('jake@example.com');
    expect(sent.account).toMatchObject({ plan: 'pro' });
  });

  it('loses only the value that throws, never the report', () => {
    const broken = {
      toJSON() {
        throw new Error('not loaded');
      },
    };
    const getter = Object.defineProperty({}, 'total', {
      enumerable: true,
      get() {
        throw new Error('not loaded');
      },
    });
    expect(sentMetadata({ broken, getter, list: [broken, 1], plan: 'pro' })).toEqual({ list: [null, 1], plan: 'pro' });
  });

  it('keeps an object whose toJSON returns itself or a copy with toJSON', () => {
    const self = {
      plan: 'pro',
      owner: 'jake@example.com',
      toJSON() {
        return this;
      },
    };
    const copy = {
      plan: 'pro',
      toJSON() {
        return { ...this };
      },
    };
    const sent = sentMetadata({ self, copy });
    expect(sent).toMatchObject({ self: { plan: 'pro' }, copy: { plan: 'pro' } });
    expect(JSON.stringify(sent)).not.toContain('jake@example.com');
  });

  it('drops a function, even one with a toJSON', () => {
    const fn = Object.assign(() => 0, { toJSON: () => 'jake@example.com' });
    expect(sentMetadata({ fn, nested: { fn }, plan: 'pro' })).toEqual({ nested: {}, plan: 'pro' });
  });
});
