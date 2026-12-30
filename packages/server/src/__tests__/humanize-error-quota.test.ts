/**
 * FILE: humanize-error-quota.test.ts
 * PURPOSE: The sentence a person reads when every AI key is spent, from the text LlmFailoverError
 *          really writes. The check compared lowercase text with ALL_KEYS_EXHAUSTED, so nobody ever
 *          saw it (BL-442). The console's copy has the same cases (humanizeFixError.test.ts).
 */
import { describe, expect, it, vi } from 'vitest'
import { humanizeFixError } from '../../supabase/functions/_shared/humanize-error.ts'

vi.stubGlobal('Deno', { env: { get: () => undefined } })
const { LlmFailoverError } = await import('../../supabase/functions/_shared/llm-failover.ts')
const spent = (lastError: string, code: 'ALL_KEYS_EXHAUSTED' | 'NO_KEYS_CONFIGURED' = 'ALL_KEYS_EXHAUSTED') =>
  humanizeFixError(new LlmFailoverError({ code, provider: 'anthropic', attempts: 2, lastError }).message)

describe('humanizeFixError: every AI key is spent', () => {
  it.each([
    '429 rate limit exceeded',
    '400 invalid_request_error: Your credit balance is too low to access the Anthropic API.',
    'You have reached your specified API usage limits. You will regain access on 2027-01-01.',
    'You exceeded your current quota, please check your plan and billing details.',
  ])('says so: %s', (lastError) => {
    expect(spent(lastError)).toMatchObject({
      title: 'All configured API keys have hit their quota.',
      hint: 'Add a backup key in Settings → AI keys to continue without waiting.',
      action: { label: 'Add backup key' },
    })
  })

  it.each(['401 invalid x-api-key', '503 upstream connect error'])('does not call it a quota when the last key failed with: %s', (lastError) => {
    expect(spent(lastError)?.title ?? '').not.toContain('quota')
  })

  // What fix-worker's categorizeFailure stores beside these texts.
  it.each([['429 rate limit exceeded', 'llm_rate_limit'], ['400 Your credit balance is too low to access the Anthropic API.', 'llm_other_error']])('also with the stored category: %s (%s)', (lastError, category) => {
    const { message } = new LlmFailoverError({ code: 'ALL_KEYS_EXHAUSTED', provider: 'anthropic', attempts: 2, lastError })
    expect(humanizeFixError(message, { category })?.title).toBe('All configured API keys have hit their quota.')
  })

  it('one rate-limited call is still only that', () => {
    expect(humanizeFixError('429 Too Many Requests')?.title).toBe('The LLM provider rate-limited this request.')
  })
})
