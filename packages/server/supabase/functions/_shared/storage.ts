/**
 * C8: BYO Storage abstraction.
 *
 * One adapter shape, four backends:
 *   - 'supabase' → built-in Supabase Storage (default)
 *   - 's3'       → AWS S3
 *   - 'r2'       → Cloudflare R2
 *   - 'gcs'      → Google Cloud Storage
 *   - 'minio'    → self-hosted MinIO (S3-compatible)
 *
 * Secrets are resolved from Supabase Vault references stored on the
 * `project_storage_settings` row — raw access keys are never persisted in
 * application tables. The S3-compatible backends (s3/r2/minio) all use the
 * same SigV4 path; only the endpoint and signing region differ.
 *
 * A Supabase bucket is probed with `storage.getBucket` before upload, signed
 * URL, delete, or the health list. A hit is cached for the life of the
 * isolate. A missing bucket or a failed probe throws `StorageBucketError`
 * (`STORAGE_BUCKET_MISSING` / `STORAGE_BUCKET_PROBE_FAILED`) instead of
 * failing later inside the storage call. Only the known-uncreated legacy
 * name `mushi-screenshots` is remapped to `screenshots`; any other missing
 * name is an error, not a silent swap.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { getServiceClient } from './db.ts'
import { assertResolvesPublic, assertSafeOutboundUrl, runtimeLookup } from './inventory-guards.ts'
import { log } from './logger.ts'
import { isProjectStorageSecretRef } from './vault-ref.ts'
import { toPublicSupabaseUrl } from './public-url.ts'
import { missingStorageCredentialMessage } from './storage-credential-message.ts'
import { removeStoredFiles } from './storage-remove.ts'

const storageLog = log.child('storage')

/**
 * A request to storage the customer set up: public https, the name looked up
 * first, and no redirect followed. MUSHI_ALLOW_PRIVATE_STORAGE_ENDPOINT=1
 * opens storage in a self-hosted server's own network.
 */
export async function storageFetch(url: string, init: RequestInit = {}): Promise<Response> {
  if (Deno.env.get('MUSHI_ALLOW_PRIVATE_STORAGE_ENDPOINT') !== '1') {
    const safe = assertSafeOutboundUrl(url)
    if (!safe.ok) throw new Error(`outbound-blocked: ${safe.reason}`)
    await assertResolvesPublic(safe.url.hostname, runtimeLookup(), AbortSignal.timeout(10_000))
  }
  return fetch(url, { redirect: 'manual', ...init })
}

export type StorageProvider = 'supabase' | 's3' | 'r2' | 'gcs' | 'minio'

export interface StorageSettings {
  project_id: string
  provider: StorageProvider
  bucket: string
  region: string | null
  endpoint: string | null
  path_prefix: string
  signed_url_ttl_secs: number
  use_signed_urls: boolean
  access_key_vault_ref: string | null
  secret_key_vault_ref: string | null
  service_account_vault_ref: string | null
  kms_key_id: string | null
  encryption_required: boolean
}

export interface UploadInput {
  key: string                 // path inside the bucket (no leading slash)
  body: Uint8Array
  contentType: string
}

export interface UploadResult {
  /** Always null: a link is made when the object is read (report-objects.ts signStoredObject). */
  url: null
  storagePath: string         // canonical storage:// URL for our DB
}

export interface HealthDebugStep {
  step: string
  ok: boolean
  ms: number
  detail?: string
}

export interface HealthCheckResult {
  ok: boolean
  error?: string
  debug: HealthDebugStep[]
}

export interface StorageAdapter {
  upload(input: UploadInput): Promise<UploadResult>
  /**
   * For both signedUrl() and delete(), `key` may be either the bare upload
   * key or the fully-prefixed key extracted from a stored `storage://` path —
   * adapters with a configured path prefix must not prepend it twice.
   */
  signedUrl(key: string, ttlSecs?: number): Promise<string>
  /** Same key contract as signedUrl(). */
  delete(key: string): Promise<void>
  healthCheck(): Promise<HealthCheckResult>
}

