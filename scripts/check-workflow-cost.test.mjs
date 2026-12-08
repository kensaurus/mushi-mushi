import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import { checkWorkflow, firesPerDay, isMacRunner, largerRunnerProblem, moreThanDaily } from './check-workflow-cost.mjs'

describe('moreThanDaily', () => {
  it('passes crons that fire once a day, however they are spelled', () => {
    for (const cron of ['57 3 * * *', '0 */24 * * *', '0 0-0 * * *', '30 9 * * 1', '0 0 1 * *']) {
      assert.equal(moreThanDaily(cron), false, cron)
    }
  })

  it('flags crons that fire more than once a day', () => {
    for (const cron of ['* 3 * * *', '0 */12 * * *', '0 1,13 * * *', '0 9-17 * * *', '*/30 4 * * *']) {
      assert.equal(moreThanDaily(cron), true, cron)
    }
  })

  it('counts firings per day and treats an unparseable field as many', () => {
    assert.equal(firesPerDay('0 */6 * * *'), 4)
    assert.equal(firesPerDay('15,45 8 * * *'), 2)
    assert.equal(firesPerDay('0 H * * *'), Infinity)
  })
})

describe('macOS runners', () => {
  // `xcode-27` is a macOS image (the iOS job since ADR 0018); the label has no "macos" in it.
  it('knows the Xcode image labels are macOS, and Linux labels are not', () => {
    for (const label of ['macos-26', 'macos-latest', 'xcode-27', 'xcode-27-arm64', "${{ inputs.mac || 'xcode-27' }}"]) {
      assert.equal(isMacRunner(label), true, label)
    }
    for (const label of ['ubuntu-latest', 'kensaurus-local', '${{ vars.LINUX_RUNNER }}', 'self-hosted', '']) {
      assert.equal(isMacRunner(label), false, label)
    }
  })

  const workflow = (job) => ({ on: { push: { branches: ['main'] } }, concurrency: { group: 'g' }, jobs: { ios: { 'timeout-minutes': 60, ...job } } })

  it('still wants an if: gate on a push-triggered job when the label is xcode-27', () => {
    const findings = checkWorkflow('build.yml', workflow({ 'runs-on': 'xcode-27' }))
    assert.deepEqual(findings.map((f) => `${f.rule}:${f.job}`), ['macos:ios'])
    assert.deepEqual(checkWorkflow('build.yml', workflow({ 'runs-on': 'xcode-27', if: "${{ inputs.platform == 'ios' }}" })), [])
  })

  it('does not ask a macOS image to move to vars.LINUX_RUNNER', () => {
    const rules = checkWorkflow('build.yml', workflow({ 'runs-on': 'xcode-27', if: 'true' })).map((f) => f.rule)
    assert.ok(!rules.includes('hosted'))
  })
})

describe('public repository ("public": true)', () => {
  const workflow = (job) => ({ on: { pull_request: {} }, concurrency: { group: 'g' }, jobs: { build: { 'timeout-minutes': 30, ...job } } })
  const rules = (job, publicRepo) => checkWorkflow('ci.yml', workflow(job), { publicRepo }).map((f) => `${f.rule}:${f.job}`)

  it('lets standard hosted runners through, macOS on every PR included: they bill nothing on a public repository', () => {
    for (const label of ['ubuntu-latest', 'ubuntu-24.04', 'ubuntu-24.04-arm', 'ubuntu-slim', 'windows-latest', 'windows-11-arm', 'macos-26', 'macos-15-intel']) {
      assert.deepEqual(rules({ 'runs-on': label }, true), [], label)
    }
  })

  it('still flags larger runners, runner groups, label lists and expressions, which bill even on a public repository', () => {
    for (const runsOn of [
      'ubuntu-latest-4-cores',
      'ubuntu-24.04-xlarge',
      'macos-26-xlarge',
      'macos-latest-large',
      'linux-arm64-8core',
      'ubuntu-24.04-arm-large',
      'self-hosted',
      '${{ vars.LINUX_RUNNER || \'ubuntu-latest\' }}',
      { group: 'big-runners' },
      ['self-hosted', 'linux'],
    ]) {
      assert.deepEqual(rules({ 'runs-on': runsOn }, true), ['larger:build'], JSON.stringify(runsOn))
    }
    assert.match(largerRunnerProblem({ 'runs-on': 'macos-26-xlarge' }), /larger runners bill even on a public repository/)
  })

  it('keeps every other rule on a public repository', () => {
    const findings = checkWorkflow('ci.yml', { on: { push: {} }, jobs: { build: { 'runs-on': 'ubuntu-latest' } } }, { publicRepo: true })
    assert.deepEqual(findings.map((f) => f.rule).sort(), ['concurrency', 'timeout'])
  })

  it('applies the billing rules, not the larger-runner rule, when the repository is not public', () => {
    assert.deepEqual(rules({ 'runs-on': 'ubuntu-latest' }, false), ['hosted:build'])
    assert.deepEqual(rules({ 'runs-on': 'macos-26' }, false), ['macos:build'])
  })
})

describe('"public": true fails closed', () => {
  // A copied config must never switch the billing rules off in a repository GitHub does not call public.
  it('exits 2 when GitHub does not confirm the repository is public', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'ci-cost-'))
    try {
      const config = join(tmp, 'ci-cost.json')
      writeFileSync(config, JSON.stringify({ public: true, allow: [] }))
      const script = fileURLToPath(new URL('./check-workflow-cost.mjs', import.meta.url))
      const r = spawnSync(process.execPath, [script, '--dir', '.github/workflows', '--config', config], {
        encoding: 'utf8',
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        // A repository that does not exist: GitHub answers 404 (or nothing, offline). Either way: not public.
        env: { ...process.env, GITHUB_REPOSITORY: 'kensaurus/no-such-repo-ci-cost-check', GITHUB_TOKEN: '' },
      })
      assert.equal(r.status, 2, r.stdout + r.stderr)
      assert.match(r.stderr, /Failing closed/)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})
