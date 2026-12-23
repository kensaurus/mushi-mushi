/**
 * ADR 0039, amendment 2026-12-23: a model is known the day the registry holds it. `claude-opus-5-7`
 * and `gpt-6.9-sol` are invented; no file names them.
 */
import { describe, expect, it } from 'vitest';
import { createFakeDb } from './__stubs__/fake-query-recorder.ts';
import { isKnownModel, KNOWN_MODEL_IDS } from '../../supabase/functions/_shared/llm-cost.ts';
import { loadKnownModelIds } from '../../supabase/functions/_shared/known-models.ts';
import { recordLlmUsage, servedModel } from '../../supabase/functions/_shared/llm-usage.ts';
import { pdcaModelError } from '../../supabase/functions/_shared/pdca-models.ts';
(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } };

const REGISTRY = [
  'claude-opus-5-7',
  'gpt-6.9-sol',
  'gpt-4.1-2025-04-14',
  'claude-opus-5-8-preview',
];
const withRegistry = (ids: string[] | Error) =>
  createFakeDb((q) => {
    if (q.table !== 'model_registry') return { data: null };
    if (ids instanceof Error) return { data: null, error: { message: ids.message } };
    return { data: ids.map((model_id) => ({ model_id })) };
  });

describe('loadKnownModelIds', () => {
  it('knows what the registry holds, without snapshots and previews, and everything in the list', async () => {
    const { db, queries } = withRegistry(REGISTRY);
    const known = await loadKnownModelIds(db);
    expect([...known].filter((id) => !KNOWN_MODEL_IDS.has(id))).toEqual([
      'claude-opus-5-7',
      'gpt-6.9-sol',
    ]);
    for (const id of KNOWN_MODEL_IDS) expect(known.has(id)).toBe(true);
    await loadKnownModelIds(db);
    expect(queries).toHaveLength(1);
  });

  it.each([
    ['the registry is empty', withRegistry([])],
    ['the registry cannot be read', withRegistry(new Error('down'))],
    ['there is no database', { db: null }],
  ])('falls back to the list when %s', async (_name, { db }) => {
    expect(await loadKnownModelIds(db)).toBe(KNOWN_MODEL_IDS);
  });
});

describe('a new model is accepted by name', () => {
  it('for a PDCA run, while a typo is still refused', async () => {
    const known = await loadKnownModelIds(withRegistry(REGISTRY).db);
    expect(pdcaModelError('primary_model', 'claude-opus-5-7', known)).toBeNull();
    expect(pdcaModelError('primary_model', 'claude-opus-5-7')).toContain('is not a Claude model');
    expect(pdcaModelError('primary_model', 'claude-foo', known)).toContain('is not a Claude model');
    expect(pdcaModelError('primary_model', 'gpt-6.9-sol', known)).toContain(
      'must be a Claude model id',
    );
  });

  it('as the model that served a call', async () => {
    const known = await loadKnownModelIds(withRegistry(REGISTRY).db);
    const served = (id: string) => ({ response: { modelId: id } });
    expect(servedModel(served('claude-opus-5-7'), 'claude-opus-5-5', known)).toBe(
      'claude-opus-5-7',
    );
    expect(servedModel(served('gpt-4.1-2025-04-14'), 'gpt-4.1', known)).toBe('gpt-4.1');
    expect(isKnownModel('openai/gpt-6.9-sol', known)).toBe(true);
  });

  it('and the usage row names it, reading the registry only when the served id is new', async () => {
    const ctx = { functionName: 'x', model: 'claude-opus-5-5' };
    const result = (id: string) => ({
      response: { modelId: id },
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    const { db, queries } = withRegistry(REGISTRY);
    await recordLlmUsage(db, ctx, { result: result('claude-opus-5-5') });
    expect(queries.some((q) => q.table === 'model_registry')).toBe(false);
    await recordLlmUsage(db, ctx, { result: result('claude-opus-5-7') });
    const rows = queries
      .filter((q) => q.table === 'llm_invocations' && q.op === 'insert')
      .map((q) => q.payload as { used_model: string });
    expect(rows.map((r) => r.used_model)).toEqual(['claude-opus-5-5', 'claude-opus-5-7']);
  });
});
