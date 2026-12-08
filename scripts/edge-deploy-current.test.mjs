/**
 * FILE: scripts/edge-deploy-current.test.mjs
 * PURPOSE: A late edge deploy must not put older functions over a newer release (MB-124).
 *          - decide(): a push or plain dispatch deploys only while its commit is
 *            master's tip; the nightly run and a rollback with `ref` are left alone;
 *            an unreadable tip fails the job.
 *          - deploy-edge-functions.yml runs the guard before any deploy work and
 *            gates every deploy step, the deployment record and the Slack message on it.
 *          - A push diffs from the last run that really deployed, not from a run
 *            that skipped itself.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { decide } from './edge-deploy-current.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const edge = readFileSync(join(ROOT, '.github/workflows/deploy-edge-functions.yml'), 'utf8')

/** The body of one step, from its `- name:` line to the next step. */
function step(text, name) {
  const start = text.indexOf(`- name: ${name}`)
  assert.ok(start >= 0, `step "${name}" exists`)
  const next = text.indexOf('\n      - name:', start + 1)
  return text.slice(start, next < 0 ? undefined : next)
}

const OLD = 'a'.repeat(40)
const NEW = 'b'.repeat(40)

describe('decide', () => {
  it("deploys a push or dispatch whose commit is master's tip", () => {
    for (const event of ['push', 'workflow_dispatch']) {
      assert.equal(decide({ event, refInput: '', runSha: NEW, tip: NEW }).deploy, true, event)
    }
  })

  it('skips a push or dispatch that started after master moved on, and says why', () => {
    for (const event of ['push', 'workflow_dispatch']) {
      const d = decide({ event, refInput: '', runSha: OLD, tip: NEW })
      assert.equal(d.deploy, false, event)
      assert.equal(d.error, undefined)
      assert.match(d.why, /aaaaaaaaa.*bbbbbbbbb/)
      assert.match(d.why, /-f ref=<sha>/)
    }
  })

  it('leaves the nightly run alone: it takes master as it is', () => {
    assert.equal(decide({ event: 'schedule', refInput: '', runSha: OLD, tip: NEW }).deploy, true)
  })

  it('leaves a rollback dispatch with ref alone: it deploys an older commit on purpose', () => {
    assert.equal(decide({ event: 'workflow_dispatch', refInput: OLD, runSha: NEW, tip: NEW }).deploy, true)
  })

  it("fails rather than guesses when master's tip cannot be read", () => {
    const d = decide({ event: 'push', refInput: '', runSha: NEW, tip: '' })
    assert.equal(d.deploy, false)
    assert.match(d.error, /could not read master's tip/)
  })
})

describe('deploy-edge-functions.yml wiring', () => {
  const GATE = "steps.current.outputs.deploy == 'true'"

  it('runs the guard with the run event, the rollback ref and the run commit', () => {
    const guard = step(edge, 'Skip a stale run')
    assert.match(guard, /id: current/)
    assert.match(guard, /EVENT: \$\{\{ github\.event_name \}\}/)
    assert.match(guard, /REF_INPUT: \$\{\{ github\.event\.inputs\.ref \}\}/)
    assert.match(guard, /RUN_SHA: \$\{\{ github\.sha \}\}/)
    assert.match(guard, /run: node scripts\/edge-deploy-current\.mjs/)
    assert.doesNotMatch(guard, /\n\s+if:/, 'the guard itself always runs')
  })

  it('runs the guard after checkout and before any deploy work', () => {
    const at = (name) => edge.indexOf(`- name: ${name}`)
    assert.ok(at('Checkout') < at('Skip a stale run'))
    assert.ok(at('Skip a stale run') < at('TypeScript for upload compaction'))
  })

  it('gates every step that deploys or smoke-tests on the guard', () => {
    for (const name of [
      'TypeScript for upload compaction',
      'Pre-flight — Edge Function import boundaries',
      'Discover functions',
      'Deploy each function',
      'Smoke test /health',
      'Smoke test CORS preflight from the console origin',
    ]) {
      assert.ok(step(edge, name).includes(`if: \${{ ${GATE} }}`), name)
    }
  })

  it('records no deployment and announces nothing for a run that deployed nothing', () => {
    assert.ok(step(edge, 'Record the deploy for Mushi Mushi (GitHub deployment)').includes(GATE))
    assert.ok(step(edge, 'Tell Slack what shipped').includes(GATE))
  })

  it('diffs a push from the last run whose deploy step ran, not from a run that skipped itself', () => {
    const discover = step(edge, 'Discover functions')
    assert.match(discover, /select\(\.name == "Deploy each function" and \.conclusion == "success"\)/)
    assert.doesNotMatch(discover, /workflow_runs\[0\]\.head_sha/)
  })
})
