/**
 * On someone's own server a terminal command without `--endpoint` signs in to, or installs for, the hosted Mushi
 * Mushi server. These tests read the console's sources and the CLI's own, so a new command cannot forget the address.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const { OWN } = vi.hoisted(() => ({ OWN: 'https://mushi.example.test/functions/v1/api' }))
vi.mock('./env', async (original) => ({ ...(await original<object>()), RESOLVED_EXTERNAL_API_URL: OWN }))

import { CLAUDE_WORK_NEEDS } from './agentCredits'
import { buildMushiConnectCommand, buildMushiInitCommand, cliCommand, TAKES_ENDPOINT } from './cliSetupCommands'
import { runnerFix } from './freshEyes'
import { SDK_DEFAULT_API_URL } from './ownServer'

/** Every source file under `dir` (tests left out), by its path from there. */
function sources(dir: string): Record<string, string> {
  const root = resolve(__dirname, dir)
  const files = (readdirSync(root, { recursive: true }) as string[]).map((f) => f.replace(/\\/g, '/'))
  return Object.fromEntries(
    files.filter((f) => /\.(?:tsx?|mdx)$/.test(f) && !/\.test\.tsx?$/.test(f)).map((f) => [f, readFileSync(join(root, f), 'utf8')]),
  )
}
const CLI = sources('../../../../packages/cli/src/commands')
const CONSOLE = sources('..')

/** Every command the CLI declares ("worker install"), with whether it declares `--endpoint <url>`. */
function declared(): Map<string, boolean> {
  const out = new Map<string, boolean>()
  for (const src of Object.values(CLI)) {
    const starts = [...src.matchAll(/(\w+)\s*\.command\('([\w-]+)/g)]
    starts.forEach((m, i) => {
      const body = src.slice(m.index, starts[i + 1]?.index)
      out.set(m[1] === 'program' ? m[2] : `${m[1]} ${m[2]}`, /ption\(\s*'(?:-e, )?--endpoint <url>'/.test(body))
    })
  }
  return out
}

/** Names a command that is running or was run, or is no text on screen. Everything else is a command to run. */
const NAMED_ONLY: Record<string, string[]> = {
  'components/ProjectCreatedSuccessPanel.tsx': ['label="Copy mushi init command"'],
  // The pattern that sets commands in the server's sentences as code.
  'components/security/CommandText.tsx': ['const COMMAND = '],
  'lib/cliSetupCommands.ts': ['/^(npx mushi-mushi|', "bin === 'npx mushi-mushi'"],
  'lib/configDocs.ts': ['paste into `mushi init`, `mushi connect`', 'Deep link opened by `npx mushi-mushi`'],
  'pages/CliAuthPage.tsx': ['Only approve if you just ran'],
  'pages/OnboardingPage.tsx': ['<code>npx mushi-mushi</code> goes on by itself'],
}

const RUN = /(?:npx (?:-y )?(?:mushi-mushi|@mushi-mushi\/cli(?:@[\w.]+)?)|\bmushi(?= [a-z]))((?: [a-z][\w-]*){0,2})/g

/** The commands `src` shows that take an address and do not get it. */
function without(path: string, source: string): string[] {
  const src = source.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/(^|\s)\/\/.*$/gm, '$1')
  const found: string[] = []
  for (const m of src.matchAll(RUN)) {
    const words = m[1].trim().split(' ')
    const wizard = m[0].startsWith('npx mushi-mushi') && (words[0] === '' || !COMMANDS.has(words[0]))
    if (!wizard && ![words[0], words.join(' ')].some((c) => TAKES_ENDPOINT.has(c))) continue
    const before = src.slice(0, m.index)
    if (/cliCommand\(\s*['"`]$/.test(before)) continue
    if (/^[^;]{0,120}--endpoint /.test(src.slice(m.index))) continue
    const near = src.slice(Math.max(0, m.index - 220), m.index + 120).replace(/\s+/g, ' ')
    if (NAMED_ONLY[path]?.some((words) => near.includes(words))) continue
    found.push(`${path}:${before.split('\n').length} ${m[0].trim()}`)
  }
  return found
}
/** First words of the CLI's commands, so "npx mushi-mushi in your app" reads as the wizard. */
const COMMANDS = new Set([...declared().keys()].map((c) => c.split(' ')[0]))

describe('terminal commands on your own server', () => {
  it('the list of commands that take --endpoint is the CLI’s own', () => {
    const own = [...declared()].filter(([, takes]) => takes).map(([name]) => name.replace(/^(\w+)Cmd /, '$1 '))
    expect(own.length).toBeGreaterThan(8)
    expect([...TAKES_ENDPOINT].sort()).toEqual(own.sort())
    // The setup wizard (`npx mushi-mushi`) reads its flags itself.
    expect(readFileSync(resolve(__dirname, '../../../../packages/cli/src/wizard-args.ts'), 'utf8')).toContain("a === '--endpoint'")
  })

  it('no page shows a command that takes --endpoint without it', () => {
    expect(Object.keys(CONSOLE).length).toBeGreaterThan(500)
    expect(Object.entries(CONSOLE).flatMap(([path, src]) => without(path, src))).toEqual([])
  })

  it('finds one that forgot it', () => {
    expect(without('x.tsx', '<code>mushi login</code>')).toEqual(['x.tsx:1 mushi login'])
    expect(without('x.tsx', "\nconst c = 'npx mushi-mushi'")).toEqual(['x.tsx:2 npx mushi-mushi'])
    expect(without('x.tsx', 'Run npx mushi-mushi in your app')).toHaveLength(1)
    expect(without('x.tsx', "'npx @mushi-mushi/cli@latest login'")).toHaveLength(1)
    expect(without('x.tsx', "'mushi worker install --lane a'")).toHaveLength(1)
    expect(without('x.tsx', "cliCommand('mushi login')")).toEqual([])
    expect(without('x.tsx', "'mushi doctor --no-ingest'")).toEqual([])
    expect(without('x.tsx', "'npx mushi-mushi security scan --push'")).toEqual([])
  })

  it('adds the address to a command that takes it, and leaves the others alone', () => {
    for (const c of [
      'npx mushi-mushi', 'npx mushi-mushi setup --ide cursor', 'npx mushi-mushi selfhost doctor', 'mushi login',
      'npx @mushi-mushi/cli@latest login', 'mushi worker install --lane my-app',
    ]) {
      expect(cliCommand(c)).toBe(`${c} --endpoint ${OWN}`)
      expect(cliCommand(c, SDK_DEFAULT_API_URL)).toBe(c)
    }
    // These have no --endpoint ("unknown option"): they use the server you signed in to.
    for (const c of ['mushi doctor', 'mushi upgrade', 'mushi work --daemon', 'npx mushi-mushi security scan --push', 'npx @mushi-mushi/cli@latest work']) {
      expect(cliCommand(c)).toBe(c)
    }
    expect(cliCommand(`mushi login --endpoint ${OWN}`)).toBe(`mushi login --endpoint ${OWN}`)
  })

  it('the built commands carry it once', () => {
    expect(buildMushiInitCommand('p1', 'mushi_k')).toBe(`mushi init --project-id p1 --api-key mushi_k --endpoint ${OWN}`)
    expect(buildMushiConnectCommand('p1', OWN).split('--endpoint')).toHaveLength(2)
    expect(CLAUDE_WORK_NEEDS.at(-1)!.command).toBe(`npx @mushi-mushi/cli@latest login --endpoint ${OWN}`)
    expect(runnerFix({ state: 'none', hostname: null, lastSeenAt: null } as never)!.command).toBe(`mushi worker install --endpoint ${OWN}`)
  })
})