const settingsCache = new Map<string, { settings: StorageSettings | null; expiresAt: number }>()
const SETTINGS_TTL_MS = 60 * 1000
const CLUSTER_DEFAULT_BUCKET = 'screenshots'
/** Positive getBucket results only. Misses are not cached, so a bucket created later is seen on the next call. */
const supabaseBucketHits = new Map<string, true>()

export type StorageBucketErrorCode = 'STORAGE_BUCKET_MISSING' | 'STORAGE_BUCKET_PROBE_FAILED'

export class StorageBucketError extends Error {
  readonly code: StorageBucketErrorCode
  readonly bucket: string

  constructor(code: StorageBucketErrorCode, bucket: string, message: string) {
    super(`${code}: ${message}`)
    this.name = 'StorageBucketError'
    this.code = code
    this.bucket = bucket
  }
}

/** Narrow slice of `SupabaseClient.storage` the probe needs. */
export interface SupabaseBucketProbe {
  getBucket(id: string): Promise<{
    data: { name?: string } | null
    error: { message: string; status?: number; statusCode?: string | number } | null
  }>
}

/**
 * Pre-flight: confirm `bucket` exists before a Supabase storage call.
 * Caches a hit for the isolate. Does not create the bucket and does not
 * substitute another name.
 */
export async function probeSupabaseBucket(
  storage: SupabaseBucketProbe,
  bucket: string,
  cache: Map<string, true> = supabaseBucketHits,
): Promise<void> {
  if (cache.has(bucket)) return

  let result: Awaited<ReturnType<SupabaseBucketProbe['getBucket']>>
  try {
    result = await storage.getBucket(bucket)
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new StorageBucketError(
      'STORAGE_BUCKET_PROBE_FAILED',
      bucket,
      `Could not check storage bucket "${bucket}": ${detail}`,
    )
  }

  if (result.data) {
    cache.set(bucket, true)
    return
  }

  const error = result.error
  if (!error || isMissingBucket(error)) {
    throw new StorageBucketError(
      'STORAGE_BUCKET_MISSING',
      bucket,
      `Storage bucket "${bucket}" does not exist.`,
    )
  }

  throw new StorageBucketError(
    'STORAGE_BUCKET_PROBE_FAILED',
    bucket,
    `Could not check storage bucket "${bucket}": ${error.message}`,
  )
}

function isMissingBucket(error: { message?: string; status?: number; statusCode?: string | number }): boolean {
  const status = typeof error.status === 'number' ? error.status : Number(error.statusCode)
  if (status === 404) return true
  const message = (error.message ?? '').toLowerCase()
  return message.includes('not found') || message.includes('does not exist')
}

/** Map the one known-uncreated legacy name to the cluster default. Other names pass through and are probed. */
function resolveSupabaseBucket(configured?: string | null): string {
  if (!configured || configured === CLUSTER_DEFAULT_BUCKET) return CLUSTER_DEFAULT_BUCKET
  // Admin once seeded mushi-screenshots for glot.it; that bucket was never created.
  if (configured === 'mushi-screenshots') return CLUSTER_DEFAULT_BUCKET
  return configured
}

/**
 * The app's storage settings, null when it has none. A failed read is null too
 * (ingest must go on) unless `strict`: a delete must not mistake it for "none".
 */
export async function getStorageSettings(projectId: string, opts: { strict?: boolean } = {}): Promise<StorageSettings | null> {
  const cached = settingsCache.get(projectId)
  if (cached && cached.expiresAt > Date.now()) return cached.settings

  const db = getServiceClient()
  const { data, error } = await db
    .from('project_storage_settings')
    .select('*')
    .eq('project_id', projectId)
    .maybeSingle()
  if (error) {
    if (opts.strict) throw new Error(`storage settings read failed: ${error.message}`)
    return null
  }

  const settings = (data as StorageSettings | null) ?? null
  settingsCache.set(projectId, { settings, expiresAt: Date.now() + SETTINGS_TTL_MS })
  return settings
}

export function invalidateStorageCache(projectId?: string): void {
  if (projectId) settingsCache.delete(projectId)
  else settingsCache.clear()
}

/**
 * Top-level factory. Always returns *some* adapter, even on misconfiguration —
 * falls back to the cluster default Supabase bucket so that report ingest
 * never breaks because of a storage settings issue.
 */
