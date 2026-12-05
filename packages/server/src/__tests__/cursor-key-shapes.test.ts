/**
 * FILE: cursor-key-shapes.test.ts
 * PURPOSE: Every place Mushi finds or hides a secret knows every current
 *          Cursor key shape.
 *
 * 2026-12-04: Cursor's fine-grained API keys start `grok_<hex>_<hex>`. Mushi
 * knew only `crsr_`, so a fine-grained key would have passed through the
 * error sanitizer, the log redaction, the report scrubber, the secret scan
 * and the AI scan's key check untouched. The keys here are made up at run
 * time; none is a real key.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { findSecrets } from '../../supabase/functions/_shared/secret-patterns.ts'
import { scanForSecrets } from '../../supabase/functions/_shared/secret-scan.ts'
import { sanitizeLlmError } from '../../supabase/functions/_shared/llm-error-sanitize.ts'
import { scrubPii } from '../../supabase/functions/_shared/pii-scrubber.ts'
import { literalSecretKind } from '../../supabase/functions/_shared/ai-scan/core.ts'

vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportMessage: vi.fn() }))

const hex = (n: number) => '3f9c71e2b84d05a6'.repeat(Math.ceil(n / 16)).slice(0, n)

/** The Cursor key prefixes Mushi must know. Add a row when Cursor adds a key kind. */
const CURSOR_KEYS: Array<{ kind: string; key: string }> = [
  { kind: 'user API key (crsr_)', key: `crsr_${'Q7mZ2pK9'.repeat(5)}` },
  { kind: 'fine-grained API key (grok_<hex>_<hex>)', key: `grok_${hex(32)}_${hex(64)}` },
  { kind: 'older user API key (key_<64 hex>)', key: `key_${hex(64)}` },
]

describe('every current Cursor key shape', () => {
  afterEach(() => vi.restoreAllMocks())

  for (const { kind, key } of CURSOR_KEYS) {
    it(`${kind}: the secret scan names it, and every redactor hides it`, async () => {
      expect(scanForSecrets(`CURSOR_API_KEY=${key}`)).toBe('Cursor API key')
      expect(findSecrets(`const k = "${key}"`).map((m) => m.label)).toEqual(['Cursor API key'])

      const sanitized = sanitizeLlmError(`Cursor refused ${key} with 401`)
      expect(sanitized).not.toContain(key.slice(6, 30))
      expect(sanitized).toMatch(/\[redacted\]/)

      expect(scrubPii(`my key is ${key}`)).toBe('my key is [REDACTED_CURSOR_KEY]')

      expect(literalSecretKind('CURSOR_API_KEY', key)).toBe('Cursor API key')

      vi.resetModules()
      const lines: string[] = []
      vi.spyOn(console, 'log').mockImplementation((l: unknown) => void lines.push(String(l)))
      vi.spyOn(console, 'info').mockImplementation((l: unknown) => void lines.push(String(l)))
      vi.spyOn(console, 'warn').mockImplementation((l: unknown) => void lines.push(String(l)))
      const { createLogger } = await import('../../supabase/functions/_shared/logger.ts')
      createLogger({ scope: 'test' }).info('worker key check', { token: key, value: key })
      expect(lines.join('\n')).not.toContain(key)
    })
  }

  it('does not take ordinary words or ids for a Cursor key', () => {
    expect(scanForSecrets('monkey_business and key_points')).toBeNull()
    expect(scrubPii('the grok_ prefix and crsr_ alone')).toBe('the grok_ prefix and crsr_ alone')
  })
})
