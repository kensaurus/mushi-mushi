import { describe, it, expect, afterEach, afterAll, beforeEach, vi } from 'vitest'
import {
  ensureClientId,
  peekConfig,
  updateSavedConfig,
  loadConfig,
  saveConfig,
  resolveXdgConfigPath,
  migrateLegacyConfig,
  LEGACY_CONFIG_PATH,
} from './config.js'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

// Use mkdtempSync (not a predictable `${Date.now()}` path) so the test cannot
// be hijacked via symlink-race on a shared tmp dir. Each run gets its own
// private directory with mode 0o700.
const TEST_DIR = mkdtempSync(join(tmpdir(), 'mushirc-test-'))
const TEST_PATH = join(TEST_DIR, '.mushirc')

// A developer's own MUSHI_* variables overlay the file under test, and a failed assertion would print the key.
for (const name of Object.keys(process.env)) if (name.startsWith('MUSHI_') && name !== 'MUSHI_NO_KEYCHAIN') delete process.env[name]

afterEach(() => {
  if (existsSync(TEST_PATH)) unlinkSync(TEST_PATH)
})

afterAll(() => {
  rmSync(TEST_DIR, { recursive: true, force: true })
})

describe('loadConfig', () => {
  // Save and restore env vars so tests are hermetic.
  const WATCHED_VARS = ['MUSHI_API_KEY', 'MUSHI_PROJECT_ID', 'MUSHI_API_ENDPOINT', 'MUSHI_ENDPOINT'] as const
  let savedEnv: Partial<Record<typeof WATCHED_VARS[number], string | undefined>> = {}

  beforeEach(() => {
    savedEnv = {}
    for (const v of WATCHED_VARS) savedEnv[v] = process.env[v]
    for (const v of WATCHED_VARS) delete process.env[v]
  })

  afterEach(() => {
    for (const v of WATCHED_VARS) {
      if (savedEnv[v] === undefined) delete process.env[v]
      else process.env[v] = savedEnv[v]
    }
  })

  it('returns empty object when file does not exist and no env vars set', () => {
    expect(loadConfig('/tmp/nonexistent-mushirc')).toEqual({})
  })

  it('reads a valid config file', () => {
    saveConfig({ apiKey: 'test-key', endpoint: 'https://example.com' }, TEST_PATH)
    const config = loadConfig(TEST_PATH)
    expect(config.apiKey).toBe('test-key')
    expect(config.endpoint).toBe('https://example.com')
  })

  it('env vars overlay file values (env wins)', () => {
    saveConfig({ apiKey: 'from-file', endpoint: 'https://file.example.com' }, TEST_PATH)
    process.env['MUSHI_API_KEY'] = 'from-env'
    process.env['MUSHI_API_ENDPOINT'] = 'https://env.example.com'
    const config = loadConfig(TEST_PATH)
    expect(config.apiKey).toBe('from-env')
    expect(config.endpoint).toBe('https://env.example.com')
  })

  it('strips trailing slashes from an env endpoint', () => {
    process.env['MUSHI_API_ENDPOINT'] = 'https://xyz.supabase.co/functions/v1/api/'
    expect(loadConfig('/tmp/nonexistent-mushirc').endpoint).toBe('https://xyz.supabase.co/functions/v1/api')
  })

  it('env vars work without a config file', () => {
    process.env['MUSHI_API_KEY'] = 'mushi_envkey123'
    process.env['MUSHI_PROJECT_ID'] = '542b34e0-019e-41fe-b900-7b637717bb86'
    process.env['MUSHI_API_ENDPOINT'] = 'https://xyz.supabase.co/functions/v1/api'
    const config = loadConfig('/tmp/nonexistent-mushirc')
    expect(config.apiKey).toBe('mushi_envkey123')
    expect(config.projectId).toBe('542b34e0-019e-41fe-b900-7b637717bb86')
    expect(config.endpoint).toBe('https://xyz.supabase.co/functions/v1/api')
  })

  it('MUSHI_ENDPOINT aliases MUSHI_API_ENDPOINT when the latter is unset', () => {
    delete process.env['MUSHI_API_ENDPOINT']
    delete process.env['MUSHI_API_KEY']
    delete process.env['MUSHI_PROJECT_ID']
    process.env['MUSHI_ENDPOINT'] = 'https://alias.supabase.co/functions/v1/api'
    const config = loadConfig('/tmp/nonexistent-mushirc')
    expect(config.endpoint).toBe('https://alias.supabase.co/functions/v1/api')
    delete process.env['MUSHI_ENDPOINT']
  })

  it('a blank MUSHI_API_ENDPOINT does not hide the saved endpoint or the alias', () => {
    saveConfig({ endpoint: 'https://self.example.com' }, TEST_PATH)
    process.env['MUSHI_API_ENDPOINT'] = '   '
    expect(loadConfig(TEST_PATH).endpoint).toBe('https://self.example.com')
    process.env['MUSHI_ENDPOINT'] = 'https://alias.example.com'
    expect(loadConfig(TEST_PATH).endpoint).toBe('https://alias.example.com')
  })

  it('file values survive when env vars are absent', () => {
    saveConfig({ apiKey: 'from-file', projectId: 'proj_fileonly' }, TEST_PATH)
    const config = loadConfig(TEST_PATH)
    expect(config.apiKey).toBe('from-file')
    expect(config.projectId).toBe('proj_fileonly')
  })

  it('tightens permissions of a world-readable legacy config on load', () => {
    if (process.platform === 'win32') return
    writeFileSync(TEST_PATH, JSON.stringify({ apiKey: 'legacy' }))
    chmodSync(TEST_PATH, 0o644)
    loadConfig(TEST_PATH)
    const mode = statSync(TEST_PATH).mode & 0o777
    expect(mode).toBe(0o600)
  })
})