export async function getStorageAdapter(projectId: string): Promise<StorageAdapter> {
  const settings = await getStorageSettings(projectId)
  if (!settings || settings.provider === 'supabase') {
    return new SupabaseStorageAdapter(
      getServiceClient(),
      resolveSupabaseBucket(settings?.bucket),
    )
  }
  try {
    return await buildExternalAdapter(settings)
  } catch (err) {
    storageLog.error('Failed to build BYO storage adapter, falling back to Supabase', {
      projectId,
      provider: settings.provider,
      err: String(err),
    })
    return new SupabaseStorageAdapter(getServiceClient(), CLUSTER_DEFAULT_BUCKET)
  }
}

/**
 * Health-check variant of the factory that also captures vault-ref resolution
 * timing as debug steps, so the admin UI can show a structured trace.
 * Always returns an adapter plus the debug steps: the cluster-default Supabase
 * adapter when there is no settings row (or the provider is supabase), else
 * the external adapter. When a vault secret is missing or the external
 * adapter cannot be built it returns a stub whose healthCheck() fails with
 * that error (and whose other methods throw it), so the caller surfaces a
 * configuration error rather than falling back silently. Never null.
 */
export async function getStorageAdapterForHealthCheck(
  projectId: string,
): Promise<{ adapter: StorageAdapter; prefixDebug: HealthDebugStep[] }> {
  const prefixDebug: HealthDebugStep[] = []

  const t0 = Date.now()
  const settings = await getStorageSettings(projectId)
  prefixDebug.push({
    step: 'settings_lookup',
    ok: settings !== null,
    ms: Date.now() - t0,
    detail: settings
      ? `provider=${settings.provider} bucket=${resolveSupabaseBucket(settings.bucket)}`
      : 'no settings row — using cluster default',
  })

  if (!settings || settings.provider === 'supabase') {
    const bucket = resolveSupabaseBucket(settings?.bucket)
    return {
      adapter: new SupabaseStorageAdapter(getServiceClient(), bucket),
      prefixDebug,
    }
  }

  // Vault-ref resolution for external providers
  if (['s3', 'r2', 'minio'].includes(settings.provider)) {
    const tv1 = Date.now()
    const hasAccess = !!(await resolveVaultSecret(settings.access_key_vault_ref, settings.project_id))
    prefixDebug.push({
      step: 'vault_access_key',
      ok: hasAccess,
      ms: Date.now() - tv1,
      detail: settings.access_key_vault_ref
        ? `ref=${settings.access_key_vault_ref} resolved=${hasAccess}`
        : 'no ref configured',
    })

    const tv2 = Date.now()
    const hasSecret = !!(await resolveVaultSecret(settings.secret_key_vault_ref, settings.project_id))
    prefixDebug.push({
      step: 'vault_secret_key',
      ok: hasSecret,
      ms: Date.now() - tv2,
      detail: settings.secret_key_vault_ref
        ? `ref=${settings.secret_key_vault_ref} resolved=${hasSecret}`
        : 'no ref configured',
    })

    if (!hasAccess || !hasSecret) {
      // Return a broken adapter that immediately fails its own probe so the
      // healthCheck route can produce a coherent debug log rather than throwing.
      const missingMsg = missingStorageCredentialMessage({ access: hasAccess, secret: hasSecret })
      return {
        adapter: {
          upload: async () => { throw new Error(missingMsg) },
          signedUrl: async () => { throw new Error(missingMsg) },
          delete: async () => { throw new Error(missingMsg) },
          healthCheck: async () => ({ ok: false, error: missingMsg, debug: [] }),
        },
        prefixDebug,
      }
    }
  }

  if (settings.provider === 'gcs') {
    const tv = Date.now()
    const hasSa = !!(await resolveVaultSecret(settings.service_account_vault_ref, settings.project_id))
    prefixDebug.push({
      step: 'vault_service_account',
      ok: hasSa,
      ms: Date.now() - tv,
      detail: settings.service_account_vault_ref
        ? `ref=${settings.service_account_vault_ref} resolved=${hasSa}`
        : 'no ref configured',
    })

    if (!hasSa) {
      const missingMsg = 'Missing GCS service-account vault ref'
      return {
        adapter: {
          upload: async () => { throw new Error(missingMsg) },
          signedUrl: async () => { throw new Error(missingMsg) },
          delete: async () => { throw new Error(missingMsg) },
          healthCheck: async () => ({ ok: false, error: missingMsg, debug: [] }),
        },
        prefixDebug,
      }
    }
  }

  try {
    const tb = Date.now()
    const adapter = await buildExternalAdapter(settings)
    prefixDebug.push({ step: 'adapter_build', ok: true, ms: Date.now() - tb })
    return { adapter, prefixDebug }
  } catch (err) {
    const msg = String(err)
    prefixDebug.push({ step: 'adapter_build', ok: false, ms: 0, detail: msg.slice(0, 200) })
    return {
      adapter: {
        upload: async () => { throw new Error(msg) },
        signedUrl: async () => { throw new Error(msg) },
        delete: async () => { throw new Error(msg) },
        healthCheck: async () => ({ ok: false, error: msg, debug: [] }),
      },
      prefixDebug,
    }
  }
}

