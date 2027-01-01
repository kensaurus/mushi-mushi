/** The old-error-shape ratchet counts each old answer once, wherever it sits, and never the code shape. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { countShapes } from './check-error-shape-ratchet.mjs'

const count = (text) => {
  const hits = countShapes(['f.ts'], () => text)
  return { bare: hits.bare.length, string: hits.string.length }
}

test('counts a bare error and an error with no code, also across lines', () => {
  assert.deepEqual(count("return c.json({ error: 'Not found' }, 404)"), { bare: 1, string: 0 })
  assert.deepEqual(count('return c.json({ ok: false, error: `bad ${x}` }, 400)'), { bare: 0, string: 1 })
  assert.deepEqual(count("return c.json(\n  {\n    error: 'Not found',\n  },\n  404,\n)"), { bare: 1, string: 0 })
})

test('never counts the code shape or a variable', () => {
  assert.deepEqual(count("return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } }, 404)"), { bare: 0, string: 0 })
  assert.deepEqual(count('return c.json({ ok: false, error: result.error })'), { bare: 0, string: 0 })
})

test('counts a log line that writes an error its own way, once', () => {
  const log = (text) => countShapes(['f.ts'], () => text).log.length
  assert.equal(log("rlog.warn('x failed', { err: err instanceof Error ? err.message : String(err) })"), 1)
  assert.equal(log("log.error('x failed', { err: selErr.message })\nconsole.error(String(e))"), 2)
  assert.equal(log("log.error('x failed', { err: errorForLog(err) })"), 0)
  assert.equal(log("return { ok: false, detail: err.message }"), 0)
})

test('reports the line of each match', () => {
  const hits = countShapes(['a.ts'], () => "x\ny\nreturn c.json({ error: 'z' })")
  assert.deepEqual(hits.bare, [{ file: 'a.ts', line: 3 }])
})
