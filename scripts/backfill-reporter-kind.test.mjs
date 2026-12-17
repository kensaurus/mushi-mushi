import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { MAX_BATCH, batchSql } from './backfill-reporter-kind.mjs'

describe('backfill-reporter-kind batchSql', () => {
  it('refuses a batch above 500 rows or below 1', () => {
    assert.equal(MAX_BATCH, 500)
    assert.throws(() => batchSql(501))
    assert.throws(() => batchSql(0))
    assert.throws(() => batchSql('all'))
    assert.match(batchSql(500), /limit 500\b/)
  })

  it('touches only rows still NULL, in one transaction that does not stamp updated_at', () => {
    const sql = batchSql(200)
    assert.match(sql, /^begin;\nset local session_replication_role = replica;/)
    assert.match(sql, /where reporter_kind is null order by id limit 200/)
    assert.match(sql, /commit;$/)
    // Only reporter_kind is written, from the trigger's own rules: the source rules, then the tester
    // link (20261218120000: a paid tester's report is the tester's, checked first), then the team
    // check (20261216200000): an end user's report by a member of the app's team is the operator's.
    assert.match(sql, /public\.report_reporter_kind_of\(/)
    assert.match(sql, /set reporter_kind = case when todo\.kind = 'end_user' and r\.tester_id is not null then 'tester'\s+when todo\.kind = 'end_user'\s+and public\.report_reporter_on_team\(r\.project_id, r\.reporter_user_id, r\.end_user_id\)\s+then 'operator' else todo\.kind end/)
    assert.doesNotMatch(sql, /\bset (status|updated_at|closed_reason)\b/)
  })
})
