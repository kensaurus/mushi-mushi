/**
 * FILE: scripts/selfhost-fix-switch.test.mjs
 * PURPOSE: A new server of your own drafts fixes: every way to install it sets the switch that the
 *          fix worker asks for, and nothing else reads that switch, so setting it opens nothing more.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const SWITCH = 'MUSHI_ALLOW_LOCAL_SANDBOX'

test('every install sets it to 1', () => {
  assert.match(read('packages/cli/src/commands/selfhost.ts'), new RegExp(`'${SWITCH}=1'`), 'selfhost up')
  for (const kit of ['deploy/docker-compose.yml', 'deploy/selfhost/docker-compose.mushi.yml']) {
    assert.match(read(kit), new RegExp(`^ +${SWITCH}: \\$\\{${SWITCH}:-1\\}$`, 'm'), kit)
  }
  assert.match(read('deploy/helm/templates/deployment-api.yaml'), new RegExp(`- name: ${SWITCH}\\n +value: "1"`), 'Helm')
})

test('only the fix worker reads it', () => {
  const files = execFileSync('git', ['grep', '-l', '-E', `(env\\.get\\(|env\\.|env\\[)['"]?${SWITCH}`, '--', '*.ts', '*.tsx', '*.mjs', '*.js'], { cwd: root, encoding: 'utf8' })
  assert.deepEqual(files.trim().split('\n'), ['packages/server/supabase/functions/fix-worker/index.ts'])
})
