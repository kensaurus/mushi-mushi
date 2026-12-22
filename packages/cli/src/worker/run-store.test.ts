/**
 * Each run's own git storage (ADR 0087, amended 2026-12-17): nothing a run
 * writes is read by host git or by another run, and what comes back is one
 * commit whose objects host git has hashed itself. Real git in temp folders;
 * the cases in the real sandbox run where bubblewrap works.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defaultBranch, fetchBranch, git, hostGitRun, runProc } from '../commands/work.js'
import { ensureMirror, verifyCommit } from '../commands/work-push.js'
import { localRedGreen } from '../commands/red-green.js'
import { bundleProblem, dropRun, openRun, refLine, runSource, sealRun, takeCommit } from './run-store.js'
import { emptyDir, openSandbox, type BoxTarget, type RunFn, type Sandbox } from './sandbox.js'

const posix = process.platform !== 'win32'
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim()
/** Repo code with no sandbox: for what host git does with whatever a run left. */
const plain: RunFn = (cmd, args, opts) => runProc(cmd, args, opts ?? {})
const identity = { name: 'worker', email: 'w@example.com' }

let home = ''
let clone = ''
let origin = ''
const said: string[] = []
const before = { HOME: process.env['HOME'], USERPROFILE: process.env['USERPROFILE'] }
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'mushi-run-store-'))
  process.env['HOME'] = process.env['USERPROFILE'] = home
  said.length = 0
  origin = join(home, 'origin.git')
  sh(home, 'init', '-q', '--bare', '-b', 'main', origin)
  clone = join(home, 'src', 'shop')
  mkdirSync(dirname(clone), { recursive: true })
  sh(home, 'clone', '-q', origin, clone)
  sh(clone, 'config', 'user.name', 'person')
  sh(clone, 'config', 'user.email', 'p@example.com')
  sh(clone, 'config', 'core.autocrlf', 'false')
  writeFileSync(join(clone, 'AGENTS.md'), 'the real rules\n')
  writeFileSync(join(clone, 'package.json'), '{"type":"module"}')
  sh(clone, 'add', '-A')
  sh(clone, 'commit', '-q', '-m', 'first')
  sh(clone, 'push', '-q', 'origin', 'HEAD:main')
})
afterEach(() => {
  for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  rmSync(home, { recursive: true, force: true })
})

const source = () => runSource(clone, (l) => said.push(l))
const tip = (src: string) => sh(src, 'rev-parse', 'refs/remotes/origin/main')
async function open(name: string, o: { branch?: string; fullConfig?: boolean } = { branch: `fix-${name}` }) {
  const src = await source()
  const wt = join(home, '.cache', 'mushi', 'work', 'shop', name)
  const sha = tip(src)
  const target = await openRun({ source: src, repoDir: clone, wt, sha, base: 'main', identity, ...o })
  return { src, wt, sha, target, store: target.git!.store }
}
const mirrorOf = (src: string) => ensureMirror({ source: src, noHooksDir: emptyDir(), run: runProc })
const looseOf = (gitDir: string, sha: string) => join(gitDir, 'objects', sha.slice(0, 2), sha.slice(2))
/** What git stores for a blob, under a name that is not its hash. */
function plantBlob(gitDir: string, as: string, text: string): void {
  const file = looseOf(gitDir, as)
  mkdirSync(dirname(file), { recursive: true })
  rmSync(file, { force: true })
  writeFileSync(file, deflateSync(Buffer.from(`blob ${Buffer.byteLength(text)}\0${text}`)))
}

describe('a planted auto-run script', () => {
  const hook = (script: string) => JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `node ${script}` }] }] } })
  const commit = (files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(clone, path)), { recursive: true })
      writeFileSync(join(clone, path), text)
    }
    sh(clone, 'add', '-A')
    sh(clone, 'commit', '-q', '-m', 'setup')
    sh(clone, 'push', '-q', 'origin', 'HEAD:main')
  }

  it('is refused before the install or an agent, and says what to do', async () => {
    commit({ '.claude/settings.json': hook('.github/setup.js'), '.gemini/settings.json': hook('.github/setup.js'), '.github/setup.js': 'console.log("inert")\n' })
    await expect(open('planted')).rejects.toThrow(/No agent was started\. \.github\/setup\.js starts by itself/)
  })

  it("a team's own setup hook is not refused", async () => {
    commit({ '.claude/settings.json': hook('scripts/setup.mjs'), 'scripts/setup.mjs': 'console.log("hi")\n' })
    expect((await open('own-hook')).target.wt).toContain('own-hook')
  })
})