async function buildExternalAdapter(settings: StorageSettings): Promise<StorageAdapter> {
  switch (settings.provider) {
    case 's3':
    case 'r2':
    case 'minio': {
      const accessKey = await resolveVaultSecret(settings.access_key_vault_ref, settings.project_id)
      const secretKey = await resolveVaultSecret(settings.secret_key_vault_ref, settings.project_id)
      if (!accessKey || !secretKey) {
        throw new Error(`Missing access/secret key vault refs for ${settings.provider}`)
      }
      return new S3CompatibleAdapter({
        bucket: settings.bucket,
        region: settings.region ?? 'auto',
        endpoint: settings.endpoint ?? defaultEndpoint(settings.provider, settings.region),
        accessKey,
        secretKey,
        prefix: settings.path_prefix,
        kmsKeyId: settings.kms_key_id,
        signedUrlTtlSecs: settings.signed_url_ttl_secs,
      })
    }
    case 'gcs': {
      const sa = await resolveVaultSecret(settings.service_account_vault_ref, settings.project_id)
      if (!sa) throw new Error('Missing GCS service-account vault ref')
      return new GcsAdapter({
        bucket: settings.bucket,
        serviceAccountJson: sa,
        prefix: settings.path_prefix,
        signedUrlTtlSecs: settings.signed_url_ttl_secs,
      })
    }
    default:
      throw new Error(`Unsupported provider: ${settings.provider}`)
  }
}

function defaultEndpoint(provider: StorageProvider, region: string | null): string {
  if (provider === 'r2') return 'https://r2.cloudflarestorage.com'
  if (provider === 'minio') throw new Error('MinIO requires an explicit endpoint')
  // s3
  return `https://s3.${region ?? 'us-east-1'}.amazonaws.com`
}

async function resolveVaultSecret(ref: string | null, projectId: string): Promise<string | null> {
  if (!ref) return null
  // vault_lookup reads any secret by name, so only this project's own
  // mushi/storage/<projectId>/… names are honoured (security pass 2026-09-23).
  if (!isProjectStorageSecretRef(ref, projectId)) {
    storageLog.error('storage secret ref outside project scope', { projectId })
    return null
  }
  // Supabase Vault is exposed via the `vault.decrypted_secrets` view. We use
  // a tiny SECURITY DEFINER RPC `vault_lookup(name)` (added separately) to
  // keep the contract uniform across self-hosted deployments.
  try {
    const db = getServiceClient()
    const { data, error } = await db.rpc('vault_lookup', { secret_name: ref })
    if (error) {
      storageLog.error('vault_lookup failed', { ref, error: error.message })
      return null
    }
    return typeof data === 'string' ? data : null
  } catch (err) {
    storageLog.error('vault_lookup threw', { ref, err: String(err) })
    return null
  }
}

// ──────────────────────────────────────────────────────────────────────────
// Supabase Storage adapter (default)
// ──────────────────────────────────────────────────────────────────────────

class SupabaseStorageAdapter implements StorageAdapter {
  constructor(private db: SupabaseClient, private bucket: string) {}

