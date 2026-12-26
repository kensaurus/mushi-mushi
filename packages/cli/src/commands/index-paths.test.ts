/** `mushi index <path>`: which path each uploaded file is stored under. */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as CliShared from '../cli-shared.js'
import { indexedPath } from '../lib/repo-prefix.js'

const sent = vi.hoisted(() => [] as string[])
const answer = vi.hoisted(() => ({ current: (_path: string): object => ({ chunks: 1 }) }))
const former = vi.hoisted(() => ({}) as Record<string, string | undefined>)
vi.mock('../cli-shared.js', async (original) => ({
  ...(await original<typeof CliShared>()),
  requireConfig: () => ({ projectId: 'p1', apiKey: 'k', endpoint: 'http://127.0.0.1:1' }),
  apiCall: async (_path: string, _config: unknown, init: { body: string }) => {
    const body = JSON.parse(init.body) as { filePath: string; formerPath?: string }
    sent.push(body.filePath)
    former[body.filePath] = body.formerPath
    return { ok: true, data: answer.current(body.filePath) }
  },
}))
const { registerDiagnosticsCommands } = await import('./diagnostics.js')

const before = process.cwd()
let dir: string
let notes: string

/** Runs `mushi index <path>` in `cwd`; the stored paths, sorted. */
async function index(cwd: string, path: string): Promise<string[]> {
  process.chdir(cwd)
  const program = new Command().exitOverride()
  registerDiagnosticsCommands(program)
  await program.parseAsync(['index', path], { from: 'user' })
  return [...sent].sort()
}

beforeEach(() => {
  sent.length = 0
  notes = ''
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'mushi-index-')))
  mkdirSync(join(dir, 'src', 'lib'), { recursive: true })
  for (const f of ['tool.ts', 'src/app.ts', 'src/lib/a.ts']) writeFileSync(join(dir, f), 'export const a = 1\n')
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  vi.spyOn(console, 'log').mockReturnValue(undefined)
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => {
    notes += String(s)
    return true
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  process.chdir(before)
  rmSync(dir, { recursive: true, force: true })
})

describe('the last line says what the diagnosis reads', () => {
  let out: string
  beforeEach(() => {
    out = ''
    const keep = (s: unknown) => { out += `${String(s)}\n`; return true }
    vi.spyOn(process.stdout, 'write').mockImplementation(keep as never)
    vi.spyOn(console, 'log').mockImplementation(keep as never)
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
  })
  afterEach(() => {
    answer.current = () => ({ chunks: 1 })
  })

  it.each([
    ['upload', '3 files are indexed. The next diagnosis reads them.'],
    ['off', 'Indexing is switched off for this app'],
  ])('%s', async (state, line) => {
    answer.current = () => ({ chunks: 2, index: state })
    await index(dir, '.')
    expect(out).toContain(line)
    expect(out.includes('The next diagnosis reads')).toBe(state === 'upload')
    expect(process.exit).not.toHaveBeenCalled()
  })

  it('promises nothing for a server that does not say it', async () => {
    await index(dir, '.')
    expect(out).toContain('Indexed 3 files')
    expect(out).not.toContain('diagnosis')
  })

  it('counts a file of which nothing was stored as failed, and names the reason', async () => {
    answer.current = (path) => (path === 'tool.ts' ? { chunks: 0, chunk_errors: ['tool.ts#whole: OPENAI_API_KEY not set'] } : { chunks: 1, index: 'upload' })
    await index(dir, '.')
    expect(notes).toContain('FAIL  tool.ts: tool.ts#whole: OPENAI_API_KEY not set')
    expect(out).toContain('Indexed 2 files')
    expect(out).toContain('1 failed')
    expect(process.exit).toHaveBeenCalledWith(1)
  })

  it('counts a file of which only some parts were stored as failed', async () => {
    answer.current = () => ({ chunks: 3, index: 'upload', chunk_errors: ['quota reached'] })
    await index(dir, '.')
    expect(notes).toContain('FAIL  tool.ts: quota reached')
    expect(process.exit).toHaveBeenCalledWith(1)
  })

  it('says how many files were taken and how many not, when the index is full', async () => {
    answer.current = (path) => (path === 'tool.ts' ? { chunks: 1, index: 'upload' } : { chunks: 0, skipped: 'file_limit', chunk_errors: ['Not taken: the index of this app is full.'] })
    await index(dir, '.')
    expect(out).toContain('1 of 3 files were taken, 2 were not. The index of this app is full.')
    expect(out).toContain('1 file is indexed.')
    expect(notes).not.toContain('FAIL')
    expect(process.exit).not.toHaveBeenCalled()
  })
})

