/**
 * FILE: apps/admin/src/lib/comprehensionRules.test.ts
 * PURPOSE: comprehensionRules.ts is a byte-for-byte copy of
 *          packages/server/supabase/functions/_shared/comprehension-rules.ts,
 *          the ONE definition of "easy to understand" that "Mushi check" on
 *          every pull request (ADR 0116) and the console's comprehension guard
 *          both read. This fails the moment the two differ.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { STATUS_WORDS, sentenceKey } from './comprehensionRules'
import { STATUS_WORDS as PILL_WORDS } from './statusWords'

const here = dirname(fileURLToPath(import.meta.url))
const server = resolve(here, '../../../../packages/server/supabase/functions/_shared/comprehension-rules.ts')

describe('comprehensionRules', () => {
  it('is the same file as the server copy the pull request check reads', () => {
    const norm = (s: string) => s.replace(/\r\n/g, '\n')
    expect(norm(readFileSync(resolve(here, 'comprehensionRules.ts'), 'utf8'))).toBe(norm(readFileSync(server, 'utf8')))
  })

  it('keeps the console status words, the same set the status pills say (statusWords.ts)', () => {
    expect(STATUS_WORDS).toEqual(['OK', 'Needs you', 'Not checked', 'Running'])
    expect([...PILL_WORDS].sort()).toEqual([...STATUS_WORDS].sort())
    expect(sentenceKey('Mushi checks every pull request of this app.')).toBe('mushi checks every pull request of this app')
  })
})