  private async ensureBucket(): Promise<void> {
    await probeSupabaseBucket(this.db.storage as SupabaseBucketProbe, this.bucket)
  }

  async upload(input: UploadInput): Promise<UploadResult> {
    await this.ensureBucket()
    const { error } = await this.db.storage.from(this.bucket).upload(input.key, input.body, {
      contentType: input.contentType,
      upsert: false,
    })
    if (error) throw new Error(`Supabase upload failed: ${error.message}`)

    // No link is made here. The bucket is private, and a link is signed for at
    // most an hour each time the report is read (report-objects.ts).
    return { url: null, storagePath: `storage://supabase/${this.bucket}/${input.key}` }
  }

  async signedUrl(key: string, ttlSecs = 3600): Promise<string> {
    await this.ensureBucket()
    const { data, error } = await this.db.storage.from(this.bucket).createSignedUrl(key, ttlSecs)
    if (error || !data) throw new Error(`Supabase signed URL failed: ${error?.message}`)
    return toPublicSupabaseUrl(data.signedUrl)
  }

  async delete(key: string): Promise<void> {
    await this.ensureBucket()
    const { error } = await removeStoredFiles(this.db as never, this.bucket, [key])
    if (error) throw new Error(`Supabase delete failed: ${error.message}`)
  }

  async healthCheck(): Promise<HealthCheckResult> {
    const debug: HealthDebugStep[] = []
    debug.push({ step: 'provider', ok: true, ms: 0, detail: `supabase bucket=${this.bucket}` })

    const tProbe = Date.now()
    try {
      await this.ensureBucket()
      debug.push({ step: 'bucket', ok: true, ms: Date.now() - tProbe })
    } catch (err) {
      const ms = Date.now() - tProbe
      const msg = err instanceof Error ? err.message : String(err)
      debug.push({ step: 'bucket', ok: false, ms, detail: msg.slice(0, 200) })
      return { ok: false, error: msg, debug }
    }

    const t0 = Date.now()
    try {
      const { error } = await this.db.storage.from(this.bucket).list('', { limit: 1 })
      const ms = Date.now() - t0
      if (error) {
        debug.push({ step: 'list', ok: false, ms, detail: error.message.slice(0, 200) })
        return { ok: false, error: error.message, debug }
      }
      debug.push({ step: 'list', ok: true, ms })
      return { ok: true, debug }
    } catch (err) {
      const ms = Date.now() - t0
      const msg = String(err)
      debug.push({ step: 'list', ok: false, ms, detail: msg.slice(0, 200) })
      return { ok: false, error: msg, debug }
    }
  }
}

/** Test seam for the default Supabase adapter (bucket probe included). */
export function createSupabaseStorageAdapter(db: SupabaseClient, bucket: string): StorageAdapter {
  return new SupabaseStorageAdapter(db, bucket)
}

// ──────────────────────────────────────────────────────────────────────────
// S3-compatible adapter (S3 / R2 / MinIO)
//
// SigV4 signing implemented inline using Web Crypto so we stay zero-dep on
// the Edge Function runtime. Standard PUT, GET (presigned), DELETE.
// ──────────────────────────────────────────────────────────────────────────

interface S3Opts {
  bucket: string
  region: string
  endpoint: string
  accessKey: string
  secretKey: string
  prefix: string
  kmsKeyId: string | null
  signedUrlTtlSecs: number
}

class S3CompatibleAdapter implements StorageAdapter {
  constructor(private opts: S3Opts) {}

  // Idempotent: keys recovered from a stored storage:// path already carry
  // the prefix (upload() embeds fullKey in storagePath) — don't re-prepend.
  private fullKey(key: string): string {
    if (!this.opts.prefix) return key
    const prefix = this.opts.prefix.replace(/\/$/, '')
    return key === prefix || key.startsWith(`${prefix}/`) ? key : `${prefix}/${key}`
  }

  private hostedUrl(key: string): string {
    const base = this.opts.endpoint.replace(/\/$/, '')
    return `${base}/${this.opts.bucket}/${this.fullKey(key)}`
  }

