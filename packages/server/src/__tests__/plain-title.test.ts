/**
 * FILE: plain-title.test.ts
 * PURPOSE: A PR title is one plain line (live walk 2026-12-01: nine revert
 *          PRs from the Mushi bot were titled with an agent's whole message,
 *          asterisks and backticks included).
 */

import { describe, expect, it } from 'vitest'
import { plainTitle, revertPrTitle } from '../../supabase/functions/_shared/plain-title.ts'

const PLAIN_TITLE_MAX = 80
import { revertPrBody } from '../../supabase/functions/_shared/fix-verify.ts'

const AGENT_MESSAGE = [
  '**Fixed the e2e flake** in `apps/web/tests/checkout.spec.ts` by waiting for the `cart` request before clicking Pay.',
  '',
  'What changed:',
  '1. **`checkout.spec.ts`**: waits for the response.',
  '- `npm run test:e2e` passes.',
].join('\n')

describe('plainTitle', () => {
  it('strips markdown and keeps the first sentence', () => {
    expect(plainTitle(AGENT_MESSAGE)).toBe('Fixed the e2e flake in apps/web/tests/checkout.spec.ts by waiting for the cart…')
  })

  it('is never longer than the cap', () => {
    expect(plainTitle(AGENT_MESSAGE).length).toBeLessThanOrEqual(PLAIN_TITLE_MAX)
    expect(plainTitle('word '.repeat(60), 30).length).toBeLessThanOrEqual(30)
  })

  it('keeps a short title whole and drops a trailing full stop', () => {
    expect(plainTitle('fix(cart): prevent double submit')).toBe('fix(cart): prevent double submit')
    expect(plainTitle('Prevent double submit on Pay.')).toBe('Prevent double submit on Pay')
  })

  it('does not cut at a version number or a list number', () => {
    expect(plainTitle('Bump the SDK to 1.2.3 for the new crash filter')).toBe('Bump the SDK to 1.2.3 for the new crash filter')
  })

  it('reads Revert "…" as Revert: …', () => {
    expect(plainTitle(`Revert "${AGENT_MESSAGE}"`)).toMatch(/^Revert: Fixed the e2e flake/)
    expect(plainTitle(`Revert "${AGENT_MESSAGE}"`)).not.toMatch(/[*`"]/)
  })

  it('links read as their text; empty input is empty', () => {
    expect(plainTitle('See [the PR](https://example.com/pr/1) for details')).toBe('See the PR for details')
    expect(plainTitle(null)).toBe('')
    expect(plainTitle('   ')).toBe('')
  })
})

describe('revertPrTitle', () => {
  it('is "Revert: <short title>" within the cap', () => {
    const title = revertPrTitle(AGENT_MESSAGE)
    expect(title.startsWith('Revert: Fixed the e2e flake')).toBe(true)
    expect(title.length).toBeLessThanOrEqual(PLAIN_TITLE_MAX)
    expect(title).not.toMatch(/[*`\n]/)
  })

  it('never doubles the prefix and has a fallback', () => {
    expect(revertPrTitle('Revert "fix: cart"')).toBe('Revert: fix: cart')
    expect(revertPrTitle('')).toBe('Revert: a Mushi Mushi fix')
  })

  it('the body keeps the full message', () => {
    const body = revertPrBody({ signal: 'ci_failed_on_merge', detail: null, prUrl: 'https://github.com/acme/app/pull/7', mergeSha: 'abcdef1234', fixTitle: AGENT_MESSAGE })
    expect(body).toContain('> 1. **`checkout.spec.ts`**: waits for the response.')
  })
})
