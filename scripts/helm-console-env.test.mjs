/**
 * FILE: scripts/helm-console-env.test.mjs
 * PURPOSE: The Helm chart sets every variable that the console image's start script reads
 *          (deploy/admin-runtime-config.sh) and that the functions' readiness check asks for, and its
 *          values name them. A text check: it does not render the chart. The script itself runs here,
 *          for the name an operator gives their server (BL-392).
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

test('the console Deployment sets what the start script reads', () => {
  const needed = [...read('deploy/admin-runtime-config.sh').matchAll(/\$\{([A-Z_]+):-\}/g)].map((m) => m[1])
  const set = [...read('deploy/helm/templates/deployment-admin.yaml').matchAll(/^ +- name: ([A-Z_]+)$/gm)].map((m) => m[1])
  assert.deepEqual(needed.sort(), ['MUSHI_PUBLIC_URL', 'MUSHI_SERVER_NAME', 'SUPABASE_ANON_KEY'])
  assert.deepEqual(set.sort(), needed)
})

test('the functions get what their readiness check asks for', () => {
  const needed = read('packages/server/supabase/functions/api/routes/discovery.ts').match(/const requiredEnv = \[([^\]]+)\]/)[1].match(/[A-Z_]+/g)
  const set = [...read('deploy/helm/templates/deployment-api.yaml').matchAll(/^ +- name: ([A-Z_]+)$/gm)].map((m) => m[1])
  assert.deepEqual(needed.filter((name) => !set.includes(name)), [])
})

test('every admin value the Deployment uses is in values.yaml', () => {
  const admin = read('deploy/helm/values.yaml').split(/^admin:$/m)[1].split(/^\S/m)[0]
  for (const [, key] of read('deploy/helm/templates/deployment-admin.yaml').matchAll(/\.Values\.admin\.(\w+)/g)) {
    assert.match(admin, new RegExp(`^  ${key}:`, 'm'), key)
  }
})

test('the start script puts the server name in the console and the installed app, on every start', () => {
  const root = mkdtempSync(join(tmpdir(), 'mushi-admin-'))
  const minified = '{"name":"Mushi Mushi","short_name":"Mushi","share_target":{"params":{"files":[{"name":"audio"}]}}}'
  const start = (name) => {
    execFileSync('sh', [fileURLToPath(new URL('../deploy/admin-runtime-config.sh', import.meta.url))], {
      env: { ...process.env, MUSHI_ADMIN_ROOT: root, MUSHI_PUBLIC_URL: 'https://bugs.example.test', SUPABASE_ANON_KEY: 'k', MUSHI_SERVER_NAME: name },
    })
    const window = {}
    new Function('window', readFileSync(join(root, 'runtime-config.js'), 'utf8'))(window)
    return { config: window.__MUSHI_RUNTIME_CONFIG__, text: readFileSync(join(root, 'manifest.webmanifest'), 'utf8') }
  }
  // The build writes the manifest in one line; an indented one must work too.
  for (const manifest of [minified, JSON.stringify(JSON.parse(minified), null, 2)]) try {
    writeFileSync(join(root, 'manifest.webmanifest'), manifest)
    const unnamed = start('')
    assert.equal(unnamed.text, manifest)
    assert.equal(unnamed.config.serverName, '')
    assert.equal(unnamed.config.supabaseUrl, 'https://bugs.example.test')
    // A quote, a backslash and sed's own signs must not break either file; the second start replaces the first.
    for (const [given, name] of [['R&D | "Acme" \\1', 'R&D | Acme 1'], ['Acme', 'Acme']]) {
      const { config, text } = start(given)
      assert.equal(config.serverName, name)
      const app = JSON.parse(text)
      assert.equal(app.name, `Mushi Mushi · ${name}`)
      assert.equal(app.short_name, `${name} Mushi`)
      assert.equal(app.share_target.params.files[0].name, 'audio')
    }
  } catch (err) {
    rmSync(root, { recursive: true, force: true })
    throw err
  }
  rmSync(root, { recursive: true, force: true })
})

test('the Docker kit hands the server name to the console', () => {
  assert.match(read('deploy/selfhost/docker-compose.mushi.yml'), /MUSHI_SERVER_NAME: \$\{MUSHI_SERVER_NAME:-\}/)
  assert.match(read('deploy/selfhost/mushi.env.example'), /^MUSHI_SERVER_NAME=$/m)
})