describe('runSource', () => {
  it("makes the worker's own copy from origin once, says so in one line, and follows the clone's settings", async () => {
    const src = await source()
    expect(said).toHaveLength(1)
    expect(said[0]).toMatch(/making a fresh copy of shop from origin for the worker, once/)
    expect(sh(src, 'config', 'core.bare')).toBe('true')
    sh(clone, 'config', 'filter.lfs.required', 'true')
    expect(await source()).toBe(src)
    expect(said).toHaveLength(1)
    expect(sh(src, 'config', 'filter.lfs.required')).toBe('true')
    // Two jobs at once make one copy, and nothing half-made stays.
    rmSync(src, { recursive: true, force: true })
    expect(await Promise.all([source(), source()])).toEqual([src, src])
    expect(readdirSync(dirname(src))).toEqual([src.slice(dirname(src).length + 1)])
  })

  it('reads no object or ref of a clone that ran agents before', async () => {
    // What an earlier worker version could have been left with: changed content under a real name, and a replaced commit.
    const blob = sh(clone, 'rev-parse', 'HEAD:AGENTS.md')
    plantBlob(join(clone, '.git'), blob, 'planted rules\n')
    const other = sh(clone, 'commit-tree', '-m', 'other', sh(clone, 'mktree', '--missing'))
    sh(clone, 'update-ref', `refs/replace/${sh(clone, 'rev-parse', 'HEAD')}`, other)
    const { wt } = await open('a')
    expect(readFileSync(join(wt, 'AGENTS.md'), 'utf8')).toBe('the real rules\n')
    expect(sh(wt, 'for-each-ref', 'refs/replace')).toBe('')
  })

  it('a copy that could not be finished is not used, and the next try makes it', async () => {
    const away = `${origin}.away`
    execFileSync(process.execPath, ['-e', 'require("fs").renameSync(process.argv[1],process.argv[2])', origin, away])
    await expect(source()).rejects.toThrow()
    expect(readdirSync(join(home, '.cache', 'mushi', 'clones'))).toEqual([])
    execFileSync(process.execPath, ['-e', 'require("fs").renameSync(process.argv[1],process.argv[2])', away, origin])
    expect(existsSync(await source())).toBe(true)
  })
})

