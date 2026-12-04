import { describe, expect, it } from 'vitest'
import { codeName, modelName } from './displayName'

// Scorecard 2026-12-03 C2: titles and facts showed raw codes and model slugs.
describe('display names for raw codes', () => {
  it('turns a bare code into words and leaves anything else alone', () => {
    expect(codeName('native_secure_auth_storage_unavailable')).toBe('Native secure auth storage unavailable')
    expect(codeName('receipt_read')).toBe('Receipt read')
    for (const keep of ['solo-boss', 'Release failed', 'v1.2.3', 'acme', 'Feature_Flag', '']) expect(codeName(keep)).toBe(keep)
  })

  it('names a model slug the way people say it', () => {
    expect(modelName('claude-sonnet-5-5')).toBe('Claude Sonnet 5.5')
    expect(modelName('grok-4.7-high')).toBe('Grok 4.7 High')
    expect(modelName(null)).toBe('')
  })
})
