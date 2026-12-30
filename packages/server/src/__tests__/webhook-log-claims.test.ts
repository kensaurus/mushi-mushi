/**
 * A webhook receiver may only log that a report was fixed, resolved, closed or
 * reopened after it checked that the change was saved. webhooks-linear logged
 * "Resolved Mushi report" for months while no report's status changed.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const FUNCTIONS = resolve(__dirname, '../../supabase/functions')
const RECEIVERS = [
  ...readdirSync(FUNCTIONS).filter((d) => d.includes('webhook')).flatMap((d) => readdirSync(join(FUNCTIONS, d)).filter((f) => f.endsWith('.ts') && !f.includes('.test.')).map((f) => `${d}/${f}`)),
  ...readdirSync(join(FUNCTIONS, '_shared')).filter((f) => /(-ingest|-issue-ended)\.ts$/.test(f)).map((f) => `_shared/${f}`),
]

/** Success lines that claim a report changed, each with the code before it. */
function claimsIn(source: string): Array<{ text: string; before: string }> {
  return [...source.matchAll(/\blog\.info\(\s*(['"`])(.*?)\1/g)]
    .filter((m) => /\b(fixed|resolved|closed|reopened)\b/i.test(m[2]!) && /\b(report|fix)/i.test(m[2]!))
    .map((m) => ({ text: m[2]!, before: source.slice(Math.max(0, m.index - 600), m.index) }))
}
/**
 * `if (!result.ok)`, `if (updated.error)`, `if (moved.length > 0)`: the outcome was looked at. So it is by
 * `if (!before) return` after claimReopening, which throws on an error and answers null when it changed nothing.
 */
const CHECKED = /if \([^\n]*(\.ok\b|\.changed\b|[eE]rror\b|\bErr\b| > 0)|= await claimReopening\([\s\S]*?if \(!before\) return/

const UNCHECKED = `
      try {
        await resolveExternalIssue(extIssue.report_id, projectId, db)
        log.info('Resolved Mushi report via Linear issue completion', {`

describe('what webhook receivers log', () => {
  it('finds a claim nobody checked', () => {
    const [claim] = claimsIn(UNCHECKED)
    expect(claim!.before).not.toMatch(CHECKED)
  })

  it('every claim that a report changed follows a check of the change', () => {
    const claims = RECEIVERS.flatMap((file) => claimsIn(readFileSync(join(FUNCTIONS, file), 'utf8')).map((c) => ({ ...c, file })))
    expect(claims.map((c) => c.file)).toContain('_shared/linear-issue-ended.ts')
    expect(claims.filter((c) => !CHECKED.test(c.before)).map((c) => `${c.file}: ${c.text}`)).toEqual([])
  })
})
