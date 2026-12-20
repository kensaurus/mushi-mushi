/**
 * Every person-scoped call reads the reporter token through core's
 * `getReporterToken(projectId)`, which hands out a token for this run only
 * until the last person signs in again. Reading the stored key directly
 * would skip that.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('the reporter token', () => {
  it('is never read from storage outside core', () => {
    // Vitest runs from the package folder.
    for (const dir of ['src/', '../capacitor/src/']) {
      for (const f of readdirSync(dir).filter((n) => /\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n))) {
        expect(readFileSync(dir + f, 'utf8'), f).not.toMatch(/mushi:reporter-(token|owner|mark)|mushi_reporter_token/);
      }
    }
  });
});
