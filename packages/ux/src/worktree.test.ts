// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { agentEdits, checkRepo, commitFiles, detectInstallCommand, editsSince, markTree, printedAddress, repoRootOf, revertAll, startDevServer, statusPaths } from './worktree.js'

const roots: string[] = []
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true, maxRetries: 5 })))

function folder(): string {
  const root = mkdtempSync(join(tmpdir(), 'mushi-ux-wt-'))
  roots.push(root)
  return root
}

function repo(files: Record<string, string> = { 'page.html': '<h1>Hello</h1>\n' }) {
  const root = folder()
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  git('init', '-q', '-b', 'main')
  git('config', 'core.autocrlf', 'false')
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true })
    writeFileSync(join(root, name), text)
  }
  git('add', '-A')
  git('commit', '-q', '-m', 'init')
  return { root, git, write: (name: string, text: string) => writeFileSync(join(root, name), text), read: (name: string) => readFileSync(join(root, name), 'utf8') }
}

// These start git and node processes, which take seconds on a busy Windows computer.
const PROCESSES = { timeout: 20_000 }

describe('checkRepo: said before anything slow starts', PROCESSES, () => {
  it('says what to do in a repository without a commit, and outside of one', async () => {
    const empty = folder()
    execFileSync('git', ['init', '-q'], { cwd: empty })
    await expect(checkRepo(empty)).rejects.toThrow(/no commit yet.*git commit/)
    const ceiling = process.env.GIT_CEILING_DIRECTORIES
    process.env.GIT_CEILING_DIRECTORIES = tmpdir()
    try {
      await expect(repoRootOf(folder())).rejects.toThrow(/not in a git repository.*git init/)
    } finally {
      if (ceiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES
      else process.env.GIT_CEILING_DIRECTORIES = ceiling
    }
  })

  it('names an unknown start branch, and lists files the run will not see', async () => {
    const r = repo()
    await expect(checkRepo(r.root, 'origin/nope')).rejects.toThrow(/no branch or commit called origin\/nope/)
    expect(await checkRepo(r.root)).toEqual([])
    r.write('page.html', 'changed')
    r.write('ページ.html', 'new')
    expect((await checkRepo(r.root)).sort()).toEqual(['page.html', 'ページ.html'])
  })
})

describe('what counts as the agent’s edit', PROCESSES, () => {
  it('leaves out files the dev server wrote before the agent started, in the commit too', async () => {
    const r = repo()
    r.write('next-env.d.ts', 'generated')
    const mark = await markTree(r.root)
    expect(await agentEdits(r.root, mark)).toEqual([])
    r.write('page.html', '<h1>Better</h1>\n')
    const files = await agentEdits(r.root, mark)
    expect(files).toEqual(['page.html'])
    await commitFiles(r.root, files, 'fix(ux): better')
    expect(r.git('show', '--name-only', '--format=', 'HEAD').trim()).toBe('page.html')
    expect(r.read('next-env.d.ts')).toBe('generated')
  })

  it('counts a generated file the agent then changed', async () => {
    const r = repo()
    r.write('notes.txt', 'one')
    const mark = await markTree(r.root)
    r.write('notes.txt', 'two')
    expect(await editsSince(r.root, mark)).toEqual(['notes.txt'])
  })

  it('measures edits an agent committed by itself, and takes them back with the rest', async () => {
    const r = repo()
    const mark = await markTree(r.root)
    r.write('page.html', '<h1>Committed by the agent</h1>\n')
    r.git('commit', '-qam', 'agent commit')
    expect(await agentEdits(r.root, mark)).toEqual(['page.html'])
    expect(r.git('rev-parse', 'HEAD').trim()).toBe(mark.head)
    await revertAll(r.root, mark)
    expect(r.read('page.html')).toBe('<h1>Hello</h1>\n')
  })

  it('rolls back staged edits and new files, and keeps what was there before the agent', async () => {
    const r = repo({ 'app/[id]/page.html': 'old\n' })
    r.write('app/[id]/generated file.txt', 'server')
    const mark = await markTree(r.root)
    r.write('app/[id]/page.html', 'edited\n')
    r.write('app/[id]/new.html', 'new')
    r.git('add', '-A')
    await revertAll(r.root, mark)
    expect(r.read('app/[id]/page.html')).toBe('old\n')
    expect(existsSync(join(r.root, 'app/[id]/new.html'))).toBe(false)
  })

  it('keeps an untracked file whose name has pattern characters', async () => {
    const r = repo()
    r.write('[slug] gen!.txt', 'server')
    const mark = await markTree(r.root)
    r.write('other.txt', 'agent')
    await revertAll(r.root, mark)
    expect(r.read('[slug] gen!.txt')).toBe('server')
    expect(existsSync(join(r.root, 'other.txt'))).toBe(false)
  })

  it('reads renames and plain names from git status -z', () => {
    expect(statusPaths('R  new name.ts\0old name.ts\0 M a.ts\0?? ü.ts\0')).toEqual(['new name.ts', 'old name.ts', 'a.ts', 'ü.ts'])
  })
})

describe('detectInstallCommand', () => {
  it('installs an app that has dependencies but no lockfile, without making one', () => {
    const dir = folder()
    expect(detectInstallCommand(dir)).toBeNull()
    writeFileSync(join(dir, 'package.json'), '{ "scripts": {} }')
    expect(detectInstallCommand(dir)).toBeNull()
    writeFileSync(join(dir, 'package.json'), '{ "devDependencies": { "vite": "^7" } }')
    expect(detectInstallCommand(dir)).toContain('npm install --no-package-lock')
  })
})

describe('startDevServer', PROCESSES, () => {
  const server = (body: string) => {
    const dir = folder()
    writeFileSync(join(dir, 's.mjs'), `import { createServer } from 'node:http'\n${body}`)
    return dir
  }

  it('gives up on a server that takes the request and never answers, and says so', async () => {
    const dir = server(`createServer(() => {}).listen(Number(process.env.PORT), '127.0.0.1')`)
    await expect(startDevServer(dir, 'node s.mjs', { timeoutMs: 1500 })).rejects.toThrow(/took the request for .* but never answered it/)
  })

  const own = (type: string) => server(`const s = createServer((q, r) => { r.setHeader('content-type', '${type}'); r.end('x') }).listen(0, '127.0.0.1', () => console.log('  Local:   http://localhost:' + s.address().port + '/'))`)

  it('follows a server that ignores the port to the page it prints', async () => {
    const said: string[] = []
    const s = await startDevServer(own('text/html'), 'node s.mjs', { timeoutMs: 20_000, otherPortAfterMs: 0, onLine: (l) => said.push(l) })
    s.stop()
    expect(said.join('\n')).toContain(`answers on ${s.url}`)
  })

  it('does not take an API that prints its address for the app, and says how to pass the port', async () => {
    await expect(startDevServer(own('application/json'), 'node s.mjs', { timeoutMs: 1500, otherPortAfterMs: 0 })).rejects.toThrow(/did not answer on[\s\S]*has no \{port\}/)
  })

  it('ends at once when the run is stopped', async () => {
    const dir = server(`setInterval(() => {}, 1000)`)
    const stop = new AbortController()
    const starting = startDevServer(dir, 'node s.mjs', { timeoutMs: 60_000, signal: stop.signal })
    stop.abort()
    await expect(starting).rejects.toThrow('Stopped.')
  })

  it('notices a server that ended after it answered, and says why', async () => {
    const dir = server(`createServer((q, r) => { r.end('ok'); setTimeout(() => { console.error('Error: edit broke me'); process.exit(1) }, 100) }).listen(Number(process.env.PORT), '127.0.0.1')`)
    const s = await startDevServer(dir, 'node s.mjs', { timeoutMs: 20_000 })
    await expect.poll(() => s.alive(), { timeout: 4000 }).toBe(false)
    expect(s.tail()).toContain('edit broke me')
  })
})

describe('printedAddress', () => {
  it('finds the address a dev server printed on a port of its own', () => {
    expect(printedAddress(['  \u001b[32m➜\u001b[39m  \u001b[1mLocal\u001b[22m:   \u001b[36mhttp://localhost:\u001b[1m5173\u001b[22m/\u001b[39m'], 4100)).toBe('http://localhost:5173')
    expect(printedAddress(['ready on http://localhost:4100'], 4100)).toBeNull()
    expect(printedAddress(['listening on http://0.0.0.0:3000'], 4100)).toBe('http://localhost:3000')
    expect(printedAddress(['docs: https://vite.dev:443/guide'], 4100)).toBeNull()
  })
})
