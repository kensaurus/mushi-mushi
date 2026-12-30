// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs'
import { Command } from 'commander'
import { describe, expect, it, vi } from 'vitest'
import { COMMAND_GROUPS, dress, rootHelp, usageError, usageExitCode } from './cli-help.js'
import { webAddress } from './plain-errors.js'

const source = readFileSync(new URL('./cli.ts', import.meta.url), 'utf8')
const registered = [...source.matchAll(/^ {2}\.command\('([a-z-]+)/gm)].map((m) => m[1]!)
const listed = COMMAND_GROUPS.flatMap((g) => Object.keys(g.commands))

describe('the first page of help', () => {
  it('lists every command once, each with an example that starts with it', () => {
    expect(registered.length).toBeGreaterThan(10)
    expect([...listed].sort()).toEqual([...registered].sort())
    for (const g of COMMAND_GROUPS) for (const [name, c] of Object.entries(g.commands)) expect(c.example).toMatch(new RegExp(`^mushi-ux ${name}( |$)`))
  })

  it('uses only options the commands have', () => {
    for (const g of COMMAND_GROUPS) for (const c of Object.values(g.commands)) for (const [flag] of c.example.replace(/"[^"]*"/g, '').matchAll(/--[a-z-]+/g)) expect(source, c.example).toContain(`'${flag}`)
  })

  it('starts with the three commands most people need, as they type them', () => {
    const help = rootHelp('npx mushi-mushi ux')
    const start = help.slice(help.indexOf('Start here:'), help.indexOf('Repair screens'))
    expect(start.match(/npx mushi-mushi ux (ui|audit|login)/g)).toHaveLength(3)
    expect(help).not.toContain('mushi-ux')
  })
})

/** Runs a small program the way cli.ts does and returns what the person sees. */
async function type(...args: string[]): Promise<{ code: number | null; err: string }> {
  let code: number | null = null
  let err = ''
  const write = vi.spyOn(process.stderr, 'write').mockImplementation((s) => {
    err += String(s)
    return true
  })
  const program = new Command()
  program.command('audit').requiredOption('--url <url>', 'x', webAddress).option('--max-pages <n>', 'x').action(() => undefined)
  program.command('capture').requiredOption('--out <dir>', 'x').action(() => undefined)
  dress(program, 'mushi ux', (c) => {
    code ??= c
    throw new Error('exit')
  })
  try {
    await program.parseAsync(['node', 'x', ...args]).catch(() => undefined)
  } finally {
    write.mockRestore()
  }
  return { code, err }
}

describe('the help of one command', () => {
  it('ends with an example and shows defaults as a person writes them', () => {
    const program = new Command()
    program.command('audit').option('--path <path>', 'Start here', (v: string, p: string[]) => [...p, v], []).option('--max-pages <n>', 'Pages', '15')
    dress(program, 'mushi ux')
    let out = ''
    const audit = program.commands[0]!
    audit.configureOutput({ writeOut: (s) => (out += s) })
    audit.outputHelp()
    expect(out).toContain('Start here\n')
    expect(out).toContain('Pages (default: 15)')
    expect(out).toContain('Example:\n  mushi ux audit --url http://localhost:5173')
  })
})

describe('a mistyped command', () => {
  it('shows a command that works and ends with 2', async () => {
    const missing = await type('audit')
    expect(missing).toMatchObject({ code: 2 })
    expect(missing.err).toContain('Example: mushi ux audit --url http://localhost:5173')
    const typo = await type('audit', '--url', 'localhost:1', '--max-page', '3')
    expect(typo.err).toContain('Did you mean --max-pages?')
    expect(typo.err).toContain('mushi ux audit --help')
    expect((await type('audit', '--url', 'foo')).err).toContain('Use a web address like')
  })

  it('turns a bare address into the command that checks it, and still says "unknown command" for the worker', async () => {
    const bare = await type('http://localhost:3000')
    expect(bare.err).toContain('unknown command')
    expect(bare.err).toContain('mushi ux audit --url http://localhost:3000')
  })

  it('never ends capture with 2, which tells the worker the sign-in failed', async () => {
    expect(await type('capture')).toMatchObject({ code: 1 })
    expect(usageExitCode('upload')).toBe(2)
  })

  it('points at the whole list when the command itself is unknown', () => {
    expect(usageError("error: unknown command 'x'", 'x', 'mushi-ux')).toContain('mushi-ux --help')
  })
})
