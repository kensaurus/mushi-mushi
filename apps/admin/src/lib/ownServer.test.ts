/**
 * A console on someone's own server prints code that sends to that server.
 * `RESOLVED_EXTERNAL_API_URL` is mocked, so each call below also proves that
 * the address reaches the text without the page passing it on.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { discoverySnippet } from '../components/inventory/inventoryView'
import { builderPrompt, HOSTS, hostGuide } from './hostingEnvHint'
import { ownServerAddress, SDK_DEFAULT_API_URL } from './ownServer'
import { DEFAULT_SDK_CONFIG, FRAMEWORKS, renderSnippet, type Framework } from './sdkSnippets'

const OWN = 'https://mushi.example.com/functions/v1/api'
vi.mock('./env', async (original) => ({
  ...(await original<object>()),
  RESOLVED_EXTERNAL_API_URL: 'https://mushi.example.com/functions/v1/api',
}))

type Variant = [name: string, fw: Framework, bundler: 'vite' | 'next' | null, cliId: string | null]
const VARIANTS: Variant[] = [
  ...FRAMEWORKS.map((fw): Variant => [fw, fw, null, fw === 'loader' ? null : fw]),
  ['react on Next.js', 'react', 'next', 'next'],
  ['react on Vite', 'react', 'vite', 'react'],
]
const snippet = (fw: Framework, bundler: 'vite' | 'next' | null, options = {}) =>
  renderSnippet(fw, 'p1', 'mushi_k', DEFAULT_SDK_CONFIG, null, bundler, options)
const ADDRESS_FIELD = /\b(apiEndpoint|endpoint)(?=:|=\{|=")/

/** The setup command's own table, read from its source: both print code for the same SDKs. */
interface Cli {
  FRAMEWORKS: Record<string, { snippet: (ownServer?: boolean) => string }>
  envVarsToWrite: (key: string, project: string, framework: unknown, endpoint?: string) => string
}
const cli = Object.values(import.meta.glob<Cli>('../../../../packages/cli/src/detect.ts', { eager: true }))[0]!

describe('code for an app of an own server', () => {
  it.each(VARIANTS)('%s sends to that server', (_name, fw, bundler) => {
    for (const lockInCode of [false, true]) {
      const own = snippet(fw, bundler, { lockInCode })
      const hosted = snippet(fw, bundler, { lockInCode, endpoint: SDK_DEFAULT_API_URL })
      expect(own).toContain(OWN)
      expect(hosted).not.toMatch(/endpoint/i)
      // Only lines are added: the rest of the code is what everyone gets.
      const ownLines = own.split('\n')
      const kept = hosted.split('\n').map((l) => l.replace("apiKey: 'mushi_k' }", "apiKey: 'mushi_k'"))
      expect(kept.filter((l) => !ownLines.some((o) => o.startsWith(l)))).toEqual([])
    }
  })

  it.each(VARIANTS.filter(([, , , id]) => id))('%s uses the names the setup command uses', (_name, fw, bundler, id) => {
    const framework = cli.FRAMEWORKS[id!]!
    expect(framework, `${id} is unknown to the CLI`).toBeDefined()
    const own = snippet(fw, bundler)
    const added = framework.snippet(true).split('\n').filter((l) => !framework.snippet().split('\n').includes(l)).join('\n')
    const field = ADDRESS_FIELD.exec(added)?.[1]
    if (field) {
      expect(ADDRESS_FIELD.exec(own)?.[1]).toBe(field)
    } else if (bundler) {
      // This SDK reads the env file by itself.
      expect(own).toContain(cli.envVarsToWrite('k', 'p', framework, OWN).split('\n').at(-1))
    } else {
      expect(ADDRESS_FIELD.exec(own)?.[1]).toBe('apiEndpoint')
    }
  })

  it('the Script tag reads that attribute, and the note does not ask to delete it', () => {
    const loader = readFileSync(join(__dirname, '../../../../packages/web/src/loader-config.ts'), 'utf8')
    expect(loader).toContain("read('endpoint')")
    expect(snippet('loader', null)).toContain(`  data-endpoint="${OWN}"`)
    expect(snippet('loader', null, { lockInCode: true })).not.toContain('Delete one')
  })

  it('Expo passes the env line on', () => {
    const own = snippet('expo', null)
    expect(own).toContain(`\nEXPO_PUBLIC_MUSHI_API_ENDPOINT=${OWN}\n`)
    expect(own).toContain('apiEndpoint={process.env.EXPO_PUBLIC_MUSHI_API_ENDPOINT}')
  })

  it('the code that lists an app\'s pages carries it too', () => {
    expect(discoverySnippet('p1')).toContain(`  apiEndpoint: '${OWN}',`)
    expect(discoverySnippet('p1', SDK_DEFAULT_API_URL)).not.toMatch(/endpoint/i)
  })
})

describe('where the values go when the app is live', () => {
  const input = { projectId: 'p1', apiKey: 'mushi_k' }

  it('the prompt for Lovable and Bolt carries the address', () => {
    expect(builderPrompt('p1', 'mushi_k')).toContain(` data-endpoint="${OWN}"></script>`)
    expect(hostGuide('lovable', input).prompt).toContain(OWN)
    expect(builderPrompt('p1', 'mushi_k', SDK_DEFAULT_API_URL)).not.toContain('endpoint')
  })

  it.each(['vercel', 'netlify', 'other'] as const)('%s gets the third value', (host) => {
    const own = hostGuide(host, { ...input, bundler: 'next' })
    expect(own.envNames).toEqual(['NEXT_PUBLIC_MUSHI_PROJECT_ID', 'NEXT_PUBLIC_MUSHI_API_KEY', 'NEXT_PUBLIC_MUSHI_API_ENDPOINT'])
    expect(own.envBlock).toContain(`\nNEXT_PUBLIC_MUSHI_API_ENDPOINT=${OWN}`)
    expect(own.lead).toContain('these three values')
    expect(hostGuide(host, { ...input, bundler: 'next', endpoint: SDK_DEFAULT_API_URL }).lead).toContain('these two values')
  })

  it('an Expo store build gets it as well', () => {
    expect(hostGuide('expo', input).envBlock).toContain(`\nEXPO_PUBLIC_MUSHI_API_ENDPOINT=${OWN}`)
  })

  it('on our server no text names an address', () => {
    for (const host of HOSTS) {
      expect(JSON.stringify(hostGuide(host, { ...input, bundler: 'vite', endpoint: SDK_DEFAULT_API_URL })), host).not.toMatch(/endpoint/i)
    }
  })
})

describe('which address counts as an own server', () => {
  it('is any other than the one an SDK uses by itself', () => {
    const core = readFileSync(join(__dirname, '../../../../packages/core/src/api-client.ts'), 'utf8')
    expect(core).toContain(`DEFAULT_API_ENDPOINT = '${SDK_DEFAULT_API_URL}'`)
    expect(ownServerAddress()).toBe(OWN)
    expect(ownServerAddress('http://localhost:8000/functions/v1/api')).toBe('http://localhost:8000/functions/v1/api')
    for (const e of [SDK_DEFAULT_API_URL, `${SDK_DEFAULT_API_URL}/`, '', '/functions/v1/api']) expect(ownServerAddress(e), e).toBeNull()
  })
})
