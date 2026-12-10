import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { LIMIT_MAX, MODE, TOTAL_MAX, parseArgs, requestBody, responseSql, sendSql, shouldContinue } from './backfill-stage1-breakdowns.mjs'

const REF = 'abcdefghijklmnopqrst'

describe('backfill-stage1-breakdowns', () => {
  it('caps a call at 40 reports and a run at 500', () => {
    assert.equal(LIMIT_MAX, 40)
    assert.equal(TOTAL_MAX, 500)
    assert.throws(() => parseArgs(['--project', REF, '--limit', '41']))
    assert.throws(() => parseArgs(['--project', REF, '--max', '501']))
    assert.throws(() => parseArgs(['--project', 'not-a-ref']))
    assert.throws(() => parseArgs(['--project', REF, '--app', 'x']))
    assert.deepEqual(parseArgs(['--project', REF]), { project: REF, app: null, limit: 25, max: 500, pauseMs: 3000, dry: false, redo: false, redoDead: false })
    assert.equal(parseArgs(['--project', REF, '--redo']).redo, true)
    assert.equal(parseArgs(['--project', REF, '--redo-dead']).redoDead, true)
    assert.throws(() => parseArgs(['--project', REF, '--redo', '--redo-dead']), /separate runs/)
  })

  it('asks for the backfill mode only, moving on with before', () => {
    assert.deepEqual(requestBody({ app: null, limit: 25, dry: false }, null), { mode: MODE, limit: 25 })
    const app = '2000000b-0000-4000-8000-000000000000'
    assert.deepEqual(requestBody({ app, limit: 99, dry: true }, '2026-12-08T00:00:00.000Z'), {
      mode: MODE, projectId: app, limit: 40, before: '2026-12-08T00:00:00.000Z', dryRun: true,
    })
  })

  it('asks for a redo only when told to', () => {
    assert.deepEqual(requestBody({ app: null, limit: 25, dry: false, redo: true }, null), { mode: MODE, redo: true, limit: 25 })
    assert.equal('redo' in requestBody({ app: null, limit: 25, dry: false, redo: false }, null), false)
    assert.deepEqual(requestBody({ app: null, limit: 25, dry: false, redo: false, redoDead: true }, null), { mode: MODE, redoDead: true, limit: 25 })
  })

  it('sends through cron_http_post with quoted JSON, and reads the answer by id', () => {
    const sql = sendSql({ mode: MODE, note: "it's" })
    assert.match(sql, /^select mushi\.cron_http_post\('fast-filter', '\{.*\}'::jsonb, 150000\) as id;$/)
    assert.match(sql, /it''s/)
    assert.match(responseSql(42), /where id = 42;$/)
    assert.throws(() => responseSql('1; drop table x'))
  })

  it('stops at the end of the window or at the run cap', () => {
    assert.equal(shouldContinue({ nextBefore: '2026-12-08T00:00:00Z' }, 25, 500), true)
    assert.equal(shouldContinue({ nextBefore: null }, 25, 500), false)
    assert.equal(shouldContinue({ nextBefore: '2026-12-08T00:00:00Z' }, 500, 500), false)
    assert.equal(shouldContinue(null, 0, 500), false)
  })
})
