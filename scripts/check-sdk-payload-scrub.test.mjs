// Tests for scripts/check-sdk-payload-scrub.mjs: the tree passes, and the check fails on each kind of
// gap it exists for: core's api-client before the last scrub (master 9770ba259, saved in
// __fixtures__/before-guards), a new poster (direct or through a variable), a dropped scrub call.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { payloadScrubProblems, functionBody } from './check-sdk-payload-scrub.mjs'

const root = new URL('../', import.meta.url)
const real = (rel) => readFileSync(new URL(rel, root), 'utf8')
const before = (name) => readFileSync(new URL(`__fixtures__/before-guards/${name}`, import.meta.url), 'utf8')
const swap = (files) => (rel) => (rel in files ? files[rel] : real(rel))

test('the tree passes', () => {
  assert.deepEqual(payloadScrubProblems(), [])
})

test('fails on the api-client before the last scrub: neither choke point scrubs', () => {
  const problems = payloadScrubProblems(swap({ 'packages/core/src/api-client.ts': before('core-api-client.ts.txt') }), [])
  assert.ok(problems.some((p) => p.includes('submitReport no longer calls scrubReport()')), problems.join('\n'))
  assert.ok(problems.some((p) => p.includes('postDiscoveryEvent no longer calls scrubDiscovery()')), problems.join('\n'))
})

test('fails on a new file that posts a report itself, directly or through a variable', () => {
  const rel = 'packages/capacitor/src/web.ts'
  for (const stray of [
    "export async function send(e, r) {\n  return fetch(`${e}/v1/reports`, { method: 'POST', body: JSON.stringify(r) })\n}\n",
    "export async function send(e, r) {\n  const url = `${e}/v1/reports`\n  return fetch(url, { method: 'POST', body: JSON.stringify(r) })\n}\n",
  ]) {
    const problems = payloadScrubProblems(swap({ [rel]: stray }), [rel])
    assert.ok(problems.some((p) => p.startsWith(`${rel}: posts to an ingest route`)), problems.join('\n'))
  }
})

test('fails when a listed poster drops a scrub it is listed as keeping', () => {
  const rel = 'packages/node/src/client.ts'
  const problems = payloadScrubProblems(swap({ [rel]: real(rel).replace(/\bscrubReport\(/g, 'String(') }), [rel])
  assert.ok(problems.some((p) => p.includes('no longer calls scrubReport()')), problems.join('\n'))
})

test("fails when the server stops scrubbing a page inventory's text", () => {
  const rel = 'packages/server/supabase/functions/api/routes/public.ts'
  const problems = payloadScrubProblems(swap({ [rel]: real(rel).replace('scrubText(event.dom_summary)', 'event.dom_summary') }), [])
  assert.ok(problems.some((p) => p.includes('ingest no longer runs scrubText(event.dom_summary)')), problems.join('\n'))
})

test('a comment that names a route is not a request; an interface signature is not a body', () => {
  const rel = 'packages/core/src/notes.ts'
  assert.deepEqual(payloadScrubProblems(swap({ [rel]: " * log.info('Request', { path: '/v1/reports' })\n" }), [rel]), [])
  const src = 'interface Q { enqueue(r: R): Promise<boolean>; }\nasync function enqueue(r) { return writeRow(scrubReport(r)) }\n'
  assert.match(functionBody(src, 'enqueue'), /scrubReport/)
})