describe('the saved key goes only to the server it was saved for', () => {
  const VARS = ['MUSHI_API_KEY', 'MUSHI_PROJECT_ID', 'MUSHI_API_ENDPOINT', 'MUSHI_ENDPOINT', 'MUSHI_PROFILE', 'MUSHI_CONSOLE_URL'] as const
  const CLOUD = 'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api'
  const SELF = 'http://192.168.1.20:54321/functions/v1/api'
  let saved: Record<string, string | undefined> = {}
  let said: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    saved = Object.fromEntries(VARS.map((v) => [v, process.env[v]]))
    for (const v of VARS) delete process.env[v]
    said = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  })
  afterEach(() => {
    said.mockRestore()
    for (const v of VARS) if (saved[v] === undefined) delete process.env[v]; else process.env[v] = saved[v]
  })
  const onDisk = () => JSON.parse(readFileSync(TEST_PATH, 'utf-8')) as Record<string, unknown>

  it.each(['MUSHI_API_ENDPOINT', 'MUSHI_ENDPOINT'])('%s set to another server leaves the key and the SDK key out', (name) => {
    saveConfig({ apiKey: 'mushi_cloud', projectId: 'p1', sdkKey: { projectId: 'p1', key: 'mushi_sdk' } }, TEST_PATH)
    process.env[name] = SELF
    expect(loadConfig(TEST_PATH)).toEqual({ projectId: 'p1', endpoint: SELF })
    expect(peekConfig(TEST_PATH).apiKey).toBeUndefined()
  })

  it('a command\'s own --endpoint counts the same, and wins over the environment', () => {
    saveConfig({ apiKey: 'mushi_cloud', endpoint: CLOUD }, TEST_PATH)
    expect(loadConfig(TEST_PATH, { endpoint: SELF }).apiKey).toBeUndefined()
    process.env['MUSHI_API_ENDPOINT'] = SELF
    expect(loadConfig(TEST_PATH, { endpoint: `${CLOUD}/` })).toMatchObject({ apiKey: 'mushi_cloud', endpoint: CLOUD })
  })

  it('a key given with the address is used, and plain http works for a server of your own', () => {
    saveConfig({ apiKey: 'mushi_cloud', endpoint: CLOUD }, TEST_PATH)
    process.env['MUSHI_API_ENDPOINT'] = SELF
    process.env['MUSHI_API_KEY'] = 'mushi_self'
    expect(loadConfig(TEST_PATH)).toMatchObject({ apiKey: 'mushi_self', endpoint: SELF })
    delete process.env['MUSHI_API_KEY']
    saveConfig({ apiKey: 'mushi_self', endpoint: SELF }, TEST_PATH)
    expect(loadConfig(TEST_PATH).apiKey).toBe('mushi_self')
  })

  it.each([[CLOUD], [undefined]])('changing only the endpoint keeps the key with its server (%s)', (first) => {
    saveConfig({ apiKey: 'mushi_cloud', ...(first ? { endpoint: first } : {}) }, TEST_PATH)
    updateSavedConfig({ endpoint: SELF }, TEST_PATH)
    expect(onDisk()).toEqual({ apiKey: 'mushi_cloud', endpoint: SELF, apiKeyEndpoint: CLOUD })
    expect(loadConfig(TEST_PATH).apiKey).toBeUndefined()
    // Back to the first server: the key works again.
    updateSavedConfig({ endpoint: CLOUD }, TEST_PATH)
    expect(onDisk()).toEqual({ apiKey: 'mushi_cloud', endpoint: CLOUD })
    expect(loadConfig(TEST_PATH).apiKey).toBe('mushi_cloud')
  })

  it('a new key belongs to the endpoint it is saved with, in a named profile too', () => {
    updateSavedConfig({ apiKey: 'mushi_cloud' }, TEST_PATH)
    updateSavedConfig({ endpoint: SELF }, TEST_PATH)
    updateSavedConfig({ apiKey: 'mushi_self' }, TEST_PATH)
    expect(onDisk()).toEqual({ apiKey: 'mushi_self', endpoint: SELF })
    process.env['MUSHI_PROFILE'] = 'staging'
    updateSavedConfig({ apiKey: 'mushi_staging', endpoint: CLOUD }, TEST_PATH)
    updateSavedConfig({ endpoint: SELF }, TEST_PATH)
    expect(loadConfig(TEST_PATH).apiKey).toBeUndefined()
    delete process.env['MUSHI_PROFILE']
    expect(loadConfig(TEST_PATH).apiKey).toBe('mushi_self')
  })

  it('an address meant for one command is not written into the saved config', () => {
    saveConfig({ apiKey: 'mushi_cloud', endpoint: CLOUD, projectId: 'p1' }, TEST_PATH)
    process.env['MUSHI_API_ENDPOINT'] = SELF
    ensureClientId(TEST_PATH)
    expect(onDisk()).toMatchObject({ apiKey: 'mushi_cloud', endpoint: CLOUD, projectId: 'p1', clientId: expect.any(String) })
  })
})

