// Tests for console-read-budget.mjs: a page's API calls become database reads (MB-089).
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { READ_BUDGET_GOAL, READS_PER_PATH, batchedReads, dbReadsFor, pathKey } from './console-read-budget.mjs'

test('call keys normalise ids and drop the query, as check-page-layout records them', () => {
  assert.equal(pathKey('GET /v1/admin/projects/:project/home?range=7d'), 'GET /v1/admin/projects/:id/home')
  assert.equal(pathKey('get /v1/admin/projects/1000000a-0000-4000-8000-000000000000/home'), 'GET /v1/admin/projects/:id/home')
  assert.equal(pathKey('GET /v1/admin/setup?project=:project'), 'GET /v1/admin/setup')
  // The shell's lighter project list keeps its view (MB-089).
  assert.equal(pathKey('GET /v1/admin/projects?view=switcher&x=1'), 'GET /v1/admin/projects?view=switcher')
})

test('a Home hard navigation: the shell plus Home, with unknown paths listed, not counted', () => {
  const calls = [
    'GET /v1/admin/workspace/nav-meta?slices=fixes,health',
    'GET /v1/admin/projects?view=switcher',
    'GET /v1/admin/setup?project=:project',
    'GET /v1/admin/entitlements?project=:project',
    'GET /v1/org',
    'GET /v1/admin/repo/activity?project_id=:project&limit=50',
    'GET /v1/admin/projects/:project/home',
    'GET /v1/admin/work/stats?project=:project',
  ]
  const { reads, unknown } = dbReadsFor(calls)
  assert.equal(reads, 34 + 11 + 13 + 5 + 3 + 4 + 43)
  assert.deepEqual(unknown, ['GET /v1/admin/work/stats'])
  assert.equal(READ_BUDGET_GOAL, 60)
  assert.ok(Object.isFrozen(READS_PER_PATH))
})

test('the shell batch counts as the reads it names', () => {
  const batch = 'GET /v1/admin/workspace/shell?get=%2Fv1%2Forg&get=%2Fv1%2Fadmin%2Fsetup&get=%2Fv1%2Fadmin%2Fprivacy-status%3Fproject_id%3D:project'
  assert.deepEqual(batchedReads(batch), ['GET /v1/org', 'GET /v1/admin/setup', 'GET /v1/admin/privacy-status?project_id=:project'])
  // org 3 since review r5 (guest teams), setup 13 (one fewer team-membership read).
  assert.deepEqual(dbReadsFor([batch]), { reads: 3 + 13 + 5, unknown: [] })
})
