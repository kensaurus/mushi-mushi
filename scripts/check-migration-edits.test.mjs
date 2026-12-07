/**
 * FILE: scripts/check-migration-edits.test.mjs
 * PURPOSE: An applied migration whose code changes fails unless it is listed with a reason and
 *          the hash of the code it has now (MB-119).
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { codeHash, findEdits, normalizeSql } from './check-migration-edits.mjs'

const first = { 'm/1.sql': 'create table a (id int); -- note\n', 'm/2.sql': 'select 1;' }
const run = (now, exceptions = {}) =>
  findEdits({ files: Object.keys(now), firstVersion: (f) => first[f] ?? null, current: (f) => now[f], exceptions })

test('a comment or a reflow is not an edit', () => {
  assert.equal(normalizeSql('create table a (id int); -- note\n'), normalizeSql('/* x */ create  table a\n(id int);'))
  assert.deepEqual(run({ 'm/1.sql': 'create table a (id int);  -- other note', 'm/2.sql': 'select 1;' }), [])
})

test('a code change fails until it is listed with the hash it has now', () => {
  const now = { 'm/1.sql': 'create table if not exists a (id int);', 'm/2.sql': 'select 1;' }
  const [edit] = run(now)
  assert.equal(edit.file, 'm/1.sql')
  assert.equal(edit.listed, false)
  const listed = run(now, { 'm/1.sql': { reason: 'self-host', hash: codeHash(now['m/1.sql']) } })
  assert.deepEqual([listed[0].listed, listed[0].stale], [true, false])
})

test('a listed file that changes again is stale', () => {
  const ex = { 'm/1.sql': { reason: 'self-host', hash: codeHash('create table if not exists a (id int);') } }
  const [edit] = run({ 'm/1.sql': 'create table if not exists a (id bigint);', 'm/2.sql': 'select 1;' }, ex)
  assert.equal(edit.stale, true)
})

test('a migration not committed yet is new, not an edit', () => {
  assert.deepEqual(run({ 'm/3.sql': 'select 3;' }), [])
})
