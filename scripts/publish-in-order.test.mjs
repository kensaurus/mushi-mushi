import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, describe, it } from 'node:test'
import { npmHasVersion, publishablePackages } from './npm-next.mjs'
import { leftPrivate, publishInOrder, rounds } from './publish-in-order.mjs'

const read = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'))
const names = (packages) => packages.map((p) => p.name)

describe('the order npm gets our packages in', () => {
  it('ux and mcp come before the CLI that starts them, and what installs the CLI comes after it', () => {
    const [first, cli, ...after] = rounds(publishablePackages().map((p) => ({ ...p, ...read(`${p.dir}/package.json`) })))
    for (const name of ['@mushi-mushi/ux', '@mushi-mushi/mcp', '@mushi-mushi/core']) assert.ok(names(first).includes(name), name)
    assert.deepEqual(names(cli), ['@mushi-mushi/cli'])
    for (const p of ['launcher', 'create-mushi-mushi'].map((dir) => read(`packages/${dir}/package.json`).name)) assert.ok(names(after.flat()).includes(p), p)
    // Every package the CLI's source starts by name and version is in the first round.
    const started = ['src/commands/ux.ts', 'src/version.ts'].flatMap((f) => [...readFileSync(new URL(`../packages/cli/${f}`, import.meta.url), 'utf8').matchAll(/'(@mushi-mushi\/[a-z-]+)@[\^~\d]/g)].map((m) => m[1]))
    assert.deepEqual([...new Set(started)].sort(), ['@mushi-mushi/mcp', '@mushi-mushi/ux'])
    for (const name of started) assert.ok(names(first).includes(name), name)
  })
  it('follows an install over several packages', () => {
    const p = (name, dependencies) => ({ name, dependencies })
    assert.deepEqual(names(rounds([p('c', { b: '1' }), p('b', { '@mushi-mushi/cli': '1' }), p('a', {}), p('@mushi-mushi/cli', { a: '1' })]).flat()), ['a', '@mushi-mushi/cli', 'b', 'c'])
    assert.throws(() => rounds([p('@mushi-mushi/cli', { b: '1' }), p('b', { '@mushi-mushi/cli': '1' })]), /install each other/)
  })
  it('counts a version as there only when npm also has its file', async () => {
    const npm = (listed, file) => async (url, o) => o?.method === 'HEAD' ? { ok: file } : { ok: listed, json: async () => ({ dist: { tarball: 'https://registry.npmjs.org/x.tgz' } }) }
    assert.deepEqual(await Promise.all([npm(true, true), npm(true, false), npm(false, true)].map((f) => npmHasVersion('x', '1.0.0', f))), [true, false, false])
  })
  it('is what the release scripts run', () => {
    const { scripts } = read('package.json')
    assert.match(scripts.release, /&& node scripts\/publish-in-order\.mjs$/)
    assert.match(scripts['release:next'], /&& node scripts\/publish-in-order\.mjs --tag next --no-git-tag$/)
  })
})

describe('publishing', () => {
  const root = mkdtempSync(join(tmpdir(), 'publish-in-order-'))
  after(() => rmSync(root, { recursive: true, force: true }))
  const packages = [{ name: '@mushi-mushi/ux', version: '1.0.0', dir: 'ux' }, { name: '@mushi-mushi/cli', version: '1.0.0', dir: 'cli' }]
  const text = (dir) => readFileSync(join(root, dir, 'package.json'), 'utf8')
  // Written as a person may have: the file has to come back exactly.
  const own = (p) => `{ "name": "${p.name}",   "version": "1.0.0" }`
  beforeEach(() => {
    for (const p of packages) {
      mkdirSync(join(root, p.dir), { recursive: true })
      writeFileSync(join(root, p.dir, 'package.json'), own(p))
    }
  })
  const run = async (over = {}) => {
    const log = []
    const publish = () => (log.push(packages.filter((p) => !JSON.parse(text(p.dir)).private).map((p) => p.dir).join()), 0)
    const code = await publishInOrder(packages, { root, publish, served: async (some) => (log.push(`waits for ${names(some)}`), []), log: (line) => log.push(line), ...over })
    for (const p of packages) assert.equal(text(p.dir), own(p))
    return { code, log }
  }

  it('publishes ux, waits until npm serves it, then publishes the CLI', async () => {
    assert.deepEqual(await run(), { code: 0, log: ['ux', 'waits for @mushi-mushi/ux', 'cli'] })
  })
  it('publishes no CLI after a failed first round, or while npm does not serve it', async () => {
    assert.deepEqual(await run({ publish: () => 3 }), { code: 3, log: [] })
    const { code, log } = await run({ served: async () => ['@mushi-mushi/ux@1.0.0'] })
    assert.deepEqual([code, log.length], [1, 2])
    assert.match(log[1], /^::error::npm does not serve @mushi-mushi\/ux@1\.0\.0 yet, so @mushi-mushi\/cli was not published/)
  })
  it('refuses to start after a run that was killed in the middle', () => {
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, stdio: 'pipe' })
    const file = (dir) => join(root, 'packages', dir, 'package.json')
    for (const dir of ['ux', 'cli', 'own']) mkdirSync(join(root, 'packages', dir), { recursive: true })
    const put = (dir, more) => writeFileSync(file(dir), JSON.stringify({ name: dir, version: '1.0.0', ...more }))
    put('ux'); put('cli'); put('own', { private: true })
    git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'x')
    assert.deepEqual(leftPrivate(root), [])
    // A package that is private anyway, and a changed version, are no trace of a killed run.
    put('own', { private: true, version: '1.0.1' }); put('ux', { version: '1.0.1' }); put('cli', { private: true })
    assert.deepEqual(leftPrivate(root), ['packages/cli/package.json'])
  })
  it('gives the files back when publishing throws', async () => {
    await assert.rejects(run({ publish: () => { throw new Error('killed') } }), /killed/)
    for (const p of packages) assert.equal(text(p.dir), own(p))
  })
})
