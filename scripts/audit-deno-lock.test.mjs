/** What audit-deno-lock.mjs asks npm, and what it stops on. Run with `pnpm test:scripts`. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lockedPackages, openAdvisories } from './audit-deno-lock.mjs'

const advisory = (id, severity) => ({ url: `https://github.com/advisories/${id}`, severity, title: 't', vulnerable_versions: '<9' })

test('reads names and versions without the peers', () => {
  const lock = { npm: { '@ai-sdk/openai@1.3.24_zod@3.25.76': {}, 'hono@4.13.28': {}, 'hono@4.13.27': {} } }
  assert.deepEqual(lockedPackages(lock), { '@ai-sdk/openai': ['1.3.24'], hono: ['4.13.28', '4.13.27'] })
})

test('stops on high and critical, and on an accepted one after its date', () => {
  const answer = { a: [advisory('GHSA-1', 'high'), advisory('GHSA-2', 'low')], b: [advisory('GHSA-3', 'critical')] }
  const accepted = { 'GHSA-1': { until: '2027-03-31' } }
  const ids = (day) => openAdvisories(answer, day, accepted).map((a) => a.id)
  assert.deepEqual(ids('2027-01-01'), ['GHSA-3'])
  assert.deepEqual(ids('2027-03-31'), ['GHSA-1', 'GHSA-3'])
})
