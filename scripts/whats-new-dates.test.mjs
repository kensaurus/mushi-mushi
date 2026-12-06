/**
 * FILE: scripts/whats-new-dates.test.mjs
 * PURPOSE: What's new dates are never in the future and stay newest first
 *          (the guard `pnpm changelog:check` runs, and the shipped feed itself).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { latestToday, whatsNewDateProblems } from './whats-new-dates.mjs'

const FEED = join(dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'admin', 'public', 'changelog.json')

test('latestToday is the calendar date at UTC+14', () => {
  assert.equal(latestToday(new Date('2026-12-06T09:59:59Z')), '2026-12-06')
  assert.equal(latestToday(new Date('2026-12-06T10:00:00Z')), '2026-12-07')
})

test('a date after today is named, with its id', () => {
  const p = whatsNewDateProblems([{ id: 'a', date: '2026-12-10' }, { id: 'b', date: '2026-12-01' }], '2026-12-06')
  assert.equal(p.length, 1)
  assert.match(p[0], /^a: dated 2026-12-10, after today \(2026-12-06\)/)
})

test('an entry newer than the one above it is named', () => {
  const p = whatsNewDateProblems([{ id: 'a', date: '2026-12-01' }, { id: 'b', date: '2026-12-03' }], '2026-12-06')
  assert.deepEqual(p, ['b: dated 2026-12-03, newer than the entry above it (a 2026-12-01); keep newest first'])
})

test('same-day entries and a past feed pass; a malformed date is named', () => {
  assert.deepEqual(whatsNewDateProblems([{ id: 'a', date: '2026-12-06' }, { id: 'b', date: '2026-12-06' }, { id: 'c', date: '2026-05-01' }], '2026-12-06'), [])
  assert.deepEqual(whatsNewDateProblems([{ id: 'x', date: '12/06/2026' }], '2026-12-06'), ['x: date "12/06/2026" is not YYYY-MM-DD'])
})

test('the shipped feed has no future date and is newest first', () => {
  const feed = JSON.parse(readFileSync(FEED, 'utf8'))
  assert.deepEqual(whatsNewDateProblems(feed.entries, latestToday()), [])
})
