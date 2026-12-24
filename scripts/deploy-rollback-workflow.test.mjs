/**
 * FILE: scripts/deploy-rollback-workflow.test.mjs
 * PURPOSE: Pin the properties docs/runbooks/rollback-hosted.md relies on,
 *          which only a real deploy would otherwise exercise.
 *          - The edge deploy fails when /health is not 200 after its retries
 *            (it used to warn and pass, so a broken api looked green).
 *          - Both deploys take a `ref` input and check out that commit, so a
 *            rollback is one dispatch.
 *          - /health is stamped with the checked-out commit, not GITHUB_SHA.
 *          - The nightly full deploy can be held while a rollback stands.
 *          - A rollback deploys `api` first, in the order of the commit the
 *            run was started on (edge-fns-affected.test.mjs runs the step).
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')
const edge = read('.github/workflows/deploy-edge-functions.yml')
const admin = read('.github/workflows/deploy-admin.yml')
const runbook = read('docs/runbooks/rollback-hosted.md')

/** The body of one step, from its `- name:` line to the next step. */
function step(text, name) {
  const start = text.indexOf(`- name: ${name}`)
  assert.ok(start >= 0, `step "${name}" exists`)
  const next = text.indexOf('\n      - name:', start + 1)
  return text.slice(start, next < 0 ? undefined : next)
}

describe('edge deploy /health smoke', () => {
  const smoke = step(edge, 'Smoke test /health')

  it('fails the job when /health never answers 200', () => {
    assert.match(smoke, /exit 1/)
    assert.doesNotMatch(smoke, /::warning::/)
    assert.doesNotMatch(smoke, /exit 0\s*\n\s*fi/, 'a non-200 must not end in exit 0')
  })

  it('retries before failing (a cold start is not a failed deploy)', () => {
    assert.match(smoke, /for wait in \d+ \d+ \d+; do/)
    assert.match(smoke, /if \[ "\$HTTP" = "200" \]; then exit 0; fi/)
  })

  it('names the rollback runbook in the failure', () => {
    assert.match(smoke, /docs\/runbooks\/rollback-hosted\.md/)
  })
})

describe('rollback by dispatch', () => {
  for (const [name, text] of [
    ['deploy-edge-functions.yml', edge],
    ['deploy-admin.yml', admin],
  ]) {
    it(`${name} takes a ref input and checks out that commit`, () => {
      assert.match(text, /workflow_dispatch:\n\s+inputs:[\s\S]*?\n\s+ref:\n/)
      assert.match(step(text, 'Checkout'), /ref: \$\{\{ github\.event\.inputs\.ref \|\| github\.sha \}\}/)
    })
  }

  it('stamps /health with the checked-out commit', () => {
    assert.match(step(edge, 'Deploy each function'), /MUSHI_DEPLOY_SHA=\$\(git rev-parse HEAD\)/)
  })

  it('lets an operator hold the nightly full deploy during a rollback', () => {
    assert.match(edge, /if: \$\{\{ github\.event_name != 'schedule' \|\| vars\.EDGE_DEPLOY_HOLD != 'true' \}\}/)
  })

  it('gives the deploy step the ref, so a rollback is one command with api first', () => {
    const deploy = step(edge, 'Deploy each function')
    assert.match(deploy, /REF_INPUT: \$\{\{ github\.event\.inputs\.ref \}\}/)
    assert.match(deploy, /git worktree add --quiet --detach "\$RUNNER_TEMP\/newest" "\$GITHUB_SHA"/)
    assert.match(step(edge, 'Checkout'), /fetch-depth: 0/, 'the newer commit is there to read the order from')
    assert.match(runbook, /With `ref` set, the run deploys `api` first and `api-repo` last/)
  })

  it('the runbook names the inputs and the hold the workflows read', () => {
    assert.match(runbook, /-f ref=/)
    assert.match(runbook, /EDGE_DEPLOY_HOLD/)
  })
})
