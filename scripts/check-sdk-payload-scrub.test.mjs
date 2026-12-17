// Tests for scripts/check-sdk-payload-scrub.mjs: the tree passes, and the check fails on each kind of
// gap it exists for (the code before the scrub choke point, a new poster, a dropped scrub call).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { payloadScrubProblems, functionBody } from './check-sdk-payload-scrub.mjs'

const root = new URL('../', import.meta.url)
const real = (rel) => readFileSync(new URL(rel, root), 'utf8')

test('the tree passes', () => {
  assert.deepEqual(payloadScrubProblems(), [])
})

// core/src/api-client.ts as it was before the last scrub (master 9770ba259): the report and the page
// inventory went out as built.
const OLD_API_CLIENT = `
export function createApiClient(options) {
  return {
    async submitReport(report: MushiReport, saved?: Saved): Promise<Result> {
      const guard = checkReportPayloadSize(report);
      if (!guard.ok) {
        return { ok: false, error: { code: guard.serializeFailed ? 'SERIALIZE_FAILED' : 'PAYLOAD_TOO_LARGE', message: guard.reason ?? 'too large' } };
      }
      return request<{ reportId: string }>('POST', '/v1/reports', report, maxRetries, 'report-submit', undefined, undefined, saved);
    },
    async postDiscoveryEvent(event: MushiDiscoveryEventPayload) {
      return request<{ accepted: boolean }>(
        'POST',
        '/v1/sdk/discovery',
        event,
        1,
        'discovery',
      );
    },
  };
}
`

test('fails on the api-client before the last scrub: neither choke point scrubs', () => {
  const read = (rel) => (rel === 'packages/core/src/api-client.ts' ? OLD_API_CLIENT : real(rel))
  const problems = payloadScrubProblems(read, [])
  assert.ok(problems.some((p) => p.includes('submitReport no longer calls scrubReport()')), problems.join('\n'))
  assert.ok(problems.some((p) => p.includes('postDiscoveryEvent no longer calls scrubDiscovery()')), problems.join('\n'))
})

test('fails on a new file that posts a report itself', () => {
  const stray = "export async function send(e, r) {\n  return fetch(`${e}/v1/reports`, { method: 'POST', body: JSON.stringify(r) })\n}\n"
  const read = (rel) => (rel === 'packages/capacitor/src/web.ts' ? stray : real(rel))
  const problems = payloadScrubProblems(read, ['packages/capacitor/src/web.ts'])
  assert.ok(problems.some((p) => p.startsWith('packages/capacitor/src/web.ts: posts to an ingest route')), problems.join('\n'))
})

test("fails when a listed poster drops a scrub it is listed as keeping", () => {
  const node = real('packages/node/src/client.ts').replace(/\bscrubPii\(/g, 'String(')
  const read = (rel) => (rel === 'packages/node/src/client.ts' ? node : real(rel))
  const problems = payloadScrubProblems(read, ['packages/node/src/client.ts'])
  assert.ok(problems.some((p) => p.includes('no longer calls scrubPii()')), problems.join('\n'))
})

test('docs text that names a route is not a request; an interface signature is not a body', () => {
  const read = (rel) => (rel === 'apps/admin/src/lib/x.ts' ? "const help = 'Without this scope, `POST /v1/reports` returns 403.'\n" : real(rel))
  assert.deepEqual(payloadScrubProblems(read, ['apps/admin/src/lib/x.ts']), [])
  const src = 'interface Q { enqueue(r: R): Promise<boolean>; }\nasync function enqueue(r) { return writeRow(scrubReport(r)) }\n'
  assert.match(functionBody(src, 'enqueue'), /scrubReport/)
})
