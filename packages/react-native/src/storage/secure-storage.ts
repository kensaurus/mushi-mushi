/** AsyncStorage name of the reporter token (any string is a valid AsyncStorage key). */
const REPORTER_TOKEN_KEY = '@mushi:reporter_token'
/**
 * SecureStore names. expo-secure-store accepts only letters, digits, ".", "-" and "_", and
 * throws on anything else: the old '@mushi:reporter_token' / '@mushi:queue_aes_key' threw on
 * every call (2026-11-16, yen-yen). Each launch then got a new, unsaved reporter token, so
 * "Your reports" emptied on restart, and a report whose send failed could not be queued
 * and was lost. Nothing was ever stored under the old SecureStore names (every write threw),
 * so there is nothing to migrate from them; AsyncStorage keeps its old name.
 */
const SECURE_REPORTER_TOKEN_KEY = 'mushi.reporter_token'
const SECURE_QUEUE_CRYPTO_KEY = 'mushi.queue_aes_key'
/** @internal Exported for tests only. Every key this file passes to SecureStore. */
export const SECURE_STORE_KEYS = [SECURE_REPORTER_TOKEN_KEY, SECURE_QUEUE_CRYPTO_KEY] as const
const LEGACY_QUEUE_KEY = '@mushi:offline_queue'
export const ENCRYPTED_QUEUE_KEY = '@mushi:offline_queue_enc'

/** @internal Exported for tests only. */
export const ENCRYPTED_PREFIX = 'mushi_enc_v1:'

type AsyncStorageLike = {
  getItem: (key: string) => Promise<string | null>
  setItem: (key: string, value: string) => Promise<void>
  removeItem: (key: string) => Promise<void>
}

export type { AsyncStorageLike }

/** @internal Exported for tests only. */
export type SecureStoreLike = {
  getItemAsync: (key: string) => Promise<string | null>
  setItemAsync: (key: string, value: string) => Promise<void>
  deleteItemAsync: (key: string) => Promise<void>
}

/** @internal Exported for tests only. AES-GCM and random bytes: the global WebCrypto, or react-native-quick-crypto's. */
export type WebCryptoLike = { subtle: SubtleCrypto; getRandomValues: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer> }

const defaults = { secure: () => loadSecureStoreModule(), async: () => loadAsyncStorageModule(), crypto: () => loadWebCrypto() }
let loaders = defaults

/** @internal Exported for tests only: swap the storage modules (optional peers, absent in tests). */
export function setStorageLoadersForTests(next: { secure: () => Promise<SecureStoreLike | null>; async: () => Promise<AsyncStorageLike | null>; crypto?: () => Promise<WebCryptoLike | null> } | null): void {
  loaders = next ? { ...defaults, ...next } : defaults
}

const loadAsyncStorage = () => loaders.async()
const loadSecureStore = () => loaders.secure()

/** The host's AsyncStorage (an optional peer), or null. */
export async function loadAsyncStorageModule(): Promise<AsyncStorageLike | null> {
  try {
    const mod = await import('@react-native-async-storage/async-storage')
    return mod.default
  } catch {
    return null
  }
}

async function loadSecureStoreModule(): Promise<SecureStoreLike | null> {
  try {
    // `expo-secure-store` is an optional peer dependency. The `as string` cast
    // keeps the literal specifier in the emitted bundle (so Metro still resolves
    // it for consumers who install it) while telling TypeScript not to require
    // the package to be present in this workspace at type-check time.
    const mod = await import('expo-secure-store' as string)
    return (mod.default ?? mod) as SecureStoreLike
  } catch {
    return null
  }
}

/**
 * Hermes has no WebCrypto. Without it, or `react-native-quick-crypto` (an optional peer), the
 * offline queue is kept unencrypted on the device, as the docs say.
 */
async function loadWebCrypto(): Promise<WebCryptoLike | null> {
  const g = globalThis.crypto
  if (typeof g?.subtle?.importKey === 'function') return g as unknown as WebCryptoLike
  try {
    const mod = await import('react-native-quick-crypto' as string)
    const q = (mod.default ?? mod) as Partial<WebCryptoLike>
    return typeof q.subtle?.importKey === 'function' && q.getRandomValues ? (q as WebCryptoLike) : null
  } catch {
    return null
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!)
  if (typeof btoa === 'function') return btoa(binary)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const B = (globalThis as any).Buffer
  if (B) return B.from(bytes).toString('base64')
  return ''
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof atob === 'function') {
    const binary = atob(b64)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
    return out
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const B = (globalThis as any).Buffer
  if (B) return new Uint8Array(B.from(b64, 'base64'))
  return new Uint8Array()
}

