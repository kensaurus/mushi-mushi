/**
 * FILE: data-retention-cron.test.ts
 * PURPOSE: The daily clean-up job never touches reports. It blanked the logs and
 *          the screenshot link of every report at 90 days, also where the plan keeps
 *          180 or 365 and under a legal hold. retention-sweep deletes by plan.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const dir = fileURLToPath(new URL('../../supabase/migrations/', import.meta.url))

it('the newest schedule of mushi-data-retention-daily prunes edges and queue rows, and leaves reports alone', () => {
  const jobs = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .flatMap((f) => [...readFileSync(dir + f, 'utf8').matchAll(/cron\.schedule\(\s*'mushi-data-retention-daily',\s*'([^']+)',\s*\$cron\$([\s\S]*?)\$cron\$/g)])
  const [, at, sql] = jobs.at(-1)!
  expect(at).toBe('0 4 * * *')
  expect(sql).not.toMatch(/\breports\b|screenshot|console_logs/)
  expect(sql).toContain('delete from graph_edges')
  expect(sql).toContain('delete from processing_queue')
  expect(sql).toContain("'data-retention'")
})
