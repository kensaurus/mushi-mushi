/**
 * One llm_invocations row is one Langfuse generation, with the row's own cost
 * (ADR 0039, amendment 2026-12-23). Real telemetry, price book, tracer and
 * PII scrubber; only the network and the database are fakes. `claude-opus-5-7`
 * is invented: a price row is all it needs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    child: () => noop,
  };
  return { log: noop };
});
const reportError = vi.hoisted(() => vi.fn());
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError }));

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }));
vi.mock('../../supabase/functions/_shared/byok.ts', () => ({
  resolveLlmKey: async () => ({ key: 'sk-env', source: 'env' }),
  markKeyStatus: async () => {},
  markKeyUsed: async () => {},
  projectOpenRouterPrivacy: async () => 'off',
}));

const env: Record<string, string | undefined> = {};
(globalThis as unknown as { Deno: unknown }).Deno = { env: { get: (k: string) => env[k] } };

import { setLlmPriceSource } from '../../supabase/functions/_shared/llm-cost.ts';
import { generateAndStoreEmbedding } from '../../supabase/functions/_shared/embeddings.ts';
import { createTrace } from '../../supabase/functions/_shared/observability.ts';
import {
  logLlmInvocation,
  type LlmInvocationRecord,
} from '../../supabase/functions/_shared/telemetry.ts';
import { fixturePriceSource } from './fixtures/price-book.ts';
import type { PriceBookRow } from '../../supabase/functions/_shared/kensaurus-spine/price.ts';

const OPUS_5_7 = {
  provider: 'anthropic',
  model: 'claude-opus-5-7',
  unit_kind: 'tokens',
  source: 'pricing_page',
  effective_from: '2026-01-01T00:00:00Z',
  input_per_mtok_micro: 4_000_000,
  output_per_mtok_micro: 20_000_000,
  cached_input_per_mtok_micro: 200_000,
  cache_write_5m_per_mtok_micro: 5_000_000,
};

interface Sent {
  traceId: string;
  name: string;
  type?: string;
  attrs: Record<string, unknown>;
}
let sent: Sent[];
let rows: Record<string, unknown>[];
let insertError: { message: string } | null;
let insertThrows = false;
let respond: () => Response;
let background: Promise<unknown>[];

const db = {
  from: () => ({
    insert: async (row: Record<string, unknown>) => {
      if (insertThrows) throw new Error('connection reset');
      if (!insertError) rows.push(row);
      return { error: insertError };
    },
    upsert: async () => ({ error: null }),
  }),
} as never;

beforeEach(() => {
  sent = [];
  rows = [];
  insertError = null;
  insertThrows = false;
  background = [];
  reportError.mockReset();
  respond = () => new Response('{}', { status: 200 });
  Object.assign(env, {
    LANGFUSE_SECRET_KEY: 'sk',
    LANGFUSE_PUBLIC_KEY: 'pk',
    LANGFUSE_BASE_URL: 'https://lf.example',
    LANGFUSE_TRACE_EMBEDDINGS: undefined,
  });
  setLlmPriceSource(fixturePriceSource([], [OPUS_5_7]));
  vi.stubGlobal('EdgeRuntime', { waitUntil: (p: Promise<unknown>) => void background.push(p) });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as {
        resourceSpans?: {
          scopeSpans: {
            spans: {
              traceId: string;
              name: string;
              attributes: { key: string; value: Record<string, unknown> }[];
            }[];
          }[];
        }[];
      };
      for (const s of body.resourceSpans?.[0]?.scopeSpans[0]?.spans ?? []) {
        const attrs = Object.fromEntries(
          s.attributes.map((a) => [a.key, Object.values(a.value)[0]]),
        );
        sent.push({
          traceId: s.traceId,
          name: s.name,
          type: attrs['langfuse.observation.type'] as string,
          attrs,
        });
      }
      return respond();
    }),
  );
});
afterEach(() => {
  setLlmPriceSource(null);
  vi.unstubAllGlobals();
});

const call = (over: Partial<LlmInvocationRecord> = {}): LlmInvocationRecord => ({
  projectId: 'p1',
  reportId: 'r1',
  functionName: 'classify-report',
  stage: 'stage2',
  primaryModel: 'claude-opus-5-7',
  usedModel: 'claude-opus-5-7',
  fallbackUsed: false,
  status: 'success',
  latencyMs: 1200,
  inputTokens: 1_000,
  outputTokens: 500,
  cacheReadInputTokens: 2_000,
  cacheCreationInputTokens: 100,
  ...over,
});
async function log(over: Partial<LlmInvocationRecord> = {}) {
  const result = await logLlmInvocation(db, call(over));
  await Promise.all(background);
  return result;
}
const generations = () => sent.filter((s) => s.type === 'generation' || s.type === 'embedding');
const json = (s: Sent, key: string) => JSON.parse(String(s.attrs[key]));

describe('a call that was priced', () => {
  it('reaches Langfuse with the cost of its row, and cached tokens apart from the rest', async () => {
    await log();
    const [g] = generations();
    expect(generations()).toHaveLength(1);
    expect(rows[0].cost_usd).toBeCloseTo(0.0149, 9);
    expect(json(g, 'langfuse.observation.cost_details')).toEqual({ total: rows[0].cost_usd });
    expect(json(g, 'langfuse.observation.usage_details')).toEqual({
      input: 1_000,
      output: 500,
      cache_read_input_tokens: 2_000,
      cache_creation_input_tokens: 100,
    });
    expect(g.attrs['langfuse.observation.model.name']).toBe('claude-opus-5-7');
  });

  it("counts an OpenAI call's cached tokens once, though its input includes them", async () => {
    await log({
      usedModel: 'gpt-5.4-mini',
      primaryModel: 'gpt-5.4-mini',
      cacheCreationInputTokens: 0,
      inputTokens: 3_000,
    });
    expect(json(generations()[0], 'langfuse.observation.usage_details')).toEqual({
      input: 1_000,
      output: 500,
      cache_read_input_tokens: 2_000,
    });
  });

  it('a new OpenAI release is priced like any other, on the row and in Langfuse', async () => {
    const sol: PriceBookRow = {
      provider: 'openai',
      model: 'gpt-6.9-sol',
      unit_kind: 'tokens',
      input_per_mtok_micro: 2_000_000,
      output_per_mtok_micro: 10_000_000,
      cached_input_per_mtok_micro: 100_000,
      effective_from: '2026-01-01T00:00:00Z',
      source: 'pricing_page',
    };
    setLlmPriceSource(fixturePriceSource([], [sol]));
    await log({
      usedModel: 'gpt-6.9-sol',
      primaryModel: 'gpt-6.9-sol',
      inputTokens: 3_000,
      cacheCreationInputTokens: 0,
    });
    // 1,000 fresh at $2, 2,000 cached at $0.10, 500 out at $10, per million.
    expect(rows[0].cost_usd).toBeCloseTo(0.0072, 9);
    const [g] = generations();
    expect(json(g, 'langfuse.observation.cost_details')).toEqual({ total: rows[0].cost_usd });
    expect(json(g, 'langfuse.observation.usage_details')).toEqual({
      input: 1_000,
      output: 500,
      cache_read_input_tokens: 2_000,
    });
  });

  it("sends the vendor's own charge when that is what the row holds", async () => {
    await log({ vendorCostUsd: 0.0001234567890123 });
    expect(json(generations()[0], 'langfuse.observation.cost_details')).toEqual({
      total: 0.0001234567890123,
    });
  });
});

describe('a call with no price', () => {
  it('has no cost and no usage Langfuse could price itself; the reason and the tokens are metadata', async () => {
    await log({ usedModel: 'claude-made-up-9' });
    const [g] = generations();
    expect(rows[0].cost_usd).toBeNull();
    for (const key of Object.keys(g.attrs))
      expect(key).not.toMatch(/cost_details|usage_details|gen_ai\.usage/);
    expect(g.attrs['langfuse.observation.metadata.unpricedReason']).toBe(rows[0].unpriced_reason);
    expect(g.attrs['langfuse.observation.metadata.totalInputTokens']).toBe('3100');
  });

  it('an answer whose tokens were never counted is unknown on the row and in Langfuse, not free', async () => {
    await log({ inputTokens: NaN, outputTokens: NaN, cacheReadInputTokens: null, cacheCreationInputTokens: null });
    expect(rows).toEqual([
      expect.objectContaining({
        input_tokens: null,
        output_tokens: null,
        cost_usd: null,
        price_source: null,
        unpriced_reason: 'usage unknown: the provider sent no token counts',
      }),
    ]);
    const [g] = generations();
    for (const key of Object.keys(g.attrs))
      expect(key).not.toMatch(/cost_details|usage_details|gen_ai\.usage|TotalInputTokens|totalInputTokens/);
    expect(g.attrs['langfuse.observation.metadata.unpricedReason']).toBe(rows[0].unpriced_reason);
  });

  it('a failed call that used nothing has no cost either', async () => {
    await log({
      status: 'error',
      errorMessage: 'jane@example.com wrote a secret',
      inputTokens: null,
      outputTokens: null,
      cacheReadInputTokens: null,
      cacheCreationInputTokens: null,
    });
    expect(rows[0]).toMatchObject({ cost_usd: 0, price_source: 'no_usage' });
    const [g] = generations();
    expect(g.attrs).not.toHaveProperty('langfuse.observation.cost_details');
    expect(g.attrs['langfuse.observation.level']).toBe('ERROR');
    expect(JSON.stringify(sent)).not.toContain('wrote a secret');
  });
});

describe('the trace id', () => {
  it('is made for a call whose function has no trace, and stored on its row, where a deletion finds it', async () => {
    await log();
    expect(rows[0].langfuse_trace_id).toMatch(/^[0-9a-f]{32}$/);
    expect(rows[0].langfuse_trace_id).toBe(generations()[0].traceId);
    expect(rows[0].report_id).toBe('r1');
    expect(generations()[0].attrs['langfuse.trace.name']).toBe('classify-report');
  });

  it("is the function's own where it has a trace: one trace, one generation, its name kept", async () => {
    const trace = createTrace('ask-mushi-stream', { projectId: 'p1' });
    trace.span('llm').end({ model: 'claude-opus-5-7', inputTokens: 1_000, outputTokens: 500 });
    await log({ langfuseTraceId: trace.id });
    await trace.end();
    expect(new Set(sent.map((s) => s.traceId))).toEqual(new Set([trace.id]));
    expect(generations()).toHaveLength(1);
    expect(new Set(sent.map((s) => s.attrs['langfuse.trace.name']))).toEqual(
      new Set(['ask-mushi-stream']),
    );
  });

  it.each([
    ['api', 'ux-scorecard'],
    ['api', 'ux-scorecard-group'],
    ['ci-sync', 'ux-scorecard'],
    ['agent-pr-review', 'pr_review'],
    ['test-gen-from-report', 'acceptance-check'],
    ['library-modernizer', 'dependency-audit'],
    ['inventory-propose', 'propose'],
    ['fix-verifier', 'second_review'],
    ['mistake-clusterer', 'cluster-coherence'],
    ['release-builder', 'release-notes'],
    ['some-new-function', undefined],
  ])(
    '%s %s, which opens no trace, gets one: one row, one generation, one id',
    async (functionName, stage) => {
      await log({ functionName, stage });
      expect(rows).toHaveLength(1);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        type: 'generation',
        name: stage ? `${functionName}.${stage}` : functionName,
        traceId: rows[0].langfuse_trace_id,
      });
    },
  );

  it("the function's own span keeps its name, time, model and error beside the generation", async () => {
    const trace = createTrace('judge-batch', { projectId: 'p1' });
    trace
      .span('judge.score')
      .end({ model: 'claude-opus-5-7', latencyMs: 900, error: 'bad answer' });
    await log({ langfuseTraceId: trace.id, status: 'error' });
    const span = sent.find((s) => s.type === 'span')!;
    expect(span).toMatchObject({ name: 'judge.score', traceId: trace.id });
    expect(span.attrs).toMatchObject({
      'langfuse.observation.level': 'ERROR',
      'langfuse.observation.status_message': 'bad answer',
      'langfuse.observation.metadata.latencyMs': '900',
      'langfuse.observation.metadata.model': 'claude-opus-5-7',
    });
    expect(span.attrs).toHaveProperty('langfuse.observation.metadata.durationMs');
    expect(generations()[0].attrs['langfuse.observation.level']).toBe('ERROR');
  });

  it('is not made, and nothing is sent, when Langfuse is not set up', async () => {
    env.LANGFUSE_SECRET_KEY = undefined;
    await log();
    expect(rows[0].langfuse_trace_id).toBeNull();
    expect(sent).toEqual([]);
  });

  it('nothing is sent for a row that was not written: no row would lead a deletion to it', async () => {
    insertError = { message: 'down' };
    expect(await log()).toEqual({ error: 'down' });
    expect(sent).toEqual([]);
  });

  it('a database that throws does not break the caller either, and nothing is sent', async () => {
    insertThrows = true;
    expect((await log()).error).toContain('connection reset');
    expect(sent).toEqual([]);
  });
});

describe('embeddings', () => {
  const embedding = {
    usedModel: 'text-embedding-3-small',
    primaryModel: 'text-embedding-3-small',
    functionName: 'rag',
    stage: 'embedding',
    outputTokens: 0,
    cacheReadInputTokens: null,
    cacheCreationInputTokens: null,
  };

  it('stay out: one row with its cost, no trace id, nothing sent, even from a function with a trace', async () => {
    await log(embedding);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ stage: 'embedding', langfuse_trace_id: null });
    expect(rows[0].cost_usd).toBeGreaterThan(0);
    await log({ ...embedding, langfuseTraceId: 'a'.repeat(32) });
    expect(sent).toEqual([]);
  });

  it('are told by the kind of call, never by the name of the model', async () => {
    await log({ ...embedding, usedModel: 'vector-one', primaryModel: 'vector-one' });
    expect(sent).toEqual([]);
    await log({ ...embedding, stage: 'rerank' });
    expect(generations().map((g) => g.type)).toEqual(['generation']);
  });

  it("a report's own embedding step opens no trace, and its row names none", async () => {
    vi.mocked(fetch).mockImplementationOnce(
      async () =>
        new Response(JSON.stringify({ data: [{ embedding: [0.1] }], usage: { total_tokens: 9 } })),
    );
    await generateAndStoreEmbedding('r1', 'the button does nothing', { projectId: 'p1' });
    await vi.waitFor(() => expect(rows).toHaveLength(1));
    await Promise.all(background);
    expect(rows[0]).toMatchObject({ stage: 'embedding', langfuse_trace_id: null });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('are sent when the deployment asks for them', async () => {
    env.LANGFUSE_TRACE_EMBEDDINGS = 'on';
    await log(embedding);
    expect(generations().map((g) => g.type)).toEqual(['embedding']);
    expect(rows[0].langfuse_trace_id).toBe(generations()[0].traceId);
  });
});

describe('a tracer that fails', () => {
  it('never fails or delays the call it describes', async () => {
    respond = () => new Response('no', { status: 401 });
    let slow!: () => void;
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise((r) => {
          slow = () => r(respond());
        }),
    );
    expect(await logLlmInvocation(db, call())).toEqual({ error: null });
    await vi.waitFor(() => expect(slow).toBeTypeOf('function'));
    slow();
    await Promise.all(background);
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it('a full Langfuse plan (429) is a log line, not an error per call', async () => {
    respond = () => new Response('limit', { status: 429 });
    await log();
    expect(reportError).not.toHaveBeenCalled();
  }, 10_000);
});
