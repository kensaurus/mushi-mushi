/**
 * FILE: scripts/npm-soak.test.mjs
 * PURPOSE: The staged npm release guard (ADR 0062 amendment 2026-12-05): a stable version reaches
 *          `latest` only after a -next build of it soaked 48 h, and only package or changeset
 *          pushes publish a new -next build.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { SOAK_HOURS, nextBuilds, publishablePackages, soakOutcome, soakVerdict, touchesPublishable, waitPublished } from './npm-soak.mjs'

const H = 3_600_000
const NOW = Date.parse('2026-12-07T12:00:00.000Z')
const at = (hoursAgo) => new Date(NOW - hoursAgo * H).toISOString()

describe('soakVerdict', () => {
  it('the soak is 48 hours', () => assert.equal(SOAK_HOURS, 48))

  it('lets a stable version through once its newest -next build is 48 h old', () => {
    const time = { '0.46.0': at(200), '0.47.0-next.20261205100000': at(50) }
    assert.equal(soakVerdict('@mushi-mushi/cli', '0.47.0', time, NOW).ok, true)
  })

  it('stops a stable version whose newest -next build is younger than 48 h, with the hours left', () => {
    const time = { '0.47.0-next.20261204090000': at(60), '0.47.0-next.20261206120000': at(24) }
    const v = soakVerdict('@mushi-mushi/cli', '0.47.0', time, NOW)
    assert.equal(v.ok, false)
    assert.match(v.reason, /0\.47\.0-next\.20261206120000 is 24\.0 h old; the soak is 48 h \(24\.0 h left\)/)
  })

  it('stops a stable version that never ran as a -next build', () => {
    const v = soakVerdict('@mushi-mushi/web', '1.42.0', { '1.41.0': at(300) }, NOW)
    assert.equal(v.ok, false)
    assert.match(v.reason, /never ran as a -next build/)
  })

  it('a -next build of another version does not count', () => {
    const v = soakVerdict('@mushi-mushi/web', '1.42.0', { '1.42.1-next.20261201000000': at(100), '1.42.0-beta.1': at(100) }, NOW)
    assert.equal(v.ok, false)
  })

  it('has nothing to say about a version npm already has, or a prerelease', () => {
    assert.equal(soakVerdict('@mushi-mushi/web', '1.41.0', { '1.41.0': at(1) }, NOW).ok, true)
    assert.equal(soakVerdict('@mushi-mushi/web', '1.42.0-next.20261207110000', {}, NOW).ok, true)
  })

  it('stops a package npm has never seen', () => {
    assert.equal(soakVerdict('@mushi-mushi/new', '0.1.0', null, NOW).ok, false)
  })
})

describe('soakOutcome', () => {
  const young = soakVerdict('a', '1.0.0', { '1.0.0-next.20261206120000': at(24) }, NOW)
  const younger = soakVerdict('b', '1.0.0', { '1.0.0-next.20261207000000': at(12) }, NOW)
  const never = soakVerdict('c', '1.0.0', { '0.9.0': at(300) }, NOW)
  const unknown = soakVerdict('d', '1.0.0', null, NOW)

  it('is ready only when nothing is held', () => {
    assert.deepEqual(soakOutcome([], 'push'), { outcome: 'ready' })
    assert.deepEqual(soakOutcome([], 'workflow_dispatch'), { outcome: 'ready' })
  })

  it('waits on a push when time is the one thing missing, until the last package is ready', () => {
    assert.deepEqual(soakOutcome([young, younger], 'push'), { outcome: 'wait', readyAt: NOW + 36 * H })
  })

  it('refuses a version that never ran as -next, also beside one that only waits', () => {
    for (const held of [[never], [unknown], [young, never], [young, unknown]]) assert.equal(soakOutcome(held, 'push').outcome, 'refuse')
  })

  it('refuses a release somebody started by hand before the wait is over', () => {
    assert.equal(soakOutcome([young], 'workflow_dispatch').outcome, 'refuse')
    assert.equal(soakOutcome([young], undefined).outcome, 'refuse')
  })
})

describe('touchesPublishable', () => {
  const dirs = ['packages/cli', 'packages/web']
  it('a changeset or a file in a published package restarts the soak', () => {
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

describe('the soak publish is verified on npm', () => {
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
