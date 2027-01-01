/**
 * FILE: log-error.test.ts
 * PURPOSE: The shared log helper turns an unknown thrown value into one short
 *          cleaned line, and slack-interactions uses it on every error log.
 */

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { errorForLog } from '../../supabase/functions/_shared/log-error.ts'

const SLACK = readFileSync(
  resolve(__dirname, '../../supabase/functions/slack-interactions/index.ts'),
  'utf8',
)

describe('errorForLog', () => {
  it('names the error, its code, then the message, on one line', () => {
    const err = Object.assign(new TypeError('query timed out'), { code: '57014' })
    expect(errorForLog(err)).toBe('TypeError 57014: query timed out')
  })

  it('uses status when there is no code', () => {
    const err = Object.assign(new Error('upstream failed'), { status: 503 })
    expect(errorForLog(err)).toBe('Error 503: upstream failed')
  })

  it('reads a thrown object that is not an Error', () => {
    expect(errorForLog({ name: 'PostgrestError', code: 'PGRST116', message: 'no row' }))
      .toBe('PostgrestError PGRST116: no row')
  })

  it('collapses newlines and cuts at 300 characters', () => {
    const err = new Error(`first line\nsecond line ${'x'.repeat(400)}`)
    const text = errorForLog(err)
    expect(text.includes('\n')).toBe(false)
    expect(text.length).toBeLessThanOrEqual(300)
    expect(text.startsWith('Error: first line second line ')).toBe(true)
  })

  it('replaces a key, a bearer token, an e-mail address and a signed query string', () => {
    const hex = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
    const err = new Error(
      `refused Bearer ${hex} for someone@example.com at https://github.com/acme/file?signature=${hex}&x=1 key mushi_${hex}`,
    )
    const text = errorForLog(err)
    expect(text).not.toContain(hex)
    expect(text).not.toContain('someone@example.com')
    expect(text).toMatch(/redacted/i)
    expect(text).toContain('[REDACTED_EMAIL]')
    expect(text).toMatch(/\?…/)
  })
})

describe('slack-interactions error logs', () => {
  it('puts every caught error through errorForLog and leaves stored audit text alone', () => {
    expect(SLACK).toContain("import { errorForLog } from '../_shared/log-error.ts'")
    const logErr = [...SLACK.matchAll(/log\.(?:error|warn)\([^;\n]*err:\s*([^,}]+)/g)].map((m) => m[1].trim())
    expect(logErr.length).toBeGreaterThanOrEqual(19)
    for (const expr of logErr) expect(expr).toBe('errorForLog(err)')
    expect(SLACK).toContain("await auditRow.resolve('rejected_rate_limit', 429, Date.now() - t0, err.message)")
    expect(SLACK).toContain("await auditRow.resolve('rejected_replay', 200, Date.now() - t0, err.message)")
  })
})