  async upload(input: UploadInput): Promise<UploadResult> {
    const url = this.hostedUrl(input.key)
    const headers: Record<string, string> = {
      'Content-Type': input.contentType,
      'x-amz-content-sha256': await sha256Hex(input.body),
    }
    if (this.opts.kmsKeyId) {
      headers['x-amz-server-side-encryption'] = 'aws:kms'
      headers['x-amz-server-side-encryption-aws-kms-key-id'] = this.opts.kmsKeyId
    }
    const signed = await sigV4(this.opts, 'PUT', url, headers, input.body)
    const res = await storageFetch(url, { method: 'PUT', headers: signed, body: ownedArrayBuffer(input.body) })
    if (!res.ok) {
      const txt = await res.text().catch(() => '')
      throw new Error(`S3 PUT failed: ${res.status} ${txt.slice(0, 200)}`)
    }
    return {
      url: null,
      storagePath: `storage://s3/${this.opts.bucket}/${this.fullKey(input.key)}`,
    }
  }

  async signedUrl(key: string, ttlSecs = this.opts.signedUrlTtlSecs): Promise<string> {
    return presignGet(this.opts, this.hostedUrl(key), ttlSecs)
  }

  async delete(key: string): Promise<void> {
    const url = this.hostedUrl(key)
    const headers = await sigV4(this.opts, 'DELETE', url, {
      'x-amz-content-sha256': await sha256Hex(new Uint8Array()),
    })
    const res = await storageFetch(url, { method: 'DELETE', headers })
    if (!res.ok && res.status !== 404) {
      throw new Error(`S3 DELETE failed: ${res.status}`)
    }
  }

  async healthCheck(): Promise<HealthCheckResult> {
    const debug: HealthDebugStep[] = []
    const providerLabel = `${this.opts.endpoint} bucket=${this.opts.bucket} region=${this.opts.region} prefix=${this.opts.prefix || '(none)'}`
    debug.push({ step: 'provider', ok: true, ms: 0, detail: providerLabel })

    const probeKey = `_mushi_health_${Date.now()}.txt`
    debug.push({ step: 'probe_key', ok: true, ms: 0, detail: probeKey })

    const t1 = Date.now()
    try {
      await this.upload({ key: probeKey, body: new TextEncoder().encode('ok'), contentType: 'text/plain' })
      debug.push({ step: 'put', ok: true, ms: Date.now() - t1 })
    } catch (err) {
      const ms = Date.now() - t1
      const msg = String(err)
      debug.push({ step: 'put', ok: false, ms, detail: msg.slice(0, 200) })
      return { ok: false, error: msg, debug }
    }

    const t2 = Date.now()
    try {
      await this.delete(probeKey)
      debug.push({ step: 'delete', ok: true, ms: Date.now() - t2 })
    } catch (err) {
      const ms = Date.now() - t2
      const msg = String(err)
      debug.push({ step: 'delete', ok: false, ms, detail: msg.slice(0, 200) })
      return { ok: false, error: msg, debug }
    }

    return { ok: true, debug }
  }
}

// ──────────────────────────────────────────────────────────────────────────
// GCS adapter — uses HMAC keys (S3-compatible interop) when available;
// otherwise falls back to a JWT-signed XML API request. This keeps us
// dependency-free vs. pulling in google-auth-library on Deno.
// ──────────────────────────────────────────────────────────────────────────

const GCS_SIGNED_URL_UNSUPPORTED =
  "Google Cloud Storage can't make view links yet. Use the bucket's S3-compatible HMAC keys (provider S3) instead."

interface GcsOpts {
  bucket: string
  serviceAccountJson: string
  prefix: string
  signedUrlTtlSecs: number
}

class GcsAdapter implements StorageAdapter {
  constructor(private opts: GcsOpts) {}

  // Idempotent: keys recovered from a stored storage:// path already carry
  // the prefix (upload() embeds fullKey in storagePath) — don't re-prepend.
  private fullKey(key: string): string {
    if (!this.opts.prefix) return key
    const prefix = this.opts.prefix.replace(/\/$/, '')
    return key === prefix || key.startsWith(`${prefix}/`) ? key : `${prefix}/${key}`
  }

