/**
 * FILE: scripts/selfhost-first-start.test.mjs
 * PURPOSE: A new server of your own has an AI key only when you gave it one. Supabase's example
 *          settings hold a made-up OpenAI key: the installer clears it, and mushi.sh and the server itself
 *          (deploy/edge/main) treat it as none. With your own model server "local" takes its place.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { realSettings } from '../deploy/edge/main/settings.ts'

const kit = (name) => new URL(`../deploy/selfhost/${name}`, import.meta.url)
const EXAMPLE = `sk-proj-${'x'.repeat(8)}`

/** Run a mushi.sh command on made-up settings, with a docker that does nothing; returns the settings after it. */
function run(settings, ...args) {
  const dir = mkdtempSync(join(tmpdir(), 'mushi-kit-'))
  try {
    copyFileSync(kit('mushi.sh'), join(dir, 'mushi.sh'))
    writeFileSync(join(dir, '.env'), settings)
    writeFileSync(join(dir, 'docker'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    const done = spawnSync('sh', ['-c', 'PATH="$PWD:$PATH" sh mushi.sh "$@"', 'sh', ...args], { cwd: dir, encoding: 'utf8' })
    return { status: done.status, said: done.stdout + done.stderr, env: readFileSync(join(dir, '.env'), 'utf8') }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('the installer starts a server without an AI key', () => {
  const script = readFileSync(kit('install.sh'), 'utf8')
  const cleared = script.indexOf("set_env OPENAI_API_KEY ''")
  assert.ok(cleared > script.indexOf('cp .env.example .env'), 'after the example settings are copied')
  assert.ok(cleared < script.indexOf('docker compose up'), 'before the first start')
})

test('starting an older install drops the example key and nothing else', () => {
  assert.match(run(`A=1\nOPENAI_API_KEY=${EXAMPLE}\n`, 'up').env, /^A=1\nOPENAI_API_KEY=\n$/)
  assert.match(run(`A=1\nOPENAI_API_KEY=${EXAMPLE}\n`, 'up').said, /now runs without an OpenAI key/)
  for (const own of ['sk-proj-of-my-own', 'sk-proj-xxxxxxxxB4', 'local', '']) {
    assert.deepEqual(run(`OPENAI_API_KEY=${own}\n`, 'up'), { status: 0, said: '', env: `OPENAI_API_KEY=${own}\n` })
  }
})

test('an older install with its own model server keeps calling it', () => {
  const older = `OPENAI_API_KEY=${EXAMPLE}\nOPENAI_BASE_URL=http://host.docker.internal:11434/v1\nMUSHI_OPENAI_MODEL=my-model\n`
  const { env, said } = run(older, 'up')
  assert.equal(env, older.replace(EXAMPLE, 'local'))
  assert.match(said, /your model server is used as before/)
})

test('an empty address, written with quotes or a space, is no model server', () => {
  for (const empty of ['""', "''", ' ', '" "']) {
    const { env, said } = run(`OPENAI_API_KEY=${EXAMPLE}\nOPENAI_BASE_URL=${empty}\n`, 'up')
    assert.equal(env, `OPENAI_API_KEY=\nOPENAI_BASE_URL=${empty}\n`)
    assert.match(said, /now runs without an OpenAI key/)
  }
})

test('a backup from before gets the same treatment', () => {
  const script = readFileSync(kit('mushi.sh'), 'utf8')
  const restore = script.slice(script.indexOf('\n  restore)'), script.indexOf('\n  update)'))
  const drop = restore.indexOf('drop_example_key')
  assert.ok(drop > restore.indexOf('tar xzf') && drop < restore.indexOf('docker compose up'), 'after its settings are back, before the start')
})

/** Run the migrator with a psql that only writes down what it was asked; `fails`: text in a request it refuses. */
function migrate({ applied = '', fails = 'none of them' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mushi-migrate-'))
  try {
    copyFileSync(new URL('../deploy/db/migrate.sh', import.meta.url), join(dir, 'migrate.sh'))
    mkdirSync(join(dir, 'files'))
    writeFileSync(join(dir, 'files', '20260101000000_first.sql'), 'select 1;\n')
    const psql = `#!/bin/sh
case "$*" in *' -c '*) asked=$* ;; *) asked="$* $(cat)" ;; esac
printf '%s\\n=====\\n' "$asked" >> asked.txt
case "$asked" in
  *'${fails}'*) echo 'ERROR: refused' >&2; exit 3 ;;
  *'select version from'*) printf '${applied}' ;;
  *clock_timestamp*) echo '2026-12-25 04:00:00+00' ;;
esac
`
    writeFileSync(join(dir, 'psql'), psql, { mode: 0o755 })
    const env = { ...process.env, MIGRATIONS_DIR: 'files', MUSHI_GATEWAY_URL: 'http://api-gw:8000', MUSHI_INTERNAL_CALLER_SECRET: 'made-up' }
    const done = spawnSync('bash', ['-c', 'PATH="$PWD:$PATH" bash migrate.sh'], { cwd: dir, encoding: 'utf8', env })
    return { status: done.status, out: done.stdout, warned: done.stderr, asked: readFileSync(join(dir, 'asked.txt'), 'utf8').split('\n=====\n') }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const LAST_LINE = /✓ mushi_runtime_config points at http:\/\/api-gw:8000; plan limits lifted\n$/

test('a new database: only failed runs from its own first start are forgotten', () => {
  const { status, out, warned, asked } = migrate()
  assert.equal(status, 0)
  assert.equal(warned, '')
  assert.match(out, LAST_LINE)
  const time = asked.findIndex((a) => a.includes('clock_timestamp'))
  const file = asked.findIndex((a) => a.includes("'20260101000000', 'first'"))
  assert.ok(time > -1 && time < file, 'the time is taken before the first file')
  const cleanUp = asked.find((a) => a.includes('recover_stranded_pipeline'))
  assert.match(cleanUp, /-v since=2026-12-25 04:00:00\+00/)
  assert.match(cleanUp, /status = ''failed'' and start_time >= %L', :'since'/)
})

test('a clean-up that fails never stops a first start', () => {
  const { status, out, warned } = migrate({ fails: 'recover_stranded_pipeline' })
  assert.equal(status, 0)
  assert.match(out, LAST_LINE)
  assert.match(warned, /ERROR: refused\n! The clean-up after the first start did not finish/)
})

test('a file that fails still stops the start, and a later start cleans nothing up', () => {
  assert.notEqual(migrate({ fails: 'select 1;' }).status, 0)
  const later = migrate({ applied: '20260101000000' })
  assert.equal(later.status, 0)
  assert.doesNotMatch(later.asked.join(), /job_run_details|clock_timestamp/)
})

test('the server itself takes the example for no key, whatever the scripts are', () => {
  const others = { A: '1', ANTHROPIC_API_KEY: 'own' }
  const none = realSettings({ ...others, OPENAI_API_KEY: EXAMPLE, OPENAI_BASE_URL: ' ' })
  assert.deepEqual(none.settings, { ...others, OPENAI_BASE_URL: ' ' })
  const ownServer = realSettings({ ...others, OPENAI_API_KEY: EXAMPLE, OPENAI_BASE_URL: 'http://models:8000/v1' })
  assert.deepEqual(ownServer.settings, { ...others, OPENAI_API_KEY: 'local', OPENAI_BASE_URL: 'http://models:8000/v1' })
  for (const { note } of [none, ownServer]) {
    assert.match(note, /example, not a key/)
    assert.doesNotMatch(note, /sk-proj/)
  }
  for (const own of ['sk-proj-of-my-own', 'sk-proj-xxxxxxxxB4', 'local', '']) {
    const env = { ...others, OPENAI_API_KEY: own }
    assert.deepEqual(realSettings(env), { settings: env, note: null })
  }
  assert.deepEqual(realSettings(others), { settings: others, note: null })
})

test('a new server sends nothing anywhere until you fill in its settings', () => {
  const lines = readFileSync(kit('mushi.env.example'), 'utf8').matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)
  const own = new Map([...lines].map(([, name, value]) => [name, value]))
  for (const [name, value] of own) {
    if (!name.startsWith('MUSHI_ALLOW_') && /(_KEY|_TOKEN|_URL|_EMAIL|_DSN_SERVER|_SUBJECT)$/.test(name)) assert.match(value, /^(@\w+@)?$/, name)
  }
  // What the functions take from Supabase's own example settings, where a made-up value could stand.
  const compose = readFileSync(kit('docker-compose.mushi.yml'), 'utf8')
  const functions = compose.slice(compose.indexOf('\n  functions:'), compose.indexOf('\n  mushi-admin:'))
  const borrowed = new Set([...functions.matchAll(/\$\{([A-Z0-9_]+)/g)].map(([, name]) => name).filter((name) => !own.has(name)))
  assert.deepEqual([...borrowed], ['OPENAI_API_KEY'])
})

test('a hosted model asks for your own key first', () => {
  const { status, said, env } = run(`OPENAI_API_KEY=${EXAMPLE}\n`, 'llm', 'https://models.example.com/v1', 'some-model')
  assert.equal(status, 1)
  assert.match(said, /put your provider's key in \.env/)
  assert.doesNotMatch(env, /OPENAI_BASE_URL/)
})