describe('in a git repo', () => {
  beforeEach(() => {
    execFileSync('git', ['init', '-q'], { cwd: dir })
  })

  it('./src keeps its folder in the path', async () => {
    expect(await index(dir, './src')).toEqual(['src/app.ts', 'src/lib/a.ts'])
    expect(notes).toBe('')
  })

  it('names the path an older version stored, unless the repo has a file there', async () => {
    writeFileSync(join(dir, 'app.ts'), 'export const b = 2\n')
    await index(dir, './src')
    expect(former).toMatchObject({ 'src/app.ts': undefined, 'src/lib/a.ts': 'lib/a.ts' })
    await index(join(dir, 'src'), './lib')
    expect(former['src/lib/a.ts']).toBe('a.ts')
    symlinkSync(join(dir, 'src'), join(dir, 'lib'), 'junction')
    await index(dir, './lib')
    expect(former['src/app.ts']).toBeUndefined()
    await index(dir, '.')
    expect(former['tool.ts']).toBeUndefined()
  })

  it('. at the top stores the paths of the repo', async () => {
    expect(await index(dir, '.')).toEqual(['src/app.ts', 'src/lib/a.ts', 'tool.ts'])
  })

  it('a subfolder as the working directory gives the same paths', async () => {
    expect(await index(join(dir, 'src'), '.')).toEqual(['src/app.ts', 'src/lib/a.ts'])
    sent.length = 0
    expect(await index(join(dir, 'src'), './lib')).toEqual(['src/lib/a.ts'])
    sent.length = 0
    expect(await index(join(dir, 'src', 'lib'), '../..')).toEqual(['src/app.ts', 'src/lib/a.ts', 'tool.ts'])
  })

  it('skips build folders by their whole name only', async () => {
    for (const f of ['src/buildPlan.ts', 'src/distance/km.ts', 'src/qa-coverage/list.ts', 'packages/x/dist/a.js', 'build/b.js', 'node_modules/m/i.js', 'src/coverage/c.js']) {
      mkdirSync(join(dir, f, '..'), { recursive: true })
      writeFileSync(join(dir, f), 'export const a = 1\n')
    }
    expect(await index(dir, '.')).toEqual(['src/app.ts', 'src/buildPlan.ts', 'src/distance/km.ts', 'src/lib/a.ts', 'src/qa-coverage/list.ts', 'tool.ts'])
  })

  it('reads a build folder that the command names, but not the ones inside it', async () => {
    for (const f of ['packages/x/dist/a.js', 'packages/x/dist/sub/b.js', 'packages/x/dist/node_modules/m/i.js']) {
      mkdirSync(join(dir, f, '..'), { recursive: true })
      writeFileSync(join(dir, f), 'export const a = 1\n')
    }
    expect(await index(dir, './packages/x/dist')).toEqual(['packages/x/dist/a.js', 'packages/x/dist/sub/b.js'])
    sent.length = 0
    expect(await index(dir, './packages/x/dist/sub')).toEqual(['packages/x/dist/sub/b.js'])
  })

  it('a link to the folder gives the paths of the repo', async () => {
    symlinkSync(join(dir, 'src'), join(dir, 'link'), 'junction')
    expect(await index(dir, './link')).toEqual(['src/app.ts', 'src/lib/a.ts'])
  })

  it("a git hook's own variables do not change the paths", async () => {
    vi.stubEnv('GIT_DIR', '.git')
    vi.stubEnv('GIT_WORK_TREE', '.')
    expect(await index(dir, './src')).toEqual(['src/app.ts', 'src/lib/a.ts'])
  })

  it.runIf(process.platform === 'win32')('a Windows path, in any case', async () => {
    expect(await index(dir, '.\\SRC\\lib')).toEqual(['src/lib/a.ts'])
  })
})

it('outside a git repo the paths start at the folder, and a note says so', async () => {
  vi.stubEnv('GIT_CEILING_DIRECTORIES', join(dir, '..'))
  expect(await index(dir, './src')).toEqual(['app.ts', 'lib/a.ts'])
  expect(notes).toContain('no git repo found')
})

it('the folders above the checkout do not count', async () => {
  const checkout = join(dir, 'builds', 'build', 'dist', 'app')
  mkdirSync(join(checkout, 'src'), { recursive: true })
  writeFileSync(join(checkout, 'src', 'a.ts'), 'export const a = 1\n')
  execFileSync('git', ['init', '-q'], { cwd: checkout })
  expect(await index(checkout, './src')).toEqual(['src/a.ts'])
})

it('Windows separators become slashes', () => {
  expect(indexedPath('packages/web/', 'lib\\a.ts')).toBe('packages/web/lib/a.ts')
  expect(indexedPath('', 'a.ts')).toBe('a.ts')
  expect(indexedPath(null, 'lib\\a.ts')).toBe('lib/a.ts')
})
