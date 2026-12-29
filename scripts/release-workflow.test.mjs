/**
 * FILE: scripts/release-workflow.test.mjs
 * PURPOSE: Pin the supply-chain properties of the npm publish workflow that
 *          only a real release would otherwise exercise.
 *          - No long-lived npm token in the job npm's Trusted Publisher trusts.
 *          - mcp-publisher is a pinned, checksum-verified release, the same one
 *            in both workflows that run it.
 *          - Post-publish steps survive a failure in a sibling step.
 *          - The sdk_versions catalogue refresh authenticates with OIDC, not a
 *            Supabase key, from a job that runs no repository code.
 */

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')
const release = read('.github/workflows/release.yml')
const registry = read('.github/workflows/publish-mcp-registry.yml')

function pin(text, key) {
  const m = text.match(new RegExp(`${key}:\\s*(\\S+)`))
  return m?.[1]
}

describe('release.yml signature audit', () => {
  it('installs each package as a dependency, so npm audits the package itself', () => {
    const step = release.split('- name: Audit signatures of installed dependencies')[1].split('\n      - name:')[0]
    assert.ok(step.indexOf('> package.json') > 0)
    assert.ok(step.indexOf('> package.json') < step.indexOf('install_with_retry "$pkg" "$ver"'))
    assert.match(step, /npm install --ignore-scripts "/)
    assert.doesNotMatch(step, /npm install[^\n]*--no-save/)
  })
})

describe('release.yml publish credentials', () => {
  it('has no long-lived npm token anywhere in the file', () => {
    assert.doesNotMatch(release, /secrets\.NPM_TOKEN/)
    assert.doesNotMatch(release, /^\s+NODE_AUTH_TOKEN:/m)
  })

  it('defaults to a read-only GITHUB_TOKEN', () => {
    assert.match(release, /\npermissions:\n\s+contents: read\n/)
  })

  it('reads an npm token in no workflow', () => {
    for (const file of readdirSync(join(ROOT, '.github/workflows'))) {
      assert.doesNotMatch(read(`.github/workflows/${file}`), /secrets\.\w*NPM_\w*TOKEN/, file)
    }
  })

  it('stops a release that would need a bootstrap before anything publishes', () => {
    const guard = release.indexOf('bootstrap-new-packages.mjs --check')
    const publish = release.indexOf('publish: pnpm release')
    assert.ok(guard > 0 && guard < publish, 'the --check guard must run before changesets publishes')
  })
})

describe('mcp-publisher binary', () => {
  for (const [name, text] of [
    ['release.yml', release],
    ['publish-mcp-registry.yml', registry],
  ]) {
    it(`${name} downloads a pinned release and verifies its sha256`, () => {
      assert.doesNotMatch(text, /releases\/latest/)
      assert.match(pin(text, 'MCP_PUBLISHER_VERSION') ?? '', /^v\d+\.\d+\.\d+$/)
      assert.match(pin(text, 'MCP_PUBLISHER_SHA256') ?? '', /^[0-9a-f]{64}$/)
      assert.match(text, /sha256sum -c -/)
    })
  }

  it('both workflows run the same binary', () => {
    assert.equal(pin(release, 'MCP_PUBLISHER_VERSION'), pin(registry, 'MCP_PUBLISHER_VERSION'))
    assert.equal(pin(release, 'MCP_PUBLISHER_SHA256'), pin(registry, 'MCP_PUBLISHER_SHA256'))
  })
})

describe('post-publish steps', () => {
  const stepIf = (name) => {
    const at = release.indexOf(`- name: ${name}`)
    assert.ok(at > 0, `step "${name}" not found`)
    const next = release.indexOf('\n      - ', at + 1)
    const block = release.slice(at, next === -1 ? undefined : next)
    return block.match(/\n\s+if: (.+)/)?.[1] ?? ''
  }

  for (const name of [
    'Check the script-tag loader is live on jsDelivr',
    'Check MCP publish readiness against the live registry icons',
    'Audit signatures of installed dependencies',
    'Aggregate public changelog',
    'Commit aggregated changelog',
    'Published packages summary',
  ]) {
    it(`"${name}" still runs when a sibling post-publish step failed`, () => {
      const cond = stepIf(name)
      // `!` cannot start a bare YAML scalar, so the status function must sit
      // inside ${{ }}; and the step must still require the publish itself.
      assert.match(cond, /^\$\{\{ !cancelled\(\) && steps\.changesets\.outcome == 'success' && /)
    })
  }
})

/** The text of one top-level job (`  <id>:` … up to the next job). */
function job(id) {
  const start = release.indexOf(`\n  ${id}:\n`)
  assert.ok(start > 0, `job "${id}" not found`)
  const rest = release.slice(start + 1)
  const next = rest.slice(1).search(/\n {2}[\w-]+:\n/)
  return next === -1 ? rest : rest.slice(0, next + 1)
}

/** A job's YAML without its comment lines, so prose about a tool is not mistaken for running it. */
const code = (jobText) =>
  jobText
    .split('\n')
    .filter((l) => !l.trim().startsWith('#'))
    .join('\n')

function permissions(jobText) {
  const m = jobText.match(/\n {4}permissions:\n((?: {6}[\w-]+: \w+.*\n)+)/)
  assert.ok(m, 'job has no permissions block')
  return Object.fromEntries(m[1].trim().split('\n').map((l) => l.trim().replace(/\s+#.*$/, '').split(/:\s*/)))
}

describe('jobs after the publish', () => {
  it('the publish job exposes what they need as outputs', () => {
    const text = job('release')
    assert.match(text, /\n {6}published: \$\{\{ steps\.changesets\.outputs\.published \}\}/)
    assert.match(text, /\n {6}publishedPackages: \$\{\{ steps\.changesets\.outputs\.publishedPackages \}\}/)
  })

  it('mcp-publisher never runs in the job that holds the npm publish identity', () => {
    assert.doesNotMatch(code(job('release')), /mcp-publisher/)
    assert.match(code(job('mcp-registry')), /\.\/mcp-publisher login github-oidc/)
  })

  it('the MCP registry job has only a read-only checkout and an OIDC token', () => {
    const text = job('mcp-registry')
    assert.deepEqual(permissions(text), { contents: 'read', 'id-token': 'write' })
    assert.match(text, /\n {4}needs: release\n/)
    assert.doesNotMatch(code(text), /pnpm install|pnpm\/action-setup/)
    // Still runs after a red post-publish gate, and only for @mushi-mushi/mcp itself.
    assert.match(
      text,
      /\n {4}if: \$\{\{ !cancelled\(\) && needs\.release\.outputs\.published == 'true' && contains\(needs\.release\.outputs\.publishedPackages, '"@mushi-mushi\/mcp"'\) \}\}/,
    )
    assert.match(text, /continue-on-error: true/)
  })

  it('the catalog-sync job holds only an OIDC token and runs no repository code', () => {
    const text = job('catalog-sync')
    assert.deepEqual(permissions(text), { 'id-token': 'write' })
    assert.match(text, /\n {4}needs: release\n/)
    assert.match(text, /\n {4}if: \$\{\{ !cancelled\(\) && needs\.release\.outputs\.published == 'true' \}\}/)
    assert.match(text, /\n {4}timeout-minutes: 5\n/)
    assert.doesNotMatch(code(text), /actions\/checkout|pnpm|npm install|setup-node/)
    assert.match(text, /OIDC_AUDIENCE: mushi-sdk-catalog\n/)
    assert.match(text, /functions\/v1\/sdk-versions-cron/)
    assert.match(text, /::add-mask::/)
  })

  it('no Supabase service-role key is in scope anywhere in the release workflow', () => {
    assert.doesNotMatch(release, /SUPABASE_SERVICE_ROLE_KEY/)
    assert.doesNotMatch(release, /sync-sdk-versions/)
  })

  it('the SBOM job attaches release assets without an OIDC token', () => {
    const text = job('sbom')
    assert.deepEqual(permissions(text), { contents: 'write' })
    assert.match(text, /\n {4}if: \$\{\{ !cancelled\(\) && needs\.release\.outputs\.published == 'true' \}\}/)
    assert.match(text, /scripts\/generate-release-sboms\.mjs/)
  })
})

describe('staged npm release (ADR 0062 amendment 2026-12-05)', () => {
  const step = (name) => {
    const at = release.indexOf(`- name: ${name}`)
    assert.ok(at > 0, `step "${name}" not found`)
    const next = release.indexOf('\n      - ', at + 1)
    return release.slice(at, next === -1 ? undefined : next)
  }
  const pkg = JSON.parse(read('package.json'))
  const config = JSON.parse(read('.changeset/config.json'))

  it('a stable release still goes to latest, with no custom dist-tag', () => {
    assert.match(pkg.scripts.release, /&& node scripts\/publish-in-order\.mjs$/)
    assert.doesNotMatch(release, /NPM_PUBLISH_TAG/)
  })

  it('a soak build is X.Y.Z-next.<datetime> on the next dist-tag, never committed or tagged', () => {
    assert.deepEqual(config.snapshot, { useCalculatedVersion: true, prereleaseTemplate: '{tag}.{datetime}' })
    assert.match(pkg.scripts['release:next'], /^changeset version --snapshot next && .*&& node scripts\/publish-in-order\.mjs --tag next --no-git-tag$/)
    const s = step('Publish the soak build to next')
    assert.match(s, /\n {8}if: steps\.changesets\.outputs\.hasChangesets == 'true'\n/)
    assert.match(s, /git checkout --force "\$GITHUB_SHA"/)
    assert.match(s, /node scripts\/npm-soak\.mjs --changed "\$BEFORE"/)
    assert.match(s, /pnpm release:next/)
    assert.ok(release.indexOf('- name: Publish the soak build to next') > release.indexOf('publish: pnpm release'))
  })

  it('the soak step returns to the version branch, so the changelog commit can push', () => {
    const s = step('Publish the soak build to next')
    assert.match(s, /version_branch=\$\(git rev-parse --abbrev-ref HEAD\)/)
    assert.match(s, /trap 'git checkout --force "\$version_branch"[^']*' EXIT/)
    assert.ok(s.indexOf('trap ') < s.indexOf('git checkout --force "$GITHUB_SHA"'), 'the trap is set before leaving the branch')
    assert.ok(release.indexOf('- name: Publish the soak build to next') < release.indexOf('- name: Commit aggregated changelog'))
  })

  it('a soak publish is verified on npm, not taken from the publisher\'s word', () => {
    const s = step('Publish the soak build to next')
    assert.match(s, /node scripts\/npm-soak\.mjs --published/)
    assert.ok(s.indexOf('pnpm release:next') < s.indexOf('npm-soak.mjs --published'))
  })

  it('latest waits for the 48 h soak, checked before anything publishes', () => {
    const s = step('Refuse latest before the 48 h soak')
    assert.match(s, /node scripts\/npm-soak\.mjs --check/)
    assert.match(s, /NPM_SOAK_OVERRIDE: \$\{\{ vars\.NPM_SOAK_OVERRIDE \}\}/)
    assert.ok(release.indexOf('- name: Refuse latest before the 48 h soak') < release.indexOf('publish: pnpm release'))
  })

  it('publishes only on an explicit ready from the soak step, never on its silence', () => {
    const soak = step('Refuse latest before the 48 h soak')
    assert.match(soak, /^\s*id: soak$/m)
    // The one ready this file writes itself is for pending changesets, which publish no stable version.
    assert.equal(release.split('ready=true" >>').length - 1, 1)
    assert.ok(soak.indexOf('Changesets pending') < soak.indexOf('echo "ready=true"'))
    assert.ok(soak.indexOf('echo "ready=true"') < soak.indexOf('exit 0'))
    assert.match(step('Create Release PR or Publish'), /^\s*if: steps\.soak\.outputs\.ready == 'true'$/m)
    // Every step after it asks for something the skipped step cannot give.
    const after = release.slice(release.indexOf('- name: Create Release PR or Publish'), release.indexOf('\n  mcp-registry:'))
    for (const s of after.split('\n      - name: ').slice(1)) assert.match(s, /\n        if: .*steps\.(changesets|audit_sigs)\./)
  })
})