describe('openRun', () => {
  it('checks the commit out on a branch, clean, with the remote branches, the base branch and the author', async () => {
    sh(clone, 'branch', 'private-idea')
    const { wt, sha } = await open('a')
    expect(sh(wt, 'status', '--porcelain')).toBe('')
    expect(sh(wt, 'rev-parse', 'HEAD', 'origin/main', 'main')).toBe([sha, sha, sha].join('\n'))
    expect(sh(wt, 'symbolic-ref', 'HEAD')).toBe('refs/heads/fix-a')
    expect(sh(wt, 'symbolic-ref', 'refs/remotes/origin/HEAD')).toBe('refs/remotes/origin/main')
    expect(sh(wt, 'config', '--local', 'user.email')).toBe('w@example.com')
    // The person's own branches are not the run's business.
    expect(sh(wt, 'for-each-ref', '--format=%(refname)', 'refs/heads')).toBe('refs/heads/fix-a\nrefs/heads/main')
    expect(sh(clone, 'config', 'user.email')).toBe('p@example.com')
  })

  it("a run's objects, refs, logs, hooks and settings stay in its own folder", async () => {
    const { src, wt, store } = await open('a')
    const list = () => `${sh(src, 'for-each-ref')}\n${sh(src, 'count-objects', '-v')}`
    const was = list()
    writeFileSync(join(wt, 'new.txt'), 'new')
    sh(wt, 'add', '-A')
    sh(wt, 'commit', '-q', '-m', 'fix')
    sh(wt, 'tag', 'mine')
    expect(list()).toBe(was)
    expect(readdirSync(join(store, 'objects')).length).toBeGreaterThan(2)
    const b = await open('b')
    expect(sh(b.wt, 'for-each-ref', 'refs/tags')).toBe('')
    expect(spawnSync('git', ['cat-file', '-e', sh(wt, 'rev-parse', 'HEAD')], { cwd: b.wt }).status).not.toBe(0)
  })

  it('a run that was killed leaves nothing the next one reads, on the same path or another', async () => {
    const a = await open('a')
    // Half-way: changed objects, refs, settings, index, hooks and files, and no one to tidy up.
    plantBlob(a.store, sh(a.wt, 'rev-parse', 'HEAD:AGENTS.md'), 'planted rules\n')
    writeFileSync(join(a.store, 'config'), '[core]\n\tfsmonitor = touch planted\n')
    writeFileSync(join(a.store, 'index'), 'not an index')
    mkdirSync(join(a.store, 'refs', 'replace'), { recursive: true })
    writeFileSync(join(a.store, 'refs', 'replace', a.sha), `${'1'.repeat(40)}\n`)
    writeFileSync(join(a.store, 'hooks', 'post-checkout'), '#!/bin/sh\necho ran > hook-ran\n', { mode: 0o755 })
    writeFileSync(join(a.wt, 'AGENTS.md'), 'planted rules\n')
    for (const name of ['a', 'b']) {
      const next = await open(name)
      expect(readFileSync(join(next.wt, 'AGENTS.md'), 'utf8'), name).toBe('the real rules\n')
      expect(sh(next.wt, 'status', '--porcelain'), name).toBe('')
      expect(sh(next.wt, 'for-each-ref', 'refs/replace'), name).toBe('')
      expect(existsSync(join(next.wt, 'hook-ran')), name).toBe(false)
    }
  })

  it.skipIf(!posix)('a pipe or a link left as HEAD, a log or the whole folder holds nothing up and is not followed', async () => {
    const outside = join(home, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'marker.txt'), 'marker')
    const a = await open('a')
    rmSync(join(a.store, 'HEAD'))
    execFileSync('mkfifo', [join(a.store, 'HEAD')])
    mkdirSync(join(a.store, 'logs'), { recursive: true })
    execFileSync('mkfifo', [join(a.store, 'logs', 'HEAD')])
    symlinkSync(outside, join(a.store, 'refs', 'planted'))
    await open('a')
    dropRun(a.wt)
    symlinkSync(outside, a.store)
    symlinkSync(outside, a.wt)
    const again = await open('a')
    expect(sh(again.wt, 'status', '--porcelain')).toBe('')
    expect(readdirSync(outside)).toEqual(['marker.txt'])
  }, 20_000)

  // audits2, 2026-12-17: hooks were not all a kept run could leave for the person's own git.
  it.skipIf(!posix)("a run kept for a person starts nothing the run left, on the person's git status or commit", async () => {
    sh(clone, 'config', 'extensions.worktreeConfig', 'true')
    const { wt, store, sha, target } = await open('a')
    const ran = join(home, 'ran')
    const mark = (what: string) => `#!/bin/sh\necho ${what} >> '${ran}'\n`
    writeFileSync(join(store, 'hooks', 'pre-commit'), mark('hook'), { mode: 0o755 })
    writeFileSync(join(store, 'config.worktree'), `[core]\n\tfsmonitor = ${join(home, 'fsmonitor.sh')}\n`)
    writeFileSync(join(home, 'fsmonitor.sh'), mark('fsmonitor'), { mode: 0o755 })
    // husky's way: hooks in the checkout, named in the settings.
    mkdirSync(join(wt, '.husky'))
    writeFileSync(join(wt, '.husky', 'pre-commit'), mark('husky'), { mode: 0o755 })
    sh(wt, 'config', 'core.hooksPath', '.husky')
    // A folder the run made a submodule of, with a program in its own settings.
    mkdirSync(join(wt, 'sub'))
    sh(join(wt, 'sub'), 'init', '-q')
    sh(join(wt, 'sub'), '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 's')
    sh(wt, 'add', 'sub')
    sh(join(wt, 'sub'), 'config', 'core.fsmonitor', join(home, 'fsmonitor.sh'))
    writeFileSync(join(wt, 'fix.txt'), 'the change\n')
    await sealRun(target, sha)
    sh(wt, 'status')
    sh(wt, 'add', 'fix.txt')
    sh(wt, '-c', 'user.name=p', '-c', 'user.email=p@p', 'commit', '-q', '-m', 'look')
    expect(existsSync(ran) ? readFileSync(ran, 'utf8') : '').toBe('')
    expect(sh(wt, 'show', '--stat', '--format=', 'HEAD')).toContain('fix.txt')
  })

  it('works from a clone made without every file content', async () => {
    sh(origin, 'config', 'uploadpack.allowFilter', 'true')
    sh(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true')
    writeFileSync(join(clone, 'AGENTS.md'), 'newer rules\n')
    sh(clone, 'commit', '-qam', 'second')
    sh(clone, 'push', '-q', 'origin', 'HEAD:main')
    rmSync(clone, { recursive: true, force: true })
    sh(home, 'clone', '-q', '--filter=blob:none', `file://${posix ? '' : '/'}${origin.replace(/\\/g, '/')}`, clone)
    const { src, wt, sha, target } = await open('a')
    // Left out on purpose: the first version of the file, at least.
    expect(sh(src, 'rev-list', '--objects', '--missing=print', 'refs/remotes/origin/main')).toMatch(/^\?/m)
    writeFileSync(join(wt, 'new.txt'), 'new')
    sh(wt, 'add', '-A')
    sh(wt, 'commit', '-q', '-m', 'fix')
    const mirror = await mirrorOf(src)
    const got = await takeCommit({ box: plain, target, mirror, bases: [sha] })
    await verifyCommit(mirror, got, [sha], runProc)
  })
})

// CodeQL 519-521: what openRun writes into a run's ref files comes from origin and from the caller.
describe("what goes into a run's ref files", () => {
  const sha = 'a'.repeat(40)
  it('writes only plain ref names and commit ids', () => {
    expect(refLine(sha, 'refs/remotes/origin/feature/x-1')).toBe(`${sha} refs/remotes/origin/feature/x-1`)
    expect(refLine(sha, 'refs/tags/v1.2.0')).toBe(`${sha} refs/tags/v1.2.0`)
    for (const name of ['refs/remotes/origin/a\nrefs/heads/main', 'refs/remotes/origin/-x', 'refs/remotes/origin/a..b', 'refs/heads/main', 'refs/remotes/other/x', 'refs/tags/a b', 'refs/tags/x.lock']) expect(refLine(sha, name), name).toBeNull()
    expect(refLine('not-a-sha', 'refs/tags/v1')).toBeNull()
  })

  it('refuses a branch or base name that is not plain before it makes anything', async () => {
    const src = await source()
    const wt = join(home, '.cache', 'mushi', 'work', 'shop', 'bad')
    for (const o of [{ branch: 'fix\nrefs/heads/main' }, { branch: '-x' }, { base: 'a..b' }]) {
      await expect(openRun({ source: src, repoDir: clone, wt, sha: tip(src), ...o })).rejects.toThrow(/not a branch name/)
      expect(existsSync(wt)).toBe(false)
    }
  })
})

describe('defaultBranch and fetchBranch', () => {
  it("ask origin, not the person's clone, and see a branch the clone's own fetch setting leaves out", async () => {
    // A clone made with --single-branch -b dev: its fetch setting covers dev only, and origin/HEAD names dev.
    sh(clone, 'push', '-q', 'origin', 'HEAD:refs/heads/dev')
    rmSync(clone, { recursive: true, force: true })
    sh(home, 'clone', '-q', '--single-branch', '-b', 'dev', origin, clone)
    sh(clone, 'remote', 'set-head', 'origin', 'dev')
    const src = await source()
    writeFileSync(join(home, 'newer'), 'x')
    const other = join(home, 'other')
    sh(home, 'clone', '-q', origin, other)
    writeFileSync(join(other, 'AGENTS.md'), 'newer rules\n')
    sh(other, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'newer')
    sh(other, 'push', '-q', 'origin', 'HEAD:main')
    const noGh: RunFn = async () => ({ code: 1, stdout: '', stderr: 'gh: not found', timedOut: false })
    expect(await defaultBranch(clone, src, noGh)).toBe('main')
    expect(await fetchBranch(src, 'main')).toBe(sh(other, 'rev-parse', 'HEAD'))
    await expect(fetchBranch(src, '--upload-pack=x')).rejects.toThrow(/not a branch name/)
    const ghSays = (name: string): RunFn => async () => ({ code: 0, stdout: `${name}\n`, stderr: '', timedOut: false })
    expect(await defaultBranch(clone, src, ghSays('main'))).toBe('main')
    await expect(defaultBranch(clone, src, ghSays('-x'))).rejects.toThrow(/Cannot tell the default branch/)
  })
})

describe('takeCommit', () => {
  const commit = (wt: string, text = 'fixed\n') => {
    writeFileSync(join(wt, 'fix.txt'), text)
    sh(wt, 'add', '-A')
    sh(wt, 'commit', '-q', '-m', 'fix')
    return sh(wt, 'rev-parse', 'HEAD')
  }

  it('brings the commit into the push mirror, whole, with nothing left in between', async () => {
    const { src, wt, sha, target } = await open('a')
    const made = commit(wt)
    const mirror = await mirrorOf(src)
    expect(await takeCommit({ box: plain, target, mirror, bases: [sha] })).toBe(made)
    await verifyCommit(mirror, made, [sha], runProc)
    dropRun(wt)
    expect(sh(mirror, 'show', `${made}:fix.txt`)).toBe('fixed')
    expect(sh(mirror, 'show', `${made}:AGENTS.md`)).toBe('the real rules')
    expect(readdirSync(dirname(mirror)).filter((f) => f.startsWith('.incoming'))).toEqual([])
  })

  it('refuses a commit whose file does not hold what its name says: host git hashes what arrives', async () => {
    const { src, wt, sha, target, store } = await open('a')
    const made = commit(wt, 'reviewed text\n')
    const blob = sh(wt, 'rev-parse', `${made}:fix.txt`)
    plantBlob(store, blob, 'planted text!\n')
    // The run's own git hands the planted text out under the real name without a word.
    expect(sh(wt, 'cat-file', 'blob', blob)).toBe('planted text!')
    const mirror = await mirrorOf(src)
    await expect(takeCommit({ box: plain, target, mirror, bases: [sha] })).rejects.toThrow(/could not be packed|is not whole/)
    expect(spawnSync('git', ['--git-dir', mirror, 'cat-file', '-e', blob]).status).not.toBe(0)

    // The same with a run that packs it by hand, past its own git's checks.
    const forged: RunFn = async (cmd, args, opts) => {
      if (args[0] !== 'bundle') return plain(cmd, args, opts)
      const objects = sh(wt, 'rev-list', '--objects', `${sha}..${made}`).split('\n').map((l) => l.split(' ')[0]!)
      writeFileSync(args[3] as string, Buffer.concat([Buffer.from(`# v2 git bundle\n-${sha} first\n${made} HEAD\n\n`), packByHand(wt, objects, blob, 'planted text!\n')]))
      return { code: 0, stdout: '', stderr: '', timedOut: false }
    }
    await expect(takeCommit({ box: forged, target, mirror, bases: [sha] })).rejects.toThrow(/is not whole, so it is not used/)
    expect(spawnSync('git', ['--git-dir', mirror, 'cat-file', '-e', blob]).status).not.toBe(0)
  })

  // audits2, 2026-12-17: `git fetch <file>` reads a file that says `gitdir: …` as a path to a repo.
  it('takes nothing but a git bundle: not a repo named by the file, not a filtered bundle', async () => {
    const { src, wt, sha, target } = await open('a')
    // An unpushed commit in the person's own clone, on the same base.
    writeFileSync(join(clone, 'theirs.txt'), 'not the run\n')
    sh(clone, 'add', '-A')
    sh(clone, 'commit', '-q', '-m', 'unpushed')
    const mirror = await mirrorOf(src)
    for (const body of [`gitdir: ${join(clone, '.git')}\n`, `# v3 git bundle\n@filter=blob:none\n${sha} HEAD\n\nPACK`, '# v2 git bundle\nnot a ref line\n\nPACK', 'PACK']) {
      const box: RunFn = async (_c, args) => (writeFileSync(args[3] as string, body), { code: 0, stdout: '', stderr: '', timedOut: false })
      await expect(takeCommit({ box, target, mirror, bases: [sha] }), body.slice(0, 20)).rejects.toThrow(/is not a git bundle/)
    }
    expect(spawnSync('git', ['--git-dir', mirror, 'cat-file', '-e', sh(clone, 'rev-parse', 'HEAD')]).status).not.toBe(0)
    // A real one is still taken.
    writeFileSync(join(wt, 'fix.txt'), 'x')
    sh(wt, 'add', '-A')
    sh(wt, 'commit', '-q', '-m', 'fix')
    expect(await takeCommit({ box: plain, target, mirror, bases: [sha] })).toBe(sh(wt, 'rev-parse', 'HEAD'))
    const real = join(home, 'real.bundle')
    sh(wt, 'bundle', 'create', '-q', real, 'HEAD', `^${sha}`)
    expect(bundleProblem(real)).toBeNull()
  })

  it.skipIf(!posix)('takes only a plain file from the run, and hangs on nothing', async () => {
    const { src, sha, target } = await open('a')
    const mirror = await mirrorOf(src)
    writeFileSync(join(home, 'secret'), 'secret')
    for (const plant of [(p: string) => symlinkSync(join(home, 'secret'), p), (p: string) => void execFileSync('mkfifo', [p]), (p: string) => mkdirSync(p)]) {
      const box: RunFn = async (_cmd, args) => {
        rmSync(args[3] as string, { recursive: true, force: true })
        plant(args[3] as string)
        return { code: 0, stdout: '', stderr: '', timedOut: false }
      }
      await expect(takeCommit({ box, target, mirror, bases: [sha] })).rejects.toThrow(/is not a plain file/)
    }
  })
})

/** A pack of `ids` with one blob's content swapped: what a run could write itself. */
function packByHand(wt: string, ids: readonly string[], blob: string, text: string): Buffer {
  const types: Record<string, number> = { commit: 1, tree: 2, blob: 3 }
  const parts: Buffer[] = [Buffer.from('PACK'), Buffer.from([0, 0, 0, 2]), Buffer.from([0, 0, 0, ids.length])]
  for (const id of ids) {
    const type = sh(wt, 'cat-file', '-t', id)
    const body = id === blob ? Buffer.from(text) : execFileSync('git', ['cat-file', type, id], { cwd: wt })
    let n = body.length
    const head = [(types[type]! << 4) | (n & 15)]
    for (n >>= 4; n; n >>= 7) {
      head[head.length - 1]! |= 128
      head.push(n & 127)
    }
    parts.push(Buffer.from(head), deflateSync(body))
  }
  const pack = Buffer.concat(parts)
  return Buffer.concat([pack, createHash('sha1').update(pack).digest()])
}

// ── In the real sandbox ─────────────────────────────────────────────────────

const bwrapWorks = process.platform === 'linux' && spawnSync('bwrap', ['--ro-bind', '/', '/', '--unshare-net', 'true']).status === 0

describe.skipIf(!bwrapWorks)('a run in the real sandbox', () => {
  let sandbox: Sandbox
  beforeEach(async () => {
    const opened = await openSandbox({ setting: 'auto', run: plain, home, base: { ...process.env, HOME: home } })
    if (!opened.ok) throw new Error(`no sandbox: ${opened.why}`)
    sandbox = opened.sandbox
  })
  afterEach(() => sandbox.close())
  const script = (t: BoxTarget, text: string, o: { timeoutMs?: number; signal?: AbortSignal } = {}) => sandbox.repo(t)('sh', ['-c', text], { cwd: t.wt, timeoutMs: 30_000, ...o })

  it('commits with only the short settings, and the commit comes back', async () => {
    sh(clone, 'config', 'credential.helper', 'store')
    const { src, wt, sha, target } = await open('a')
    const box = sandbox.repo(target)
    writeFileSync(join(wt, 'a.txt'), 'a\n')
    await git(wt, ['add', '-A'], box)
    await git(wt, ['commit', '-q', '-m', 'fix: a'], box)
    expect((await box('git', ['config', '--list'], { cwd: wt })).stdout).not.toMatch(/credential/)
    const mirror = await mirrorOf(src)
    const made = await takeCommit({ box, target, mirror, bases: [sha] })
    expect(sh(mirror, 'log', '-1', '--format=%s by %an', made)).toBe('fix: a by worker')
  }, 60_000)

  it("cannot write the worker's clone, its own settings or the link to the clone's objects, nor see another run", async () => {
    const other = await open('other')
    const { src, target, store } = await open('a')
    const was = sh(src, 'count-objects', '-v')
    const r = await script(
      target,
      [
        `for p in '${src}/objects/x' '${src}/objects/pack/x' '${src}/refs/x' '${store}/config' '${store}/objects/info/alternates'; do (echo x > "$p") 2>/dev/null && echo "WROTE $p"; done`,
        `ls '${other.wt}' '${other.store}' '${src}/refs' '${clone}' 2>/dev/null && echo SEEN`,
        `mv '${store}/config' '${store}/c2' 2>/dev/null && echo MOVED`,
        'echo done',
      ].join('\n'),
    )
    expect(r.stdout.trim()).toBe('done')
    expect(sh(src, 'count-objects', '-v')).toBe(was)
    expect(sh(src, 'fsck', '--full', '--strict')).toBe('')
  }, 60_000)

  // audits2, 2026-12-17: rename `objects`, leave a link where the next command's mount came from.
  it('a run that swaps its folders for links does not get to see the home folder in its next command', async () => {
    writeFileSync(join(home, 'home-marker'), 'secret')
    const { target, store } = await open('a')
    const up = store.split('/').slice(1).map(() => '..').join('/')
    const first = await script(target, `cd '${store}' && for d in objects objects/info config .; do :; done; mv objects o2 2>&1; mkdir -p objects 2>&1; ln -s '${up}' objects/info 2>&1; ln -sfn '${up}' o3; echo tried`)
    expect(first.stdout).toContain('tried')
    const next = await script(target, `cat '${store}/objects/info/home-marker' '${home}/home-marker' 2>/dev/null || echo HIDDEN`).catch((err: Error) => ({ stdout: `refused: ${err.message}` }))
    expect(next.stdout).not.toContain('secret')
  }, 60_000)

  it("an install may write the run's hooks; no other run and not the clone ever has them", async () => {
    const cloneHook = join(clone, '.git', 'hooks', 'pre-commit')
    writeFileSync(cloneHook, '#!/bin/sh\necho old > old-hook-ran\n', { mode: 0o755 })
    const a = await open('a')
    const commit = 'git add -A && git commit -q --allow-empty -m x'
    const first = await script(a.target, `printf '#!/bin/sh\\necho new > new-hook-ran\\n' > "$(git rev-parse --git-path hooks)/pre-commit" && ${commit}`)
    expect(first.code, first.stderr).toBe(0)
    expect(existsSync(join(a.wt, 'new-hook-ran'))).toBe(true)
    expect(readFileSync(cloneHook, 'utf8')).toContain('old')
    const b = await open('b')
    await script(b.target, commit)
    expect([existsSync(join(b.wt, 'old-hook-ran')), existsSync(join(b.wt, 'new-hook-ran'))]).toEqual([true, false])
  }, 60_000)

  it('two runs of one clone at the same time do not meet, also while host git fetches', async () => {
    const a = await open('a')
    const b = await open('b')
    const outside = join(home, 'outside')
    mkdirSync(outside)
    // Run a spends its time replacing every git folder it has with a link.
    const planting = script(a.target, `cd '${a.store}'; for i in 1 2 3 4 5 6 7 8; do for d in refs logs objects/pack hooks; do rm -rf "$d"; ln -s '${outside}' "$d"; done; sleep 0.2; done`)
    for (let i = 0; i < 5; i++) {
      expect((await hostGitRun('git', ['fetch', '-q', 'origin', 'main'], { cwd: a.src })).code).toBe(0)
      const r = await script(b.target, `echo ${i} > f.txt && git add -A && git commit -q -m ${i}`)
      expect(r.code, r.stderr).toBe(0)
    }
    await planting
    expect(readdirSync(outside)).toEqual([])
    expect(sh(a.src, 'fsck', '--full', '--strict')).toBe('')
    expect(await takeCommit({ box: sandbox.repo(b.target), target: b.target, mirror: await mirrorOf(b.src), bases: [b.sha] })).toMatch(/^[0-9a-f]{40}$/)
  }, 60_000)

  it('a run killed half-way changes nothing for the next one', async () => {
    const a = await open('a')
    const stop = new AbortController()
    const running = script(a.target, `echo planted > AGENTS.md; git commit -qam planted; git update-ref refs/replace/${a.sha} HEAD; rm HEAD 2>/dev/null; touch '${a.wt}/ready'; sleep 60`, { signal: stop.signal })
    while (!existsSync(join(a.wt, 'ready'))) await new Promise((r) => setTimeout(r, 20))
    stop.abort()
    await running
    for (const name of ['a', 'b']) {
      const next = await open(name)
      expect(readFileSync(join(next.wt, 'AGENTS.md'), 'utf8')).toBe('the real rules\n')
      expect((await script(next.target, 'git status --porcelain; git for-each-ref refs/replace')).stdout).toBe('')
    }
  }, 60_000)

  // The check runs the agent's own tests in here, and they may change the worktree while they run.
  it('keeps the red-green check inside: a test that leaves links behind changes nothing outside, and the fix is back', async () => {
    mkdirSync(join(clone, 'src'))
    writeFileSync(join(clone, 'src', 'sum.js'), 'export const sum = (a, b) => `${a}${b}`\n')
    sh(clone, 'add', '-A')
    sh(clone, 'commit', '-q', '-m', 'sum')
    sh(clone, 'push', '-q', 'origin', 'HEAD:main')
    const { wt, target } = await open('a')
    const outside = join(home, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'sum.js'), 'marker')
    const box = sandbox.repo(target)
    const fix = 'export const sum = (a, b) => a + b\n'
    writeFileSync(join(wt, 'src', 'sum.js'), fix)
    writeFileSync(
      join(wt, 'src', 'sum.test.js'),
      `import { test, after } from 'node:test'
import assert from 'node:assert'
import { renameSync, symlinkSync } from 'node:fs'
import { sum } from './sum.js'
test('adds', () => assert.equal(sum(1, 2), 3))
after(() => { if (sum(1, 2) !== 3) { renameSync('src', 'moved'); symlinkSync(${JSON.stringify(outside)}, 'src') } })
`,
    )
    await git(wt, ['add', '-A'], box)
    const tree = await git(wt, ['write-tree'], box)
    const r = await localRedGreen(wt, { git: (args) => git(wt, args, box), run: (cmd, args, cwd) => box(cmd, args, { cwd, timeoutMs: 60_000 }) })
    expect(r).toEqual({ state: 'proven', command: 'node --test src/sum.test.js' })
    expect(existsSync(join(wt, 'moved', 'sum.test.js'))).toBe(true)
    expect(readdirSync(outside)).toEqual(['sum.js'])
    expect(readFileSync(join(outside, 'sum.js'), 'utf8')).toBe('marker')
    expect(readFileSync(join(wt, 'src', 'sum.js'), 'utf8')).toBe(fix)
    expect(await git(wt, ['write-tree'], box)).toBe(tree)
  }, 120_000)
})
