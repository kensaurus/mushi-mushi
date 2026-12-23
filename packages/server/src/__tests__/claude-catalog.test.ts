/**
 * The console's Claude pickers read their list and prices from the registry and the price list
 * (ADR 0039, amendment 2026-12-23). `claude-opus-5-7` and `claude-opus-5-8` are invented.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createFakeDb } from './__stubs__/fake-query-recorder.ts';
import { fixturePriceSource } from './fixtures/price-book.ts';
import { loadClaudeCatalog } from '../../supabase/functions/_shared/claude-catalog.ts';
import { setLlmPriceSource } from '../../supabase/functions/_shared/llm-cost.ts';
import type { PriceBookRow } from '../../supabase/functions/_shared/kensaurus-spine/price.ts';

afterEach(() => setLlmPriceSource(null));

const priced = (model: string, input: number, output: number): PriceBookRow => ({
  provider: 'anthropic',
  model,
  unit_kind: 'tokens',
  source: 'pricing_page',
  effective_from: '2026-01-01T00:00:00Z',
  input_per_mtok_micro: input,
  output_per_mtok_micro: output,
  cached_input_per_mtok_micro: 200_000,
  cache_write_5m_per_mtok_micro: 5_000_000,
});
const registry = (ids: Array<[string, number]>) =>
  createFakeDb((q) => ({
    data:
      q.table === 'model_registry'
        ? ids.map(([model_id, context_tokens]) => ({ model_id, context_tokens }))
        : null,
  }));
const M = 1_000_000;

describe('loadClaudeCatalog', () => {
  it('lists a new release first in its line, priced, and says which models it can stand in for', async () => {
    setLlmPriceSource(fixturePriceSource([], [priced('claude-opus-5-7', 4 * M, 20 * M)]));
    const { db } = registry([
      ['claude-opus-5-5', M],
      ['claude-opus-5-7', M],
      ['claude-opus-5-7-20270101', M],
      ['claude-opus-4-5', 200_000],
      ['claude-sonnet-5-5', M],
    ]);
    expect(await loadClaudeCatalog(db)).toEqual([
      {
        id: 'claude-opus-5-7',
        line: 'opus',
        current: true,
        price: { input: 4, output: 20 },
        follows: ['claude-opus-5-5'],
      },
      {
        id: 'claude-opus-5-5',
        line: 'opus',
        current: false,
        price: { input: 4, output: 20 },
        follows: [],
      },
      {
        id: 'claude-sonnet-5-5',
        line: 'sonnet',
        current: true,
        price: { input: 2, output: 10 },
        follows: [],
      },
    ]);
  });

  it('a dearer, unpriced or smaller release stands in for nothing', async () => {
    setLlmPriceSource(
      fixturePriceSource(
        [],
        [priced('claude-opus-5-7', 4 * M, 21 * M), priced('claude-opus-5-9', 4 * M, 20 * M)],
      ),
    );
    const { db } = registry([
      ['claude-opus-5-5', M],
      ['claude-opus-5-7', M],
      ['claude-opus-5-8', M],
      ['claude-opus-5-9', 200_000],
    ]);
    const got = await loadClaudeCatalog(db);
    expect(got.find((m) => m.id === 'claude-opus-5-8')!.price).toBeNull();
    expect(got.filter((m) => m.follows.includes('claude-opus-5-5'))).toEqual([]);
  });

  it('with no registry and no price list, still names the models in the code, without prices', async () => {
    let asked = 0;
    setLlmPriceSource({
      book: () => {
        asked++;
        return Promise.reject(new Error('down'));
      },
    });
    const got = await loadClaudeCatalog(registry([]).db);
    expect(got.map((m) => m.id)).toContain('claude-opus-5-5');
    expect(got.every((m) => m.price === null && m.follows.length === 0)).toBe(true);
    // Once per model: a price list that hangs is not waited for again, pair by pair.
    expect(asked).toBe(got.length);
  });
});
