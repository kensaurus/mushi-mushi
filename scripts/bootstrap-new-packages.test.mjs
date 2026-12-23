// The first publish of a package: a run that did nothing must never look like a success,
// and a package that is only staged must not pass for one that is on npm.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'bootstrap-new-packages.mjs')
const temp = mkdtempSync(join(tmpdir(), 'mushi-first-publish-'))
after(() => rmSync(temp, { recursive: true, force: true }))

const calls = join(temp, 'calls.log')
const bin = join(temp, 'bin')
mkdirSync(bin)
mkdirSync(join(temp, 'packages/fresh'), { recursive: true })
writeFileSync(join(temp, 'packages/fresh/package.json'), JSON.stringify({ name: '@mushi-mushi/fresh', version: '0.1.0' }))

// Stand-ins for npm and pnpm: they note the call and never reach the network.
writeFileSync(join(bin, 'fake.cjs'), `
const fs = require('fs')
const [tool, ...args] = process.argv.slice(2)
fs.appendFileSync(process.env.CALLS, [tool, ...args].join(' ') + '\\n')
if (tool === 'pnpm') fs.writeFileSync(require('path').join(args[args.indexOf('--pack-destination') + 1], 'fresh-0.1.0.tgz'), '')
if (args[0] === '--version') console.log(process.env.NPM_VERSION)
if (args[0] === 'whoami' && process.env.LOGGED_OUT) process.exit(1)
if (args[0] === 'stage') process.exit(fs.existsSync(args[2]) && !process.env.REFUSED ? 0 : 1)
`)
for (const tool of ['npm', 'pnpm']) {
  writeFileSync(join(bin, `${tool}.cmd`), `@node "%~dp0fake.cjs" ${tool} %*\r\n`)
  writeFileSync(join(bin, tool), `#!/bin/sh\nexec node "$(dirname "$0")/fake.cjs" ${tool} "$@"\n`)
  chmodSync(join(bin, tool), 0o755)
}

/** npm's answer for the one package in the workspace. */
const NEW = [404, {}]
const STAGED = [200, { versions: { '0.0.0-stage': {} } }]
const LIVE = [200, { versions: { '0.0.0-stage': {}, '0.1.0': {} } }]
const DOWN = [503, {}]

function run([status, body], args, extra = {}) {
  const answer = `globalThis.fetch=async()=>Response.json(${JSON.stringify(body)},{status:${status}});globalThis.setTimeout=(f)=>setImmediate(f)`
  const env = { ...process.env, CALLS: calls, NPM_VERSION: '11.15.0', ...extra }
  const path = Object.keys(env).find((k) => k.toUpperCase() === 'PATH')
  env[path] = bin + delimiter + env[path]
  writeFileSync(calls, '')
  const r = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(answer)}`, SCRIPT, ...args], {
    cwd: temp,
    env,
    encoding: 'utf8',
  })
  return { code: r.status, out: r.stdout + r.stderr, calls: readFileSync(calls, 'utf8') }
}

describe('--check, the guard in release.yml', () => {
  it('passes when npm has a real version', () => {
    assert.equal(run(LIVE, ['--check']).code, 0)
  })

  it('fails for a package npm has never seen', () => {
    const r = run(NEW, ['--check'])
    assert.equal(r.code, 1)
    assert.match(r.out, /@mushi-mushi\/fresh is not on npm yet/)
  })

  it('fails while the first version still waits for approval', () => {
    assert.equal(run(STAGED, ['--check']).code, 1)
  })

  it('does not block a release when npm gives no clear answer', () => {
    assert.equal(run(DOWN, ['--check']).code, 0)
  })
})

describe('--stage, run by a person', () => {
  it('packs with pnpm and stages the tarball, without provenance', () => {
    const r = run(NEW, ['--stage'])
    assert.equal(r.code, 0, r.out)
    assert.match(r.calls, /^pnpm pack --pack-destination /m)
    assert.match(r.calls, /^npm stage publish \.\/fresh-0\.1\.0\.tgz --access public --provenance=false/m)
    assert.doesNotMatch(r.calls, /^p?npm publish/m)
    assert.match(r.out, /not public until you approve/)
  })

  it('can stage again after a rejected try left the placeholder behind', () => {
    assert.equal(run(STAGED, ['--stage']).code, 0)
  })

  for (const [why, answer, extra] of [
    ['there is no new package', LIVE, {}],
    ['npm gives no clear answer', DOWN, {}],
    ['npm is too old', NEW, { NPM_VERSION: '11.14.9' }],
    ['nobody is logged in', NEW, { LOGGED_OUT: '1' }],
    ['npm refuses the package', NEW, { REFUSED: '1' }],
  ]) {
    it(`fails when ${why}`, () => {
      const r = run(answer, ['--stage'], extra)
      assert.equal(r.code, 1, r.out)
      assert.match(r.out, /Nothing was staged/)
      if (!extra.REFUSED) assert.doesNotMatch(r.calls, /stage publish/)
    })
  }
})

it('does nothing without a mode', () => {
  const r = run(NEW, [])
  assert.equal(r.code, 1)
  assert.equal(r.calls, '')
})