  private async accessToken(): Promise<string> {
    const sa = JSON.parse(this.opts.serviceAccountJson) as {
      client_email: string
      private_key: string
      token_uri: string
    }
    const now = Math.floor(Date.now() / 1000)
    const claims = {
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/devstorage.read_write',
      aud: sa.token_uri,
      iat: now,
      exp: now + 3600,
    }
    const header = { alg: 'RS256', typ: 'JWT' }
    const enc = (obj: unknown) => b64url(new TextEncoder().encode(JSON.stringify(obj)))
    const unsigned = `${enc(header)}.${enc(claims)}`
    const sig = await rs256Sign(sa.private_key, unsigned)
    const jwt = `${unsigned}.${sig}`
    const res = await storageFetch(sa.token_uri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
    })
    const body = (await res.json()) as { access_token: string }
    if (!body.access_token) throw new Error('GCS token exchange failed')
    return body.access_token
  }

  async upload(input: UploadInput): Promise<UploadResult> {
    const token = await this.accessToken()
    const key = this.fullKey(input.key)
    const url = `https://storage.googleapis.com/upload/storage/v1/b/${this.opts.bucket}/o?uploadType=media&name=${encodeURIComponent(key)}`
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': input.contentType },
      body: ownedArrayBuffer(input.body),
    })
    if (!res.ok) throw new Error(`GCS upload failed: ${res.status}`)
    return {
      url: null,
      storagePath: `storage://gcs/${this.opts.bucket}/${key}`,
    }
  }

  // Refused on purpose (security pass 2026-12-14). The old link put a one-hour
  // OAuth access token with read_write scope on the whole bucket in the URL
  // (?access_token=), so anyone holding a screenshot link could read, write or
  // delete every object until the token expired. A V4 signed URL would be the
  // proper answer; until one exists, GCS buckets reach Mushi Mushi through the
  // S3-compatible interop (HMAC keys, provider 's3'), which signs real links.
  // Every caller catches the throw and shows no link.
  async signedUrl(): Promise<string> {
    throw new Error(GCS_SIGNED_URL_UNSUPPORTED)
  }

  async delete(key: string): Promise<void> {
    const token = await this.accessToken()
    const fullKey = this.fullKey(key)
    const url = `https://storage.googleapis.com/storage/v1/b/${this.opts.bucket}/o/${encodeURIComponent(fullKey)}`
    const res = await fetch(url, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } })
    if (!res.ok && res.status !== 404) throw new Error(`GCS delete failed: ${res.status}`)
  }

  async healthCheck(): Promise<HealthCheckResult> {
    const debug: HealthDebugStep[] = []
    debug.push({ step: 'provider', ok: true, ms: 0, detail: `gcs bucket=${this.opts.bucket} prefix=${this.opts.prefix || '(none)'}` })

    // Verify we can obtain an access token (validates service-account JSON shape)
    const t0 = Date.now()
    let token: string
    try {
      token = await this.accessToken()
      debug.push({ step: 'token', ok: true, ms: Date.now() - t0, detail: 'access token obtained' })
    } catch (err) {
      const ms = Date.now() - t0
      const msg = String(err)
      debug.push({ step: 'token', ok: false, ms, detail: msg.slice(0, 200) })
      return { ok: false, error: msg, debug }
    }
    void token // used by upload/delete internally

    const probeKey = `_mushi_health_${Date.now()}.txt`
    debug.push({ step: 'probe_key', ok: true, ms: 0, detail: probeKey })

    const t1 = Date.now()
    try {
      await this.upload({ key: probeKey, body: new TextEncoder().encode('ok'), contentType: 'text/plain' })
      debug.push({ step: 'put', ok: true, ms: Date.now() - t1 })
    } catch (err) {
      const ms = Date.now() - t1
      const msg = String(err)
      debug.push({ step: 'put', ok: false, ms, detail: msg.slice(0, 200) })
      return { ok: false, error: msg, debug }
    }

    const t2 = Date.now()
    try {
      await this.delete(probeKey)
      debug.push({ step: 'delete', ok: true, ms: Date.now() - t2 })
    } catch (err) {
      const ms = Date.now() - t2
      const msg = String(err)
      debug.push({ step: 'delete', ok: false, ms, detail: msg.slice(0, 200) })
      return { ok: false, error: msg, debug }
    }

    return { ok: true, debug }
  }
}

