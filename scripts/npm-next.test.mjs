/**
 * FILE: scripts/npm-next.test.mjs
 * PURPOSE: The previews on npm's `next` dist-tag: only package or changeset pushes publish one,
 *          and it counts as published once npm serves it.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { nextBuilds, publishablePackages, touchesPublishable, unreleased, waitPublished } from './npm-next.mjs'

describe('touchesPublishable', () => {
  const dirs = ['packages/cli', 'packages/web']
  it('a changeset or a file in a published package publishes a preview', () => {
    assert.equal(touchesPublishable(['.changeset/quiet-cats.md'], dirs), true)
    assert.equal(touchesPublishable(['packages/cli/src/index.ts'], dirs), true)
  })
  it('docs, the console and the hosted server do not', () => {
    assert.equal(touchesPublishable(['apps/docs/content/index.mdx', 'packages/server/supabase/functions/api/index.ts', '.changeset/config.json'], dirs), false)
    assert.equal(touchesPublishable(['packages/cli-extra/x.ts'], dirs), false)
  })
  it("a package's own README does not: docs-stats rewrites every package README when a migration lands", () => {
    assert.equal(touchesPublishable(['packages/cli/README.md', 'packages/web/README.md', 'README.md'], dirs), false)
    // Only the package's root README: other docs inside a package still ship and still count.
    assert.equal(touchesPublishable(['packages/cli/docs/README.md'], dirs), true)
    assert.equal(touchesPublishable(['packages/cli/README.md', 'packages/cli/src/index.ts'], dirs), true)
  })
})

describe('publishablePackages', () => {
  it('lists the published packages and leaves out the hosted server and the console', () => {
    const names = publishablePackages().map((p) => p.name)
    assert.ok(names.includes('@mushi-mushi/cli'))
    assert.ok(names.includes('@mushi-mushi/web'))
    assert.ok(!names.includes('@mushi-mushi/server'))
    assert.ok(!names.includes('@mushi-mushi/admin'))
  })
})

describe('a finished version that is not on npm yet', () => {
  it('holds the preview back: --tag next would upload it too, and it would never be latest', async () => {
    const packages = [{ name: 'web', version: '1.50.2' }, { name: 'cli', version: '0.55.2' }, { name: 'mcp', version: '0.42.2-next.20261230023235' }]
    assert.deepEqual(await unreleased(packages, async (name) => name === 'cli'), ['web@1.50.2'])
    assert.deepEqual(await unreleased(packages, async (name) => name !== 'mcp'), [])
  })
})

describe('a preview is verified on npm', () => {
  const pkgs = [
    { name: '@mushi-mushi/cli', version: '0.46.1-next.20261205120013' },
    { name: '@mushi-mushi/node', version: '1.3.8' },
    { name: '@mushi-mushi/web', version: '1.42.0-next.20261205120013' },
  ]
  const noSleep = { delayMs: 0, sleep: async () => {} }

  it('checks only the packages the snapshot gave a -next version', () => {
    assert.deepEqual(nextBuilds(pkgs).map((p) => p.name), ['@mushi-mushi/cli', '@mushi-mushi/web'])
  })

  it('waits through registry lag until every build is served', async () => {
    let calls = 0
    const exists = async (name) => { calls++; return name === '@mushi-mushi/cli' || calls > 4 }
    assert.deepEqual(await waitPublished(nextBuilds(pkgs), exists, { tries: 5, ...noSleep }), [])
  })

  it('names the builds npm never served, so the step fails', async () => {
    const exists = async (name) => name === '@mushi-mushi/cli'
    assert.deepEqual(await waitPublished(nextBuilds(pkgs), exists, { tries: 3, ...noSleep }), ['@mushi-mushi/web@1.42.0-next.20261205120013'])
  })
})
