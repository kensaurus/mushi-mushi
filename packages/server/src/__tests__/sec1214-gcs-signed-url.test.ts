/**
 * A GCS view link must never carry the service account's OAuth token.
 *
 * Before 2026-12-14 the GCS adapter answered signedUrl() with
 * `?access_token=<1-hour read_write token>`, so anyone holding one screenshot
 * link could read, write or delete the whole bucket for an hour. GCS links are
 * now refused with a plain error until V4 signing exists; callers catch it.
 */
import { generateKeyPairSync } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'

const PID = '11111111-1111-4111-8111-111111111111'
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const SA = JSON.stringify({
  client_email: 'sa@example.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  token_uri: 'https://oauth2.googleapis.com/token',
})

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              project_id: PID,
              provider: 'gcs',
              bucket: 'b',
              path_prefix: '',
              signed_url_ttl_secs: 600,
              service_account_vault_ref: `mushi/storage/${PID}/service_account_json`,
            },
            error: null,
          }),
        }),
      }),
    }),
    rpc: async () => ({ data: SA, error: null }),
  }),
}))

afterEach(() => vi.unstubAllGlobals())

describe('GCS signed links', () => {
  it('refuses with a plain error and never puts an access token in a URL', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ access_token: 'ya29.SECRET' })))
    vi.stubGlobal('fetch', fetchMock)
    const { getStorageAdapter } = await import('../../supabase/functions/_shared/storage.ts')
    const adapter = await getStorageAdapter(PID)
    let url: string | null = null
    let message = ''
    try {
      url = await adapter.signedUrl('p/a.png', 600)
    } catch (err) {
      message = String(err)
    }
    expect(url).toBeNull()
    expect(message).toMatch(/S3-compatible/)
    expect(message).not.toMatch(/ya29/)
    // No token exchange is needed to refuse.
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
