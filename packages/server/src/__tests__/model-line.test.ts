/**
 * The successor rule (ADR 0039, amendment 2026-12-23). `claude-opus-5-7`, `claude-sonnet-5-7` and
 * `gpt-6.9-sol` are invented: no file names them, and the rule must know them all the same.
 */
import { describe, expect, it } from 'vitest';
import {
  isLaterOnLine,
  isSuccessor,
  newestPerLine,
  parseModelLine,
} from '../../supabase/functions/_shared/model-line.ts';

const OPUS = { input: 4, output: 20, cacheRead: 0.2, cacheWrite5m: 5, cacheWrite1h: 8 };
const SOL = { input: 2, output: 10, cacheRead: 0.1, cacheWrite5m: 2.5, cacheWrite1h: null };

describe('parseModelLine', () => {
  it.each([
    ['claude-opus-5-6', 'claude-opus', [5, 6], false],
    ['claude-opus-5', 'claude-opus', [5], false],
    ['claude-3-5-sonnet', 'claude-sonnet', [3, 5], false],
    ['openai/gpt-6.2-sol', 'gpt-sol', [6, 2], false],
    ['gpt-6.3-astra-healthcare', 'gpt-astra-healthcare', [6, 3], false],
    ['grok-4.7?reasoning_effort=xhigh', 'grok', [4, 7], false],
    ['claude-haiku-4-5-20251001', 'claude-haiku', [4, 5], true],
    ['gpt-5.5-2026-04-23', 'gpt', [5, 5], true],
    ['gpt-4-0613', 'gpt', [4], true],
    ['claude-opus-5-7-preview', 'claude-opus-preview', [5, 7], true],
  ])('%s', (id, line, version, special) => {
    expect(parseModelLine(id)).toEqual({ line, version, special });
  });

  it.each(['', 'claude-mythos-preview', 'gpt-latest', 'a-1-b-2', 'opus'])(
    '%s has no line',
    (id) => {
      expect(parseModelLine(id)).toBeNull();
    },
  );
});

describe('isSuccessor', () => {
  it.each([
    ['claude-opus-5-7', OPUS, 'claude-opus-5-6', OPUS, true],
    ['gpt-6.9-sol', SOL, 'gpt-6.2-sol', SOL, true],
    ['claude-opus-5-7', { ...OPUS, input: 3 }, 'claude-opus-5-6', OPUS, true],
    ['claude-opus-5-7', { ...OPUS, output: 21 }, 'claude-opus-5-6', OPUS, false],
    ['claude-opus-5-7', { ...OPUS, cacheRead: null }, 'claude-opus-5-6', OPUS, false],
    ['claude-opus-5-7', null, 'claude-opus-5-6', OPUS, false],
    ['claude-sonnet-5-7', SOL, 'claude-opus-5-6', OPUS, false],
    ['claude-opus-5-7-preview', OPUS, 'claude-opus-5-6', OPUS, false],
    ['claude-opus-5-7-20270101', OPUS, 'claude-opus-5-6', OPUS, false],
    ['claude-opus-5-7-fast', OPUS, 'claude-opus-5-6', OPUS, false],
    ['gpt-6.9-sol-batch', SOL, 'gpt-6.2-sol-batch', SOL, false],
    ['gpt-6.9-sol-rc1', SOL, 'gpt-6.2-sol-rc1', SOL, false],
    ['gpt-6.9-sol-healthcare', SOL, 'gpt-6.2-sol', SOL, false],
    ['claude-opus-5-5', OPUS, 'claude-opus-5-6', OPUS, false],
    ['claude-opus-5-6', OPUS, 'claude-opus-5-6', OPUS, false],
  ])('%s %j after %s: %s', (next, nextPrices, prev, prevPrices, expected) => {
    expect(isSuccessor({ id: next, prices: nextPrices }, { id: prev, prices: prevPrices })).toBe(
      expected,
    );
  });

  it('refuses a smaller context, and only when both are known', () => {
    const prev = { id: 'claude-opus-5-6', prices: OPUS, contextTokens: 1_000_000 };
    expect(isSuccessor({ id: 'claude-opus-5-7', prices: OPUS, contextTokens: 200_000 }, prev)).toBe(
      false,
    );
    expect(isSuccessor({ id: 'claude-opus-5-7', prices: OPUS, contextTokens: null }, prev)).toBe(
      true,
    );
  });

  it('compares versions as numbers', () => {
    expect(isLaterOnLine('gpt-6.10-sol', 'gpt-6.9-sol')).toBe(true);
    expect(isLaterOnLine('claude-opus-5', 'claude-opus-5-0')).toBe(false);
  });
});

it('newestPerLine leaves snapshots, previews and older releases out', () => {
  expect(
    newestPerLine([
      'claude-opus-5-5',
      'claude-opus-5-7',
      'claude-opus-5-8-preview',
      'claude-haiku-4-5-20251001',
      'claude-haiku-4-5',
      'claude-opus-5-6',
    ]),
  ).toEqual(['claude-opus-5-7', 'claude-haiku-4-5']);
});
