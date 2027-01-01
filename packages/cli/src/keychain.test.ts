/**
 * FILE: packages/cli/src/keychain.test.ts
 * PURPOSE: The OS keychain is actually reachable from the ESM build, and a
 *          command that replaces the saved key keeps the keychain in step.
 *
 * Why (2026-10-16): the CLI loaded @napi-rs/keyring with a bare `require`,
 * which does not exist in an ES module, so the keychain was silently off for
 * every user; and `mushi keys rotate` / `mushi config apiKey` wrote the new
 * key only to the file, which would lose to the old key in the keychain.
 *
 * An entry is saved for one profile on one server (2026-12-17), and read back
 * for no other.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeModule from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// An in-memory stand-in for the OS keychain, served through createRequire.
const store = vi.hoisted(() => ({
  entries: new Map<string, string>(),
  failWrites: false,
}))

vi.mock('node:module', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeModule>()
  class FakeEntry {
    constructor(
      private service: string,
      private account: string,
    ) {}
    private get id() {
      return `${this.service}/${this.account}`
    }
    setPassword(value: string) {
      if (store.failWrites) throw new Error('keychain locked')
      store.entries.set(this.id, value)
    }
    getPassword() {
      return store.entries.get(this.id) ?? null
    }
    deletePassword() {
      store.entries.delete(this.id)
    }
  }
  return {
    ...actual,
    createRequire: () => (id: string) => {
      if (id === '@napi-rs/keyring') return { Entry: FakeEntry }
      throw new Error(`unexpected require ${id}`)
    },
  }
})

beforeEach(() => {
  vi.resetModules()
  store.entries.clear()
  store.failWrites = false
  delete process.env['MUSHI_NO_KEYCHAIN']
})
afterEach(() => {
  vi.resetModules()
})

const CLOUD = 'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api'
const SELF = 'http://192.168.1.20:54321/functions/v1/api'

describe('keychain', () => {
  it('loads the native module from the ES module build', async () => {
    const { isKeychainEnabled, trySaveKeyToKeychain, tryLoadKeyFromKeychain } = await import('./keychain.js')
    expect(isKeychainEnabled()).toBe(true)
    expect(trySaveKeyToKeychain('mushi_old', 'default', CLOUD)).toBe(true)
    expect(tryLoadKeyFromKeychain('default', CLOUD)).toBe('mushi_old')
  })

  it('gives a key out only for the profile and the server it was saved for', async () => {
    const { trySaveKeyToKeychain, tryLoadKeyFromKeychain } = await import('./keychain.js')
    trySaveKeyToKeychain('mushi_cloud', 'default', CLOUD)
    trySaveKeyToKeychain('mushi_self', 'default', SELF)
    expect(tryLoadKeyFromKeychain('default', `${CLOUD}/`)).toBe('mushi_cloud')
    expect(tryLoadKeyFromKeychain('default', SELF)).toBe('mushi_self')
    expect(tryLoadKeyFromKeychain('default', SELF.replace('54321', '8000'))).toBeNull()
    expect(tryLoadKeyFromKeychain('work', CLOUD)).toBeNull()
  })

  it('moves the keychain to the new key after a rotation', async () => {
    const { syncKeychainAfterKeyChange, trySaveKeyToKeychain, tryLoadKeyFromKeychain } = await import('./keychain.js')
    trySaveKeyToKeychain('mushi_old', 'default', CLOUD)
    expect(syncKeychainAfterKeyChange('mushi_new', 'default', CLOUD)).toBe('updated')
    expect(tryLoadKeyFromKeychain('default', CLOUD)).toBe('mushi_new')
  })

  it('removes a stale entry it cannot overwrite, so the file key wins', async () => {
    const { syncKeychainAfterKeyChange, trySaveKeyToKeychain, tryLoadKeyFromKeychain } = await import('./keychain.js')
    trySaveKeyToKeychain('mushi_old', 'default', CLOUD)
    store.failWrites = true
    expect(syncKeychainAfterKeyChange('mushi_new', 'default', CLOUD)).toBe('removed')
    expect(tryLoadKeyFromKeychain('default', CLOUD)).toBeNull()
  })

  it('does not create an entry for a profile that never had one', async () => {
    const { syncKeychainAfterKeyChange, tryLoadKeyFromKeychain } = await import('./keychain.js')
    expect(syncKeychainAfterKeyChange('mushi_new', 'staging', CLOUD)).toBe('none')
    expect(tryLoadKeyFromKeychain('staging', CLOUD)).toBeNull()
  })

  it('stays off when MUSHI_NO_KEYCHAIN is set', async () => {
    process.env['MUSHI_NO_KEYCHAIN'] = '1'
    const { isKeychainEnabled } = await import('./keychain.js')
    expect(isKeychainEnabled()).toBe(false)
  })
})

describe('the keychain and the config file together', () => {
  const ENV = ['MUSHI_API_KEY', 'MUSHI_API_ENDPOINT', 'MUSHI_ENDPOINT', 'MUSHI_PROJECT_ID', 'MUSHI_PROFILE', 'MUSHI_CONSOLE_URL']
  const was = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))
  let dir = ''
  let path = ''
  let said: string[] = []
  beforeEach(() => {
    for (const k of ENV) delete process.env[k]
    dir = mkdtempSync(join(tmpdir(), 'mushi-keychain-'))
    path = join(dir, 'config.json')
    said = []
    vi.spyOn(process.stderr, 'write').mockImplementation((t) => (said.push(String(t)), true))
  })
  afterEach(() => {
    vi.restoreAllMocks()
    for (const k of ENV) if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]
    rmSync(dir, { recursive: true, force: true })
  })
  /** What an older CLI left: one entry per profile, with no server. */
  const oldEntry = (profile: string, key: string) => store.entries.set(`mushi-cli/api-key:${profile}`, key)

  it('two profiles on two servers never get each other\'s key, whichever is active', async () => {
    const { loadConfig, saveConfig, setActiveProfile, activeProfileName } = await import('./config.js')
    const { trySaveKeyToKeychain } = await import('./keychain.js')
    for (const [profile, key, endpoint] of [['default', 'mushi_cloud', CLOUD], ['work', 'mushi_work', SELF]] as const) {
      saveConfig({ apiKey: key, endpoint }, path, { profile })
      trySaveKeyToKeychain(key, profile, endpoint)
    }
    expect(loadConfig(path)).toMatchObject({ apiKey: 'mushi_cloud', endpoint: CLOUD })
    // Active in the file, with no flag or variable: the keychain follows the file.
    setActiveProfile('work', path)
    expect(activeProfileName(path)).toBe('work')
    expect(loadConfig(path)).toMatchObject({ apiKey: 'mushi_work', endpoint: SELF })
    // Also when the active profile has nothing of its own in the keychain.
    store.entries.delete(`mushi-cli/api-key:work@${new URL(SELF).origin}`)
    expect(loadConfig(path)).toMatchObject({ apiKey: 'mushi_work', endpoint: SELF })
    expect(loadConfig(path, { profile: 'default' })).toMatchObject({ apiKey: 'mushi_cloud', endpoint: CLOUD })
    expect(said).toEqual([])
  })

  it('someone with one profile notices nothing: the file has the key and its server', async () => {
    oldEntry('default', 'mushi_mine')
    writeFileSync(path, JSON.stringify({ apiKey: 'mushi_mine', projectId: 'p', endpoint: CLOUD }))
    const { loadConfig } = await import('./config.js')
    expect(loadConfig(path)).toEqual({ apiKey: 'mushi_mine', projectId: 'p', endpoint: CLOUD })
    expect(said).toEqual([])
  })

  it('an old entry with no server is never used; the person is asked to sign in once, in plain words', async () => {
    oldEntry('default', 'mushi_whose')
    writeFileSync(path, JSON.stringify({ projectId: 'p', endpoint: SELF }))
    const { loadConfig } = await import('./config.js')
    expect(loadConfig(path).apiKey).toBeUndefined()
    loadConfig(path)
    expect(said).toEqual(['note: the key in your keychain does not say which server it is for, so it is not used. Sign in again: npx mushi-mushi login\n'])
    // Signing in replaces it.
    const { trySaveKeyToKeychain } = await import('./keychain.js')
    trySaveKeyToKeychain('mushi_mine', 'default', SELF)
    expect([...store.entries.keys()]).toEqual([`mushi-cli/api-key:default@${new URL(SELF).origin}`])
    expect(loadConfig(path).apiKey).toBe('mushi_mine')
  })

  it('a key in the keychain stays with its server when only the endpoint changes', async () => {
    const { loadConfig, saveConfig, updateSavedConfig } = await import('./config.js')
    const { trySaveKeyToKeychain } = await import('./keychain.js')
    saveConfig({ apiKey: 'mushi_cloud', endpoint: CLOUD }, path)
    trySaveKeyToKeychain('mushi_cloud', 'default', CLOUD)
    updateSavedConfig({ endpoint: SELF }, path)
    expect(loadConfig(path).apiKey).toBeUndefined()
    process.env['MUSHI_API_ENDPOINT'] = CLOUD
    expect(loadConfig(path).apiKey).toBe('mushi_cloud')
  })
})