describe('saveConfig', () => {
  it('writes and reads back config', () => {
    saveConfig({ apiKey: 'abc', projectId: 'proj_1' }, TEST_PATH)
    const loaded = loadConfig(TEST_PATH)
    expect(loaded.apiKey).toBe('abc')
    expect(loaded.projectId).toBe('proj_1')
  })

  it('overwrites existing config', () => {
    saveConfig({ apiKey: 'first' }, TEST_PATH)
    saveConfig({ apiKey: 'second' }, TEST_PATH)
    expect(loadConfig(TEST_PATH).apiKey).toBe('second')
  })

  it('writes the file with mode 0o600 on Unix', () => {
    if (process.platform === 'win32') return
    saveConfig({ apiKey: 'secret' }, TEST_PATH)
    const mode = statSync(TEST_PATH).mode & 0o777
    expect(mode).toBe(0o600)
  })

  it('mkdir -p the parent directory on first save', () => {
    const nested = join(TEST_DIR, 'a', 'b', 'c', 'config.json')
    saveConfig({ apiKey: 'nested' }, nested)
    expect(existsSync(nested)).toBe(true)
    expect(loadConfig(nested).apiKey).toBe('nested')
    rmSync(join(TEST_DIR, 'a'), { recursive: true, force: true })
  })
})