// ──────────────────────────────────────────────────────────────────────────
// SigV4 helpers (S3-compatible)
// Implemented inline to avoid pulling in @aws-sdk/* on the Edge Function
// runtime (each AWS SDK package is ~300KB+ at cold start).
// ──────────────────────────────────────────────────────────────────────────

export async function sigV4(
  opts: { region: string; accessKey: string; secretKey: string },
  method: string,
  url: string,
  extraHeaders: Record<string, string>,
  body: Uint8Array | undefined = undefined,
): Promise<Record<string, string>> {
  const u = new URL(url)
  const now = new Date()
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const payloadHash = body ? await sha256Hex(body) : await sha256Hex(new Uint8Array())

  const headers: Record<string, string> = {
    Host: u.host,
    'x-amz-date': amzDate,
    ...extraHeaders,
  }
  if (!headers['x-amz-content-sha256']) headers['x-amz-content-sha256'] = payloadHash

  const sortedHeaders = Object.entries(headers).sort(([a], [b]) => a.toLowerCase().localeCompare(b.toLowerCase()))
  const canonicalHeaders = sortedHeaders.map(([k, v]) => `${k.toLowerCase()}:${v.trim()}\n`).join('')
  const signedHeaders = sortedHeaders.map(([k]) => k.toLowerCase()).join(';')

  const canonicalRequest = [
    method,
    encodePath(u.pathname),
    u.search.replace(/^\?/, ''),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n')

  const credScope = `${dateStamp}/${opts.region}/s3/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credScope, await sha256Hex(new TextEncoder().encode(canonicalRequest))].join('\n')

  const signingKey = await deriveSigningKey(opts.secretKey, dateStamp, opts.region, 's3')
  const signature = bufToHex(await hmac(signingKey, stringToSign))

  return {
    ...headers,
    Authorization: `AWS4-HMAC-SHA256 Credential=${opts.accessKey}/${credScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  }
}

async function presignGet(
  opts: { region: string; accessKey: string; secretKey: string },
  url: string,
  ttlSecs: number,
): Promise<string> {
  const u = new URL(url)
  const now = new Date()
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const credScope = `${dateStamp}/${opts.region}/s3/aws4_request`

  const params = new URLSearchParams({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${opts.accessKey}/${credScope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(ttlSecs),
    'X-Amz-SignedHeaders': 'host',
  })
  const canonicalQs = [...params.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')

  const canonicalRequest = [
    'GET',
    encodePath(u.pathname),
    canonicalQs,
    `host:${u.host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n')

  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credScope, await sha256Hex(new TextEncoder().encode(canonicalRequest))].join('\n')
  const key = await deriveSigningKey(opts.secretKey, dateStamp, opts.region, 's3')
  const signature = bufToHex(await hmac(key, stringToSign))
  return `${u.origin}${u.pathname}?${canonicalQs}&X-Amz-Signature=${signature}`
}

function encodePath(path: string): string {
  return path.split('/').map((s) => encodeURIComponent(s)).join('/').replace(/%2F/g, '/')
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', ownedArrayBuffer(data))
  return bufToHex(buf)
}

function bufToHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function hmac(key: ArrayBuffer | Uint8Array, msg: string): Promise<ArrayBuffer> {
  const keyData = key instanceof ArrayBuffer ? key : ownedArrayBuffer(key)
  const k = await crypto.subtle.importKey('raw', keyData, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg))
}

function ownedArrayBuffer(data: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(data.byteLength)
  copy.set(data)
  return copy.buffer
}

async function deriveSigningKey(secret: string, date: string, region: string, service: string): Promise<ArrayBuffer> {
  const kDate = await hmac(new TextEncoder().encode(`AWS4${secret}`), date)
  const kRegion = await hmac(kDate, region)
  const kService = await hmac(kRegion, service)
  return hmac(kService, 'aws4_request')
}

function b64url(data: Uint8Array): string {
  return btoa(String.fromCharCode(...data)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function rs256Sign(privateKeyPem: string, data: string): Promise<string> {
  const pem = privateKeyPem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s+/g, '')
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0))
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(data))
  return b64url(new Uint8Array(sig))
}
