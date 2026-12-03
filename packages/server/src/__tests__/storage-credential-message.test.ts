/**
 * The storage health check tells a person which keys are missing.
 * Field names such as access_key+secret_key are not a sentence.
 */
import { describe, expect, it } from 'vitest'
import { missingStorageCredentialMessage } from '../../supabase/functions/_shared/storage-credential-message.ts'

describe('missingStorageCredentialMessage', () => {
  it('names both missing keys in plain language', () => {
    const msg = missingStorageCredentialMessage({ access: false, secret: false })
    expect(msg).toBe(
      'The access key ID and the secret access key are missing. Add both on the Storage page, then run the health check again.',
    )
    expect(msg).not.toContain('access_key')
    expect(msg).not.toContain('secret_key')
  })

  it('names a missing access key ID on its own', () => {
    expect(missingStorageCredentialMessage({ access: false, secret: true })).toBe(
      'The access key ID is missing. Add it on the Storage page, then run the health check again.',
    )
  })

  it('names a missing secret access key on its own', () => {
    expect(missingStorageCredentialMessage({ access: true, secret: false })).toBe(
      'The secret access key is missing. Add it on the Storage page, then run the health check again.',
    )
  })
})
