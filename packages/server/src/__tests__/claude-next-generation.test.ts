/**
 * Claude 5.6 and later (ADR 0039, amendment 2026-12-23): the request a newer model gets without a
 * code change, and what happens when it stops with `schema_enforcement_failed`.
 * `claude-opus-5-7` is invented; nothing in the product names it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (globalThis as { Deno?: unknown }).Deno ??= { env: { get: () => undefined } };
});

const sdk = vi.hoisted(() => ({ create: vi.fn(), stream: vi.fn() }));

vi.mock('../../supabase/functions/_shared/ai-sdk.ts', () => {
  class NoObjectGeneratedError extends Error {
    usage: unknown;
    constructor(o: { message: string; usage: unknown }) {
      super(o.message);
      this.name = 'AI_NoObjectGeneratedError';
      this.usage = o.usage;
    }
    static isInstance = (e: unknown) =>
      (e as { name?: string })?.name === 'AI_NoObjectGeneratedError';
  }
  return {
    Anthropic: class {
      beta = { messages: { create: sdk.create, stream: sdk.stream } };
    },
    NoObjectGeneratedError,
    zodSchema: () => ({
      jsonSchema: { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
    }),
    parsePartialJson: (t: string) => ({ value: t }),
  };
});

import { z } from 'zod';
import {
  buildClaudeRequest,
  claudeModelTraits,
  SERVER_SIDE_FALLBACK_BETA,
  toClaudeOutputSchema,
} from '../../supabase/functions/_shared/claude-request.ts';
import {
  claudeGenerateObject,
  claudeStreamObject,
  claudeStreamText,
  requestFor,
} from '../../supabase/functions/_shared/claude-messages.ts';
import { buildLlmUsageRecord } from '../../supabase/functions/_shared/llm-usage.ts';
import { runWithRouteParams } from '../../supabase/functions/_shared/route-request-params.ts';

const NEWER = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-7', 'claude-sonnet-6'];

describe('the request a newer Claude model gets', () => {
  it.each([...NEWER, 'claude-fable-5-2'])(
    '%s: no sampling, every effort level, the server-side fallback',
    (model) => {
      expect(claudeModelTraits(model)).toEqual({
        acceptsSampling: false,
        effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
        serverSideFallback: true,
      });
      expect(buildClaudeRequest({ model, maxTokens: 100, prompt: 'hi' }).betas).toEqual([
        SERVER_SIDE_FALLBACK_BETA,
      ]);
    },
  );

  it.each([
    'claude-haiku-5-5',
    'claude-haiku-5-7',
    'claude-newline-7',
    'claude-fable-5',
    'claude-sonnet-5',
  ])('%s: never asks for a fallback the model may not have', (model) => {
    expect(claudeModelTraits(model).serverSideFallback).toBe(false);
  });

  it.each(NEWER)(
    '%s: effort is always written down, because the default changed to medium',
    (model) => {
      expect(
        buildClaudeRequest({ model, maxTokens: 100, prompt: 'hi' }).body.output_config,
      ).toEqual({ effort: 'medium' });
      expect(
        buildClaudeRequest({ model, maxTokens: 100, prompt: 'hi', effort: 'high' }).body
          .output_config,
      ).toEqual({ effort: 'high' });
    },
  );

  it('gives a family it has never seen the strictest rules, whatever its number', () => {
    expect(claudeModelTraits('claude-newline-1')).toEqual({
      acceptsSampling: false,
      effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
      serverSideFallback: false,
    });
  });

  it('leaves the effort of the models in use today unset when the caller sets none', () => {
    for (const model of ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']) {
      expect(buildClaudeRequest({ model, maxTokens: 100, prompt: 'hi' }).body).not.toHaveProperty(
        'output_config',
      );
    }
  });
});

describe("a route's thinking setting only reaches a model that takes it", () => {
  const body = (model: string, params: Record<string, unknown>) =>
    runWithRouteParams(
      params,
      async () => requestFor({ apiKey: 'k', model, prompt: 'hi' }) as Record<string, unknown>,
    );

  it.each([
    ['claude-opus-5-7', { type: 'disabled' }],
    ['claude-opus-5-6', { type: 'disabled' }],
    ['claude-opus-5-5', { type: 'disabled' }],
    ['claude-sonnet-5-6', { type: 'between_tools' }],
    ['claude-sonnet-5-5', { type: 'disabled' }],
    ['claude-haiku-5-5', { type: 'enabled', budget_tokens: 2000 }],
    ['claude-fable-5-2', { type: 'disabled' }],
  ])('%s drops %j', async (model, thinking) => {
    expect(await body(model, { thinking })).not.toHaveProperty('thinking');
  });

  it('asks for low effort where thinking was meant to be off and no effort is set', async () => {
    expect(
      (await body('claude-sonnet-5-6', { thinking: { type: 'between_tools' } })).output_config,
    ).toEqual({ effort: 'low' });
    expect(
      (await body('claude-sonnet-5-6', { thinking: { type: 'disabled' }, effort: 'high' }))
        .output_config,
    ).toEqual({ effort: 'high' });
  });

  it.each([
    ['claude-sonnet-5-5', { type: 'between_tools' }],
    ['claude-haiku-5-5', { type: 'disabled' }],
    ['claude-sonnet-5', { type: 'disabled' }],
    ['claude-opus-5-7', { type: 'adaptive' }],
  ])('%s keeps %j', async (model, thinking) => {
    expect((await body(model, { thinking })).thinking).toEqual(thinking);
  });

  it('drops "off" above high effort where the model refuses the pair', async () => {
    expect(
      await body('claude-haiku-5-5', { thinking: { type: 'disabled' }, effort: 'max' }),
    ).not.toHaveProperty('thinking');
  });
});

describe('nullable, which is not JSON Schema', () => {
  it('becomes a type that takes null', () => {
    const out = toClaudeOutputSchema({
      type: 'object',
      properties: {
        name: { type: 'string', nullable: true, description: 'who' },
        level: { type: 'string', enum: ['a', 'b'], nullable: true },
        plain: { type: 'string', nullable: false },
        either: { anyOf: [{ type: 'string' }, { type: 'number' }], nullable: true },
        inner: { type: 'object', properties: { x: { type: 'number' } }, nullable: true },
      },
    }) as { properties: Record<string, unknown> };
    expect(out.properties.name).toEqual({ type: ['string', 'null'], description: 'who' });
    expect(out.properties.level).toEqual({
      anyOf: [{ type: 'string', enum: ['a', 'b'] }, { type: 'null' }],
    });
    expect(out.properties.plain).toEqual({ type: 'string' });
    expect(out.properties.either).toEqual({
      anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'null' }],
    });
    expect(out.properties.inner).toEqual({
      anyOf: [
        { type: 'object', properties: { x: { type: 'number' } }, additionalProperties: false },
        { type: 'null' },
      ],
    });
    expect(JSON.stringify(out)).not.toContain('nullable');
  });
});

describe('schema_enforcement_failed', () => {
  const opts = {
    apiKey: 'k',
    model: 'claude-opus-5-7',
    prompt: 'hi',
    schema: z.object({ a: z.string() }),
  };
  const message = (stop_reason: string, text: string) => ({
    id: 'msg_1',
    model: 'claude-opus-5-7',
    stop_reason,
    content: [{ type: 'text', text }],
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 3,
      cache_creation_input_tokens: 0,
    },
  });
  const failed = message('schema_enforcement_failed', '{"a":"wrong but valid"}');

  beforeEach(() => {
    sdk.create.mockReset();
    sdk.stream.mockReset();
  });

  it('throws the answer away, asks once more, and counts the tokens of both answers', async () => {
    sdk.create
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(message('end_turn', '{"a":"right"}'));
    const r = await claudeGenerateObject(opts);
    expect(r.object).toEqual({ a: 'right' });
    expect(sdk.create).toHaveBeenCalledTimes(2);
    expect(r.usage).toMatchObject({ promptTokens: 20, completionTokens: 10 });
    expect(r.providerMetadata.anthropic.cacheReadInputTokens).toBe(6);
  });

  it('reads the object from the last text block', async () => {
    const m = message('end_turn', 'Checking the report first.');
    sdk.create.mockResolvedValueOnce({
      ...m,
      content: [...m.content, { type: 'text', text: '{"a":"right"}' }],
    });
    expect((await claudeGenerateObject(opts)).object).toEqual({ a: 'right' });
  });

  it('a second failure is an error the next model can cover, with what it cost', async () => {
    sdk.create.mockResolvedValue(failed);
    const err = await claudeGenerateObject(opts).catch((e: unknown) => e);
    expect(sdk.create).toHaveBeenCalledTimes(2);
    // llm-failover hands an AI_NoObjectGeneratedError to the next candidate.
    expect((err as Error).name).toBe('AI_NoObjectGeneratedError');
    expect(
      buildLlmUsageRecord({ functionName: 'f', model: 'claude-opus-5-7' }, { error: err }),
    ).toMatchObject({
      status: 'error',
      inputTokens: 20,
      outputTokens: 10,
      cacheReadInputTokens: 6,
    });
  });

  it('a resend that fails on the wire is the schema failure, so nothing retries it, with the first answer recorded', async () => {
    sdk.create
      .mockResolvedValueOnce(failed)
      .mockRejectedValueOnce(Object.assign(new Error('overloaded'), { status: 529 }));
    const err = await claudeGenerateObject(opts).catch((e: unknown) => e);
    expect((err as Error).name).toBe('AI_NoObjectGeneratedError');
    expect(err).not.toHaveProperty('status');
    expect(sdk.create).toHaveBeenCalledTimes(2);
    expect(
      buildLlmUsageRecord({ functionName: 'f', model: 'claude-opus-5-7' }, { error: err }),
    ).toMatchObject({ inputTokens: 10, outputTokens: 5 });
  });

  it('the resend has only the time the call has left, and is not sent when none is', async () => {
    const now = vi.spyOn(Date, 'now');
    const taking = (ms: number) => async () => {
      now.mockReturnValue(1_000_000 + ms);
      return failed;
    };
    const run = async (ms: number) => {
      sdk.create.mockReset();
      now.mockReturnValue(1_000_000);
      sdk.create.mockImplementationOnce(taking(ms)).mockResolvedValueOnce(failed);
      return claudeGenerateObject({ ...opts, timeoutMs: 60_000 }).catch((e: unknown) => e);
    };
    await run(45_000);
    expect(sdk.create.mock.calls[1][1]).toEqual({ timeout: 15_000 });
    const err = await run(60_000);
    expect(sdk.create).toHaveBeenCalledTimes(1);
    expect((err as Error).name).toBe('AI_NoObjectGeneratedError');
    now.mockRestore();
  });

  const stream = (final: unknown, deltas: string[]) => ({
    async *[Symbol.asyncIterator]() {
      for (const text of deltas)
        yield { type: 'content_block_delta', delta: { type: 'text_delta', text } };
    },
    finalMessage: async () => final,
  });
  const drain = async (it: AsyncIterable<unknown>) => {
    for await (const _ of it) {
      /* read to the end */
    }
  };

  it('a stream that has shown nothing is asked once more', async () => {
    sdk.stream
      .mockReturnValueOnce(stream(failed, []))
      .mockReturnValueOnce(stream(message('end_turn', '{"a":"right"}'), ['{"a":"right"}']));
    const s = claudeStreamObject(opts);
    await drain(s.partialObjectStream);
    expect(await s.object).toEqual({ a: 'right' });
    expect(await s.usage).toMatchObject({ promptTokens: 20 });
  });

  it('a stream that has shown text ends in an error, never in the wrong object', async () => {
    sdk.stream.mockReturnValue(stream(failed, ['{"a":']));
    const s = claudeStreamObject(opts);
    await expect(drain(s.partialObjectStream)).rejects.toMatchObject({
      name: 'AI_NoObjectGeneratedError',
    });
    await expect(s.object).rejects.toMatchObject({ name: 'AI_NoObjectGeneratedError' });
    expect(sdk.stream).toHaveBeenCalledTimes(1);
  });

  it('a stream resend that fails on the wire is the schema failure too, so nothing retries it', async () => {
    const overloaded = Object.assign(new Error('overloaded'), { status: 529 });
    sdk.stream.mockReturnValueOnce(stream(failed, [])).mockImplementationOnce(() => {
      throw overloaded;
    });
    const err = await drain(claudeStreamObject(opts).partialObjectStream).catch((e: unknown) => e);
    expect((err as Error).name).toBe('AI_NoObjectGeneratedError');
    expect(err).toMatchObject({ cause: overloaded });
    expect(err).not.toHaveProperty('status');
    expect(sdk.stream).toHaveBeenCalledTimes(2);
    expect(
      buildLlmUsageRecord({ functionName: 'f', model: 'claude-opus-5-7' }, { error: err }),
    ).toMatchObject({ inputTokens: 10, outputTokens: 5 });
  });

  it('a stream resend has only the time the call has left, and is not sent when none is', async () => {
    const now = vi.spyOn(Date, 'now');
    const run = async (ms: number) => {
      sdk.stream.mockReset();
      now.mockReturnValue(1_000_000);
      sdk.stream
        .mockImplementationOnce(() => {
          now.mockReturnValue(1_000_000 + ms);
          return stream(failed, []);
        })
        .mockReturnValueOnce(stream(failed, []));
      const s = claudeStreamObject({ ...opts, timeoutMs: 60_000 });
      return drain(s.partialObjectStream).catch((e: unknown) => e);
    };
    await run(45_000);
    expect(sdk.stream.mock.calls[1][1]).toMatchObject({ timeout: 15_000 });
    const err = await run(60_000);
    expect(sdk.stream).toHaveBeenCalledTimes(1);
    expect((err as Error).name).toBe('AI_NoObjectGeneratedError');
    now.mockRestore();
  });

  describe('a stream that pauses', () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const text = (t: string) => ({ type: 'content_block_delta', delta: { type: 'text_delta', text: t } });
    /** Events with a pause before each; `null` never comes. */
    const slow = (steps: Array<[number | null, unknown]>, final: unknown) => (_body: unknown, options: { signal: AbortSignal }) => {
      signal = options.signal;
      return {
        async *[Symbol.asyncIterator]() {
          for (const [ms, event] of steps) {
            await (ms === null ? new Promise(() => {}) : wait(ms));
            yield event;
          }
        },
        finalMessage: async () => final,
      };
    };
    let signal: AbortSignal | undefined;
    const limits = { silence: { silenceMs: 50, thinkingMs: 1_000 } };

    it.each([
      ['before the first event', []],
      ['in the middle of the object', [[0, text('{"a":')]]],
    ] as Array<[string, Array<[number, unknown]>]>)('%s: the call ends, for the next model to answer', async (_name, before) => {
      sdk.stream.mockImplementationOnce(slow([...before, [null, text('"x"}')]], failed));
      const s = claudeStreamObject({ ...opts, ...limits });
      await expect(drain(s.partialObjectStream)).rejects.toMatchObject({ name: 'StreamSilentError' });
      expect(signal?.aborted).toBe(true);
    });

    it('has more time while Claude thinks', async () => {
      sdk.stream.mockImplementationOnce(
        slow([[0, { type: 'message_start' }], [200, text('{"a":')], [0, text('"right"}')]], message('end_turn', '{"a":"right"}')),
      );
      const s = claudeStreamObject({ ...opts, ...limits });
      await drain(s.partialObjectStream);
      expect(await s.object).toEqual({ a: 'right' });
      expect(signal?.aborted).toBe(false);
    });
  });

  it('plain streaming text is unchanged', async () => {
    sdk.stream.mockReturnValueOnce(stream(message('end_turn', 'hello'), ['hel', 'lo']));
    const s = claudeStreamText({ apiKey: 'k', model: 'claude-opus-5-7', prompt: 'hi' });
    const seen: string[] = [];
    for await (const t of s.textStream) seen.push(t);
    expect(seen.join('')).toBe('hello');
  });
});
