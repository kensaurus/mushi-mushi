import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { holdsPins, stalePins, takes } from './lib/own-package-pins.mjs'
import { uxPin, withUxPin } from './sync-ux-pin.mjs'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

describe('the ux version the CLI runs', () => {
  it('is the minor it is released with, and a next build runs its own next build', () => {
    assert.equal(uxPin('0.8.2'), '@mushi-mushi/ux@^0.8.0')
    assert.equal(uxPin('1.4.1'), '@mushi-mushi/ux@^1.4.0')
    assert.equal(uxPin('0.8.0-next.20261225002645'), '@mushi-mushi/ux@0.8.0-next.20261225002645')
    assert.throws(() => uxPin('latest'), /not semver/)
  })
  it('is written into the one line of the real file', () => {
    const source = read('packages/cli/src/commands/ux.ts')
    assert.match(withUxPin(source, '@mushi-mushi/ux@^9.9.0'), /^export const UX_PACKAGE = '@mushi-mushi\/ux@\^9\.9\.0'$/m)
    assert.throws(() => withUxPin('no pin', 'x'), /found 0/)
  })
  it('follows the version in the version PR and in the next build', () => {
    const { scripts } = JSON.parse(read('package.json'))
    for (const name of ['version-packages', 'release:next']) {
      assert.match(scripts[name], /^changeset version[^&]*&&.*node scripts\/sync-ux-pin\.mjs/, name)
      if (scripts[name].includes('turbo run build')) assert.ok(scripts[name].indexOf('sync-ux-pin') < scripts[name].indexOf('turbo run build'), name)
    }
  })
})

describe('our own versions written as text', () => {
  it('reads a range as npm does', () => {
    for (const [spec, version, want] of [
      ['^0.7.0', '0.7.6', true], ['^0.7.0', '0.8.0', false], ['^0.39', '0.39.4', true], ['^0.39', '0.40.0', false],
      ['^1.35.0', '1.50.0', true], ['^1.35.0', '2.0.0', false], ['^1.35.0', '1.34.9', false],
      ['0.39.0', '0.39.0', true], ['0.39.0', '0.39.1', false], ['^0.8.0', '0.8.0-next.1', false], ['0.8.0-next.1', '0.8.0-next.1', true],
    ]) assert.equal(takes(spec, version), want, `${spec} ${version}`)
  })
  it('names an npx spec and a template range the release leaves behind', () => {
    const files = [
      { file: 'packages/cli/src/commands/ux.ts', text: "export const UX_PACKAGE = '@mushi-mushi/ux@^0.7.0'" },
      { file: 'packages/cli/templates/node/package.json', text: '{ "mushi-mushi": "^1.35.0" }' },
    ]
    assert.deepEqual(stalePins(files, { '@mushi-mushi/ux': '0.7.6', 'mushi-mushi': '1.50.0' }), [])
    assert.deepEqual(stalePins(files, { '@mushi-mushi/ux': '0.8.0', 'mushi-mushi': '2.0.0' }), [
      'packages/cli/src/commands/ux.ts: @mushi-mushi/ux@^0.7.0, but the release makes 0.8.0',
      'packages/cli/templates/node/package.json: mushi-mushi@^1.35.0, but the release makes 2.0.0',
    ])
  })
  it('reads what ships, not the tests', () => {
    for (const file of ['packages/cli/src/commands/ux.ts', 'packages/cli/templates/node/package.json', 'packages/cursor-plugin/mcp.json', 'packages/mcp/README.md']) assert.ok(holdsPins(file), file)
    for (const file of ['packages/cli/src/doctor.test.ts', 'packages/mcp/src/__tests__/clients.test.ts', 'packages/cli/CHANGELOG.md', 'scripts/x.mjs']) assert.ok(!holdsPins(file), file)
  })
})