describe('resolveXdgConfigPath', () => {
  // Save and restore env so each test is hermetic.
  let savedXdg: string | undefined
  let savedAppdata: string | undefined

  beforeEach(() => {
    savedXdg = process.env['XDG_CONFIG_HOME']
    savedAppdata = process.env['APPDATA']
  })

  afterEach(() => {
    if (savedXdg === undefined) delete process.env['XDG_CONFIG_HOME']
    else process.env['XDG_CONFIG_HOME'] = savedXdg
    if (savedAppdata === undefined) delete process.env['APPDATA']
    else process.env['APPDATA'] = savedAppdata
  })

  it('honours XDG_CONFIG_HOME when set', () => {
    process.env['XDG_CONFIG_HOME'] = '/tmp/xdg-test'
    expect(resolveXdgConfigPath()).toBe(join('/tmp/xdg-test', 'mushi', 'config.json'))
  })

  it('treats an empty XDG_CONFIG_HOME as unset (per spec)', () => {
    process.env['XDG_CONFIG_HOME'] = ''
    delete process.env['APPDATA']
    const resolved = resolveXdgConfigPath()
    if (process.platform !== 'win32') {
      // Linux/macOS: ~/.config/mushi/config.json
      expect(resolved.endsWith(join('.config', 'mushi', 'config.json'))).toBe(true)
    }
  })
})

describe('migrateLegacyConfig', () => {
  let legacyPath: string
  let xdgPath: string

  beforeEach(() => {
    legacyPath = join(TEST_DIR, 'legacy-mushirc')
    xdgPath = join(TEST_DIR, 'xdg', 'mushi', 'config.json')
  })

  afterEach(() => {
    if (existsSync(legacyPath)) unlinkSync(legacyPath)
    rmSync(join(TEST_DIR, 'xdg'), { recursive: true, force: true })
  })

  it('moves a legacy ~/.mushirc into the XDG path on first call', () => {
    writeFileSync(legacyPath, JSON.stringify({ apiKey: 'legacy_key', projectId: 'legacy_proj' }))
    const migrated = migrateLegacyConfig(legacyPath, xdgPath)
    expect(migrated).toEqual({ apiKey: 'legacy_key', projectId: 'legacy_proj' })
    expect(existsSync(legacyPath)).toBe(false)
    expect(existsSync(xdgPath)).toBe(true)
    expect(JSON.parse(readFileSync(xdgPath, 'utf-8'))).toEqual({
      apiKey: 'legacy_key',
      projectId: 'legacy_proj',
    })
  })

  it('returns null when no legacy file exists', () => {
    expect(migrateLegacyConfig('/tmp/definitely-not-here', xdgPath)).toBeNull()
  })

  it('leaves a malformed legacy file in place rather than dropping it', () => {
    writeFileSync(legacyPath, 'not-json{{{')
    const migrated = migrateLegacyConfig(legacyPath, xdgPath)
    expect(migrated).toBeNull()
    // CRITICAL: the malformed file is preserved so the user can recover.
    expect(existsSync(legacyPath)).toBe(true)
    expect(existsSync(xdgPath)).toBe(false)
  })

  it('exports LEGACY_CONFIG_PATH so callers can reference it', () => {
    expect(typeof LEGACY_CONFIG_PATH).toBe('string')
    expect(LEGACY_CONFIG_PATH.endsWith('.mushirc')).toBe(true)
  })
})

describe('loadConfig — legacy migration path', () => {
  let legacyPath: string
  const WATCHED_VARS = ['MUSHI_API_KEY', 'MUSHI_PROJECT_ID', 'MUSHI_API_ENDPOINT', 'MUSHI_ENDPOINT'] as const
  let savedEnv: Partial<Record<typeof WATCHED_VARS[number], string | undefined>> = {}

  beforeEach(() => {
    legacyPath = join(TEST_DIR, 'auto-legacy')
    savedEnv = {}
    for (const v of WATCHED_VARS) savedEnv[v] = process.env[v]
    for (const v of WATCHED_VARS) delete process.env[v]
  })

  afterEach(() => {
    if (existsSync(legacyPath)) unlinkSync(legacyPath)
    rmSync(join(TEST_DIR, 'auto-xdg'), { recursive: true, force: true })
    for (const v of WATCHED_VARS) {
      if (savedEnv[v] === undefined) delete process.env[v]
      else process.env[v] = savedEnv[v]
    }
  })

  it('does NOT migrate when an explicit non-default path is passed', () => {
    // A test/CI caller passing an explicit path should never trigger
    // migration of the user's real ~/.mushirc.
    writeFileSync(legacyPath, JSON.stringify({ apiKey: 'should-not-migrate' }))
    const result = loadConfig('/tmp/non-existent-explicit-path')
    expect(result).toEqual({})
    expect(existsSync(legacyPath)).toBe(true)
  })
})
