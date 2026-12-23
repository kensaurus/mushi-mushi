/**
 * An OpenAI release this code has never heard of is sent a request it accepts (ADR 0039, amendment
 * 2026-12-23). `gpt-6.9-sol` is invented; the adapter learns what a model refuses from its answer.
 */
import { expect, it } from 'vitest';
import {
  clearRefusedOpenAiParams,
  withMaxCompletionTokens,
} from '../../supabase/functions/_shared/openai-compat.ts';

it('sends the current token field, drops a setting the model refuses, and remembers it', async () => {
  clearRefusedOpenAiParams();
  const sent: Array<Record<string, unknown>> = [];
  const call = withMaxCompletionTokens((async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push(body);
    return 'temperature' in body
      ? Response.json(
          { error: { param: 'temperature', code: 'unsupported_value', message: 'Unsupported' } },
          { status: 400 },
        )
      : Response.json({});
  }) as typeof fetch);
  const request = {
    body: JSON.stringify({ model: 'gpt-6.9-sol', temperature: 0, max_tokens: 100 }),
  };
  const url = 'https://api.openai.com/v1/chat/completions';
  expect((await call(url, request)).status).toBe(200);
  expect((await call(url, request)).status).toBe(200);
  expect(sent).toHaveLength(3);
  expect(sent[2]).toEqual({ model: 'gpt-6.9-sol', max_completion_tokens: 100, store: false });
});
