import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { checkRepo, jobProblems, publisherJobs } from './check-publish-jobs.mjs'

const SHA = '0123456789abcdef0123456789abcdef01234567'
const checkout = { uses: `actions/checkout@${SHA}` }
const safeJob = (steps = []) => ({ 'cache-mode': 'none', steps: [checkout, ...steps] })

describe('this repository', () => {
  const { publishers, problems } = checkRepo()

  it('finds every job that can publish', () => {
    // A rename or a new detection gap must not turn the next test green.
    for (const known of [
      'publish-mcp-registry.yml#publish',
      'publish-vscode-extension.yml#publish',
      'release.yml#release',
      'release.yml#mcp-registry',
      'release.yml#catalog-sync',
    ]) {
      assert.ok(publishers.includes(known), `${known} not found in ${publishers.join(', ')}`)
    }
  })

  it('lets no cache and no movable action into them', () => {
    assert.deepEqual(problems, [])
  })
})

describe('which jobs can publish', () => {
  const oidc = { permissions: { 'id-token': 'write' } }

  it('follows package.json scripts, in `run` and in action inputs', () => {
    const scripts = { release: 'pnpm build && pnpm ship', ship: 'changeset publish', build: 'tsc' }
    const viaRun = { jobs: { a: { ...oidc, steps: [{ run: 'pnpm run release' }] } } }
    const viaInput = { jobs: { a: { ...oidc, steps: [{ uses: 'x/y@v1', with: { publish: 'pnpm release' } }] } } }
    assert.deepEqual(publisherJobs(viaRun, scripts), ['a'])
    assert.deepEqual(publisherJobs(viaInput, scripts), ['a'])
    assert.deepEqual(publisherJobs(viaRun, { release: 'tsc && node scripts/publish-in-order.mjs' }), ['a'])
  })

  it('counts every OIDC job of a workflow that publishes, and no other job', () => {
    const jobs = { ship: { ...oidc, steps: [{ run: 'npm publish' }] }, notify: { ...oidc, steps: [] }, test: { steps: [] } }
    assert.deepEqual(publisherJobs({ jobs }), ['ship', 'notify'])
  })

  it('reads workflow-level permissions, which a job can override', () => {
    const steps = [{ run: 'npm stage publish' }]
    const jobs = { a: { steps }, b: { permissions: { contents: 'read' }, steps } }
    assert.deepEqual(publisherJobs({ permissions: { 'id-token': 'write' }, jobs }), ['a'])
    assert.deepEqual(publisherJobs({ permissions: 'write-all', jobs }), ['a'])
  })

  it('counts a job that can read an npm or extension marketplace token', () => {
    const step = (value) => ({ steps: [{ run: 'node ship.mjs', env: { T: value } }] })
    const jobs = {
      a: step('${{ secrets.NPM_TOKEN }}'),
      b: step("${{ secrets['NPM_TOKEN'] }}"),
      c: step('${{ toJSON(secrets) }}'),
      d: step('${{ secrets.OTHER }}'),
      e: step('${{ secrets.VSCE_PAT }}'),
      f: step('${{ secrets.OVSX_PAT }}'),
    }
    assert.deepEqual(publisherJobs({ jobs }), ['a', 'b', 'c', 'e', 'f'])
  })

  it('counts a reusable workflow that is handed the identity or all secrets', () => {
    const uses = './.github/workflows/x.yml'
    const jobs = { a: { ...oidc, uses }, b: { uses, secrets: 'inherit' }, c: { uses } }
    assert.deepEqual(publisherJobs({ jobs }), ['a', 'b'])
  })

  it('leaves an OIDC deploy that publishes nothing alone', () => {
    assert.deepEqual(publisherJobs({ jobs: { deploy: { ...oidc, steps: [{ run: 'aws s3 sync' }] } } }), [])
  })
})

describe('what a publishing job may not do', () => {
  it('accepts a job without a cache and with full pins', () => {
    const steps = [{ uses: `actions/setup-node@${SHA}`, with: { 'node-version': 24, 'package-manager-cache': false } }]
    assert.deepEqual(jobProblems(safeJob(steps)), [])
    assert.deepEqual(jobProblems({ steps: [checkout] }, { 'cache-mode': 'none' }), [])
    assert.deepEqual(jobProblems(safeJob([{ uses: `docker/build-push-action@${SHA}`, with: { 'no-cache': true } }])), [])
  })

  for (const mode of [undefined, 'read', 'write', 'write-only']) {
    it(`refuses cache-mode: ${mode}`, () => {
      const [problem, ...rest] = jobProblems({ 'cache-mode': mode, steps: [checkout] })
      assert.match(problem, /cache-mode: none/)
      assert.deepEqual(rest, [])
    })
  }

  it('refuses a job that overrides the workflow’s cache-mode', () => {
    assert.equal(jobProblems({ 'cache-mode': 'read', steps: [] }, { 'cache-mode': 'none' }).length, 1)
  })

  for (const [name, step, expected] of [
    ['actions/cache', { uses: `actions/cache@${SHA}` }, /restores a cache/],
    ['actions/cache/restore', { uses: `actions/cache/restore@${SHA}` }, /restores a cache/],
    ['setup-node with a cache', { uses: `actions/setup-node@${SHA}`, with: { cache: 'pnpm' } }, /cache: pnpm/],
    ['pnpm setup with a cache', { uses: `pnpm/action-setup@${SHA}`, with: { cache: true } }, /cache: true/],
    ['Turborepo’s remote cache', { run: 'turbo build', env: { TURBO_TOKEN: 'x' } }, /remote build cache/],
    ['a registry build cache', { run: 'docker buildx build --cache-from type=gha .' }, /remote build cache/],
    ['a tag', { uses: 'actions/checkout@v4' }, /not pinned/],
    ['a short commit', { uses: `actions/checkout@${SHA.slice(0, 12)}` }, /not pinned/],
    ['a local action', { uses: './.github/actions/setup' }, /not pinned/],
    ['a container tag', { uses: 'docker://alpine:3' }, /not pinned/],
  ]) {
    it(`refuses ${name}`, () => {
      const problems = jobProblems(safeJob([step]))
      assert.equal(problems.length, 1, problems.join('\n'))
      assert.match(problems[0], expected)
    })
  }

  it('refuses a remote cache set for the whole workflow, and an unpinned reusable workflow', () => {
    assert.match(jobProblems(safeJob(), { env: { TURBO_TEAM: 'x' } })[0], /remote build cache/)
    assert.match(jobProblems({ 'cache-mode': 'none', uses: 'o/r/.github/workflows/x.yml@main' })[0], /not pinned/)
  })
})
