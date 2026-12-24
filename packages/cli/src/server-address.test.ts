import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ANGULAR_SETTINGS_FILE, angularSettings } from './angular-settings.js'
import { snippetWith } from './count-visits.js'
import { envVarsToWrite, FRAMEWORK_IDS, FRAMEWORKS, type FrameworkId } from './detect.js'
import { CLOUD_API_ENDPOINT, isOwnServer } from './endpoint.js'
import { addressHint, addressProblem } from './server-address.js'

const OWN = 'https://mushi.example.com/functions/v1/api'
const FIELD = /\b(?:apiEndpoint|endpoint)(?::|=\{)/

/** What the browser SDK reads by itself, from its own code, and the wrappers that hand over to it. */
const sdkSource = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const envReads = sdkSource('core/src/env-config.ts')
const WRAPPERS: Record<string, string> = {
  'mushi-mushi': 'web/src/mushi.ts',
  'mushi-mushi/react': 'react/src/provider.tsx',
  'mushi-mushi/vue': 'vue/src/index.ts',
  'mushi-mushi/svelte': 'svelte/src/index.ts',
}

function sdkReadsAddress(id: FrameworkId): boolean {
  const wrapper = WRAPPERS[FRAMEWORKS[id].importPath]
  if (!wrapper || !/resolveEnvConfig\(\)|Mushi\.init\(config\)/.test(sdkSource(wrapper))) return false
  // The SDK gets the address where the app's own code gets the key: from the same object, under the same prefix.
  const [, from, prefix] = /apiKey: (import\.meta\.env|process\.env)\.([A-Z_]*)MUSHI_API_KEY/.exec(FRAMEWORKS[id].snippet()) ?? []
  if (!from) return false
  const name = `${prefix}MUSHI_API_ENDPOINT`
  return envReads.includes(from === 'process.env' ? `=> process.env.${name})` : `tryImportMetaEnv('${name}')`)
}

describe('the address of your own server reaches the app', () => {
  it.each(FRAMEWORK_IDS)('%s', (id) => {
    const framework = FRAMEWORKS[id]
    const own = snippetWith(framework, [], true)
    const hosted = snippetWith(framework)
    const written = id === 'angular' ? angularSettings('mushi_k', 'p', OWN) : envVarsToWrite('mushi_k', 'p', framework, OWN)
    expect(written).toContain(OWN)

    expect(hosted).not.toMatch(FIELD)
    expect(id === 'angular' ? angularSettings('mushi_k', 'p', CLOUD_API_ENDPOINT) : envVarsToWrite('mushi_k', 'p', framework, CLOUD_API_ENDPOINT)).not.toMatch(/endpoint/i)

    if (id === 'angular') {
      expect(own).toContain('...mushi,')
      expect(written).toContain(`apiEndpoint: "${OWN}"`)
    } else if (sdkReadsAddress(id)) {
      expect(own).toBe(hosted)
    } else {
      expect(own).toMatch(FIELD)
      const name = /^(\w*MUSHI_API_ENDPOINT)=/m.exec(written)![1]
      // Nuxt fills runtimeConfig.public.mushiApiEndpoint from NUXT_PUBLIC_MUSHI_API_ENDPOINT.
      expect(own).toContain(id === 'nuxt' ? 'config.mushiApiEndpoint' : name)
    }
  })

  it('the SDK code names these as the ones that read it', () => {
    expect(FRAMEWORK_IDS.filter(sdkReadsAddress)).toEqual(['next', 'react', 'solid', 'vue', 'svelte', 'sveltekit', 'vanilla'])
  })

  it('Nuxt and Remix pass it on in each of their two places', () => {
    const remix = snippetWith(FRAMEWORKS.remix, [], true)
    expect(remix).toContain('MUSHI_API_ENDPOINT: process.env.MUSHI_API_ENDPOINT,')
    expect(remix).toContain('apiEndpoint: ENV.MUSHI_API_ENDPOINT')
    expect(snippetWith(FRAMEWORKS.nuxt, [], true)).toMatch(/runtimeConfig: .*mushiApiEndpoint: ''/)
  })

  it('Capacitor calls the setting endpoint, as its plugin does', () => {
    expect(sdkSource('capacitor/src/definitions.ts')).toMatch(/\bendpoint\?: string/)
    expect(snippetWith(FRAMEWORKS.capacitor, [], true)).toMatch(/^ {2}endpoint: import\.meta\.env\.VITE_MUSHI_API_ENDPOINT,$/m)
  })

  it.each(FRAMEWORK_IDS)('%s: a visits answer still lands in the code', (id) => {
    const code = snippetWith(FRAMEWORKS[id], [['trackSessions', 'true']], true)
    expect(code.match(/trackSessions/g)).toHaveLength(1)
    if (FIELD.test(snippetWith(FRAMEWORKS[id], [], true))) expect(code).toMatch(FIELD)
  })
})

describe('isOwnServer', () => {
  it('is false for ours, for none and for a text that is no address', () => {
    for (const e of [undefined, '', CLOUD_API_ENDPOINT, `${CLOUD_API_ENDPOINT}/`, 'nonsense']) expect(isOwnServer(e), String(e)).toBe(false)
    expect(isOwnServer(OWN)).toBe(true)
    expect(isOwnServer('http://localhost:54321/functions/v1/api')).toBe(true)
  })
})

describe('an app that would send to our server', () => {
  let cwd: string
  const put = async (files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      await mkdir(dirname(join(cwd, file)), { recursive: true })
      await writeFile(join(cwd, file), text, 'utf8')
    }
  }
  const app = (dep: string) => ({ 'package.json': JSON.stringify({ dependencies: { [dep]: '1.0.0' } }) })
  beforeEach(async () => { cwd = await mkdtemp(join(tmpdir(), 'mushi-address-')) })
  afterEach(async () => { await rm(cwd, { recursive: true, force: true }) })

  it('is named when the SDK does not read the address and the code does not pass it', async () => {
    await put({ ...app('expo'), '.env.local': `EXPO_PUBLIC_MUSHI_API_ENDPOINT=${OWN}`, 'App.tsx': snippetWith(FRAMEWORKS.expo) })
    expect(await addressProblem(cwd, OWN)).toContain('apiEndpoint={process.env.EXPO_PUBLIC_MUSHI_API_ENDPOINT}')
    await put({ 'App.tsx': snippetWith(FRAMEWORKS.expo, [], true) })
    expect(await addressProblem(cwd, OWN)).toBeNull()
  })

  it('is named when the env file has no address, or ours', async () => {
    await put({ ...app('next'), '.env.local': 'NEXT_PUBLIC_MUSHI_API_KEY=k', 'app/providers.tsx': snippetWith(FRAMEWORKS.next) })
    expect(await addressProblem(cwd, OWN)).toContain(`NEXT_PUBLIC_MUSHI_API_ENDPOINT=${OWN}`)
    await put({ '.env.local': `NEXT_PUBLIC_MUSHI_API_ENDPOINT=${CLOUD_API_ENDPOINT}` })
    expect(await addressProblem(cwd, OWN)).toContain('NEXT_PUBLIC_MUSHI_API_ENDPOINT')
    await put({ '.env.local': `NEXT_PUBLIC_MUSHI_API_ENDPOINT="${OWN}"` })
    expect(await addressProblem(cwd, OWN)).toBeNull()
  })

  it('is named for an Angular settings file without the address', async () => {
    await put({ ...app('@angular/core'), 'src/app/app.config.ts': snippetWith(FRAMEWORKS.angular), [ANGULAR_SETTINGS_FILE]: angularSettings('mushi_k', 'p') })
    expect(await addressProblem(cwd, OWN)).toContain(ANGULAR_SETTINGS_FILE)
    await put({ [ANGULAR_SETTINGS_FILE]: angularSettings('mushi_k', 'p', OWN) })
    expect(await addressProblem(cwd, OWN)).toBeNull()
  })

  it('is not asked about on our server, nor when the app does not use the SDK yet', async () => {
    await put({ ...app('expo'), 'App.tsx': snippetWith(FRAMEWORKS.expo) })
    expect(await addressProblem(cwd, CLOUD_API_ENDPOINT)).toBeNull()
    expect(await addressProblem(cwd, undefined)).toBeNull()
    await put({ 'App.tsx': 'export default 1' })
    expect(await addressProblem(cwd, OWN)).toBeNull()
  })

  it('an address in code of another tool does not count', async () => {
    await put({ ...app('expo'), 'App.tsx': snippetWith(FRAMEWORKS.expo), 'src/shop.ts': 'export const shop = { apiEndpoint: "https://shop.test" }' })
    expect(await addressProblem(cwd, OWN)).not.toBeNull()
  })
})

describe('the line to add', () => {
  it('is empty where the env file is enough', () => {
    expect(addressHint(FRAMEWORKS.react)).toBeNull()
    expect(addressHint(FRAMEWORKS.angular)).toBeNull()
    expect(addressHint(FRAMEWORKS.express)).toContain('apiEndpoint: process.env.MUSHI_API_ENDPOINT,')
  })
})
