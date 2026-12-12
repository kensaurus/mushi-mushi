/**
 * unknown-knowns counts what the repo already knows is wrong (owner's review 2026-12-09, P2-11):
 * suppressed lints and types, skipped tests, swallowed errors, TODOs and "known issue" lines.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { BASELINE_PATH, COUNTERS, countText, diff, kindOf, metricsBody, render, tally } from './unknown-knowns.mjs'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')

test('counts each kind in code', () => {
  const code = [
    '// eslint-disable-next-line no-console',
    '/* eslint-disable */',
    '// @ts-ignore',
    '// @ts-expect-error wrong type on purpose',
    "it.skip('later', () => {})",
    "describe.skip('suite', () => {})",
    "test.skipIf(isWin)('posix only', () => {})",
    'try { a() } catch {}',
    'try { a() } catch (e) {\n}',
    'p.catch(() => {})',
    'p.catch(() => undefined)',
    '// TODO: tidy',
    '// FIXME later, HACK around it',
  ].join('\n')
  assert.deepEqual(countText(code, 'code'), { eslintDisable: 2, tsSuppress: 2, skippedTests: 3, emptyCatch: 4, todo: 3, knownIssue: 0 })
})

test('does not count what only looks like it', () => {
  const code = [
    'try { a() } catch { /* best-effort: the row is optional */ }',
    'const body = await res.json().catch(() => null)',
    'const skipped = list.skip',
    'const todoList = []',
    "it('runs', () => {})",
  ].join('\n')
  assert.deepEqual(countText(code, 'code'), Object.fromEntries(COUNTERS.map((c) => [c, 0])))
})

test('docs count "known issue" lines only', () => {
  const doc = 'Known issue: X.\nA known gap in N3.\nKnown limitations apply.\nTODO in prose is not counted.'
  assert.deepEqual(countText(doc, 'doc'), { eslintDisable: 0, tsSuppress: 0, skippedTests: 0, emptyCatch: 0, todo: 0, knownIssue: 3 })
})

test('skips generated, vendored and its own files', () => {
  for (const p of ['pnpm-lock.yaml', 'apps/docs/public/llms-full.txt', 'docs/API_ROUTE_MANIFEST.generated.md', 'apps/admin/public/changelog.json', 'packages/x/dist/a.js', 'scripts/unknown-knowns.mjs', 'scripts/unknown-knowns.test.mjs']) {
    assert.equal(kindOf(p), null, p)
  }
  assert.equal(kindOf('packages/server/src/a.ts'), 'code')
  assert.equal(kindOf('docs/adr/0001-x.md'), 'doc')
})

test('tallies by area and diffs against a baseline', () => {
  const now = tally([
    { path: 'packages/server/a.ts', text: '// TODO one\n// TODO two' },
    { path: 'apps/admin/b.tsx', text: '// @ts-ignore' },
  ])
  assert.equal(now.totals.todo, 2)
  assert.deepEqual(Object.keys(now.byArea), ['apps/admin', 'packages/server'])
  const d = diff(now, { totals: { ...now.totals, todo: 3 }, byArea: { 'packages/server': { ...now.byArea['packages/server'], todo: 3 } } })
  assert.deepEqual(d.totals.todo, { now: 2, was: 3, change: -1 })
  assert.ok(d.areas.some((a) => a.area === 'apps/admin' && a.counter === 'tsSuppress' && a.change === 1))
  assert.match(render(d, { markdown: true }), /\| TODO \/ FIXME \/ HACK \| 2 \| -1 \|/)
  assert.match(render(diff(now, null)), /no baseline/)
})

test('the committed baseline has every counter', () => {
  assert.ok(existsSync(join(ROOT, BASELINE_PATH)))
  const b = JSON.parse(readFileSync(join(ROOT, BASELINE_PATH), 'utf8'))
  for (const c of COUNTERS) assert.equal(typeof b.totals[c], 'number', c)
})

// Owner's review r7 Q10: the weekly counts go to the console's Code size page through the CI
// metrics ingest. The ingest accepts names under code_health. and non-negative numbers only.
test('metricsBody: one code_health.unknown_knowns point per kind, missing kinds as 0', () => {
  const body = metricsBody({ emptyCatch: 387, todo: 52 }, '2026-12-14T00:00:00.000Z')
  assert.equal(body.metrics.length, COUNTERS.length)
  assert.deepEqual(body.metrics.map((m) => m.dimension), COUNTERS)
  for (const m of body.metrics) {
    assert.equal(m.metric_name, 'code_health.unknown_knowns')
    assert.ok(Number.isFinite(m.value) && m.value >= 0)
    assert.equal(m.ts, '2026-12-14T00:00:00.000Z')
  }
  assert.equal(body.metrics.find((m) => m.dimension === 'emptyCatch').value, 387)
  assert.equal(body.metrics.find((m) => m.dimension === 'tsSuppress').value, 0)
})
