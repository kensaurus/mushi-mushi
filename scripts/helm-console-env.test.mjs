/**
 * FILE: scripts/helm-console-env.test.mjs
 * PURPOSE: The Helm chart sets every variable that the console image's start script reads
 *          (deploy/admin-runtime-config.sh) and that the functions' readiness check asks for, and its
 *          values name them. A text check: it does not render the chart.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

test('the console Deployment sets what the start script reads', () => {
  const needed = [...read('deploy/admin-runtime-config.sh').matchAll(/\$\{([A-Z_]+):-\}/g)].map((m) => m[1])
  const set = [...read('deploy/helm/templates/deployment-admin.yaml').matchAll(/^ +- name: ([A-Z_]+)$/gm)].map((m) => m[1])
  assert.deepEqual(needed.sort(), ['MUSHI_PUBLIC_URL', 'SUPABASE_ANON_KEY'])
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