async function getOrCreateQueueKey(secure: SecureStoreLike, c: WebCryptoLike): Promise<CryptoKey> {
  let rawB64 = await secure.getItemAsync(SECURE_QUEUE_CRYPTO_KEY)
  if (!rawB64) {
    rawB64 = bytesToBase64(c.getRandomValues(new Uint8Array(32)))
    await secure.setItemAsync(SECURE_QUEUE_CRYPTO_KEY, rawB64)
  }
  return c.subtle.importKey('raw', base64ToBytes(rawB64), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

/**
 * The queue as stored. Plain when encryption is off or not installed (no SecureStore, or no
 * WebCrypto / react-native-quick-crypto). When it is installed and still fails, this throws: the
 * report is not stored, as on web, rather than kept in plain text after all.
 */
export async function encryptQueueBlob(plaintext: string, secureStorage: boolean): Promise<string> {
  if (!secureStorage) return plaintext
  const secure = await loadSecureStore()
  const c = secure && (await loaders.crypto())
  if (!secure || !c) return plaintext
  const key = await getOrCreateQueueKey(secure, c)
  const iv = c.getRandomValues(new Uint8Array(12))
  const cipher = await c.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext))
  const combined = new Uint8Array(iv.length + cipher.byteLength)
  combined.set(iv, 0)
  combined.set(new Uint8Array(cipher), iv.length)
  return ENCRYPTED_PREFIX + bytesToBase64(combined)
}

export async function decryptQueueBlob(stored: string, _secureStorage: boolean): Promise<string> {
  // The ENCRYPTED_PREFIX is the source of truth: if a blob was written
  // encrypted, it MUST be decrypted here even if the caller has since toggled
  // `secureStorage` off. Gating on the current flag returned the still-encrypted
  // string, which then failed JSON.parse upstream and silently wiped the offline
  // queue (data loss). Plaintext blobs (no prefix) pass straight through.
  if (!stored.startsWith(ENCRYPTED_PREFIX)) return stored
  const secure = await loadSecureStore()
  const c = secure && (await loaders.crypto())
  if (!secure || !c) return stored
  const combined = base64ToBytes(stored.slice(ENCRYPTED_PREFIX.length))
  if (combined.length < 13) return stored
  try {
    const key = await getOrCreateQueueKey(secure, c)
    const plain = await c.subtle.decrypt({ name: 'AES-GCM', iv: combined.slice(0, 12) }, key, combined.slice(12))
    return new TextDecoder().decode(plain)
  } catch {
    return stored
  }
}

/**
 * Load the reporter token: SecureStore first, then AsyncStorage (older installs, or a
 * SecureStore that refused the write), moving an AsyncStorage token into SecureStore when it can.
 */
export async function loadReporterToken(secureStorage: boolean): Promise<string | null> {
  if (secureStorage) {
    const secure = await loadSecureStore()
    if (secure) {
      try {
        const fromSecure = await secure.getItemAsync(SECURE_REPORTER_TOKEN_KEY)
        if (fromSecure?.startsWith('mushi_')) return fromSecure
      } catch {
        // SecureStore unusable: the AsyncStorage copy below is the token.
      }
      const storage = await loadAsyncStorage()
      if (!storage) return null
      const legacy = await storage.getItem(REPORTER_TOKEN_KEY)
      if (legacy?.startsWith('mushi_')) {
        try {
          await secure.setItemAsync(SECURE_REPORTER_TOKEN_KEY, legacy)
          await storage.removeItem(REPORTER_TOKEN_KEY)
        } catch {
          // Keep it in AsyncStorage: same token next launch either way.
        }
        return legacy
      }
      return null
    }
  }
  const storage = await loadAsyncStorage()
  if (!storage) return null
  return storage.getItem(REPORTER_TOKEN_KEY)
}

/**
 * Persist the reporter token: SecureStore when enabled, else (or when SecureStore refuses it)
 * AsyncStorage. A token that is not saved is a new reporter every launch, and the reporter's
 * history ("Your reports") is keyed on it.
 */
export async function saveReporterToken(token: string, secureStorage: boolean): Promise<void> {
  if (secureStorage) {
    const secure = await loadSecureStore()
    if (secure) {
      try {
        await secure.setItemAsync(SECURE_REPORTER_TOKEN_KEY, token)
        const storage = await loadAsyncStorage()
        if (storage) await storage.removeItem(REPORTER_TOKEN_KEY)
        return
      } catch {
        // Fall through to AsyncStorage.
      }
    }
  }
  const storage = await loadAsyncStorage()
  if (storage) await storage.setItem(REPORTER_TOKEN_KEY, token)
}

export { LEGACY_QUEUE_KEY }
